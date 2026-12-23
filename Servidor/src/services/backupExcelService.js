// =================================================================
// ARQUIVO: src/services/backupExcelService.js
// DESCRICAO: Consulta os dados do backup no processo principal e delega
//            agrupamento, montagem e gravacao do XLSX a um Worker Thread.
// =================================================================
'use strict';

const path = require('node:path');
const fs = require('node:fs');
const { Worker } = require('node:worker_threads');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');
const db = require('../db');

const metricasBackupExcel = {
  totalExecucoes: 0,
  sucessos: 0,
  falhas: 0,
  emAndamento: 0,
  workerExecucoes: 0,
  workerFalhas: 0,
  ultimaExecucao: null,
  totaisFasesMs: {
    consultaFiliais: 0,
    consultaEstoque: 0,
    agrupamento: 0,
    montagemExcel: 0,
    gravacaoXlsx: 0,
  },
  contagensFases: {
    consultaFiliais: 0,
    consultaEstoque: 0,
    agrupamento: 0,
    montagemExcel: 0,
    gravacaoXlsx: 0,
  },
};

function obterMetricasDesempenhoBackupExcel() {
  const mediasMs = {};
  for (const [fase, total] of Object.entries(metricasBackupExcel.totaisFasesMs)) {
    const quantidade = metricasBackupExcel.contagensFases[fase] || 0;
    mediasMs[fase] = quantidade ? Number((total / quantidade).toFixed(1)) : null;
  }

  return {
    totalExecucoes: metricasBackupExcel.totalExecucoes,
    sucessos: metricasBackupExcel.sucessos,
    falhas: metricasBackupExcel.falhas,
    emAndamento: metricasBackupExcel.emAndamento,
    workerThreads: {
      execucoes: metricasBackupExcel.workerExecucoes,
      falhas: metricasBackupExcel.workerFalhas,
    },
    ultimaExecucao: metricasBackupExcel.ultimaExecucao,
    mediasFasesMs: mediasMs,
  };
}

// O backup exporta somente estes campos. Mantemos a projecao e a paginacao
// existentes para nao aumentar o volume transferido do PocketBase.
const CAMPOS_ESTOQUE_BACKUP = [
  'desenho_sap',
  'descricao',
  'part_number',
  'quantidade_disponivel',
  'referencia',
  'unidade_medida',
  'nf_entrada',
  'fornecedor',
  'wbs',
  'nome_projeto',
  'emissao_nf',
  'receb_nf',
  'documento_compras',
  'valor_unitario',
  'filial_id',
  'deposito',
  'alocacao',
].join(',');

const TAMANHO_PAGINA_BACKUP = 1000;
const CONCORRENCIA_PAGINACAO_BACKUP = 4;
const CAMINHO_WORKER = path.join(__dirname, '../workers/backupExcelWorker.js');

async function carregarEstoqueParaBackup() {
  const opcoes = { fields: CAMPOS_ESTOQUE_BACKUP };

  if (typeof db.listarPaginadoConcorrente === 'function') {
    return db.listarPaginadoConcorrente(
      'estoque',
      opcoes,
      TAMANHO_PAGINA_BACKUP,
      CONCORRENCIA_PAGINACAO_BACKUP
    );
  }

  // Compatibilidade com instalacoes que ainda nao possuem o helper paginado.
  return db.listar('estoque', opcoes);
}

function executarNoWorker(dados) {
  return new Promise((resolve, reject) => {
    let respostaRecebida = false;
    let encerrado = false;
    let worker;

    try {
      worker = new Worker(CAMINHO_WORKER, {
        workerData: dados,
        name: 'NexusLog-Backup-Excel',
      });
    } catch (erro) {
      reject(erro);
      return;
    }

    worker.on('message', (mensagem) => {
      if (respostaRecebida) return;
      respostaRecebida = true;

      if (mensagem && mensagem.sucesso === true) {
        resolve(mensagem);
        return;
      }

      const erro = new Error(
        mensagem && mensagem.erro && mensagem.erro.mensagem
          ? mensagem.erro.mensagem
          : 'O Worker do backup Excel retornou uma resposta invalida.'
      );
      if (mensagem && mensagem.erro && mensagem.erro.stack) {
        erro.stack = mensagem.erro.stack;
      }
      reject(erro);
    });

    worker.on('error', (erro) => {
      if (respostaRecebida) return;
      respostaRecebida = true;
      reject(erro);
    });

    worker.on('exit', (codigo) => {
      encerrado = true;
      if (!respostaRecebida) {
        respostaRecebida = true;
        reject(new Error(
          codigo === 0
            ? 'O Worker do backup Excel encerrou sem devolver o resultado.'
            : `O Worker do backup Excel encerrou com codigo ${codigo}.`
        ));
      }
    });

    // Protecao contra um worker que fique ativo sem enviar resultado.
    // O limite e deliberadamente amplo para nao interromper backups grandes.
    const timeout = setTimeout(() => {
      if (respostaRecebida || encerrado) return;
      respostaRecebida = true;
      worker.terminate().catch(() => {});
      reject(new Error('Tempo limite excedido ao gerar o backup Excel no Worker.'));
    }, 10 * 60 * 1000);
    if (typeof timeout.unref === 'function') timeout.unref();

    const limparTimeout = () => clearTimeout(timeout);
    worker.once('exit', limparTimeout);
    worker.once('error', limparTimeout);
  });
}

function valorPercentual(valor) {
  return Number(((Number(valor) || 0) * 100).toFixed(1));
}

function nanosParaMs(valor) {
  return Number.isFinite(valor) ? Number((valor / 1e6).toFixed(2)) : null;
}

function obterAtrasoEventLoop(histograma) {
  return {
    amostras: Number(histograma.count || 0),
    mediaMs: nanosParaMs(histograma.mean),
    maximoMs: nanosParaMs(histograma.max),
    p95Ms: nanosParaMs(histograma.percentile(95)),
    p99Ms: nanosParaMs(histograma.percentile(99)),
  };
}

async function gerarBackupExcel() {
  const inicioTotal = performance.now();
  const fasesMs = {};
  let sucesso = false;
  let erroMensagem = null;
  let registrosEstoque = 0;
  let totalFiliais = 0;
  let nomeArquivoGerado = null;
  let diagnosticoGravacaoXlsx = null;
  let resultadoWorker = null;
  let workerIniciado = false;

  metricasBackupExcel.emAndamento += 1;

  try {
    console.log('\n📊 [BACKUP EXCEL] Iniciando a geracao do backup via Worker Thread...');

    let inicioFase = performance.now();
    const filiais = await db.listar('filiais');
    fasesMs.consultaFiliais = performance.now() - inicioFase;
    totalFiliais = Array.isArray(filiais) ? filiais.length : 0;

    inicioFase = performance.now();
    const estoque = await carregarEstoqueParaBackup();
    fasesMs.consultaEstoque = performance.now() - inicioFase;
    registrosEstoque = Array.isArray(estoque) ? estoque.length : 0;

    const pastaDestino = path.join(__dirname, '../../BackupsExcel');
    if (!fs.existsSync(pastaDestino)) {
      fs.mkdirSync(pastaDestino, { recursive: true });
    }

    const dataAtual = new Date();
    const dataFormatada = dataAtual.toISOString().replace(/T/, '_').replace(/:/g, '-').slice(0, 16);
    const nomeArquivo = `Backup_NexusLog_${dataFormatada}.xlsx`;
    const caminhoCompleto = path.join(pastaDestino, nomeArquivo);
    nomeArquivoGerado = nomeArquivo;

    // So a transformacao/geracao do Excel vai para outra thread.
    // Consultas ao PocketBase permanecem no processo principal.
    const inicioWorker = performance.now();
    const cpuAntesWorker = process.cpuUsage();
    const eluAntesWorker = performance.eventLoopUtilization();
    const atrasoEventLoopPrincipal = monitorEventLoopDelay({ resolution: 10 });
    atrasoEventLoopPrincipal.enable();

    try {
      workerIniciado = true;
      resultadoWorker = await executarNoWorker({
        filiais: Array.isArray(filiais) ? filiais : [],
        estoque: Array.isArray(estoque) ? estoque : [],
        caminhoCompleto,
      });
      sucesso = true;
      fasesMs.agrupamento = resultadoWorker.fasesMs.agrupamento;
      fasesMs.montagemExcel = resultadoWorker.fasesMs.montagemExcel;
      fasesMs.gravacaoXlsx = resultadoWorker.fasesMs.gravacaoXlsx;
      metricasBackupExcel.workerExecucoes += 1;
    } catch (erro) {
      if (workerIniciado) metricasBackupExcel.workerFalhas += 1;
      throw erro;
    } finally {
      atrasoEventLoopPrincipal.disable();

      const duracaoWorkerWallMs = performance.now() - inicioWorker;
      const cpuWorkerProcesso = process.cpuUsage(cpuAntesWorker);
      const eluPrincipal = performance.eventLoopUtilization(eluAntesWorker);
      const cpuProcessoMs = (cpuWorkerProcesso.user + cpuWorkerProcesso.system) / 1000;

      diagnosticoGravacaoXlsx = {
        modo: 'worker_threads',
        duracaoMs: Number(duracaoWorkerWallMs.toFixed(1)),
        cpuProcessoMs: Number(cpuProcessoMs.toFixed(1)),
        cpuPercentualDeUmNucleo: duracaoWorkerWallMs > 0
          ? Number(((cpuProcessoMs / duracaoWorkerWallMs) * 100).toFixed(1))
          : 0,
        eventLoopUtilizacaoPercentual: valorPercentual(eluPrincipal.utilization),
        eventLoopAtraso: obterAtrasoEventLoop(atrasoEventLoopPrincipal),
        worker: resultadoWorker && resultadoWorker.diagnosticoWorker
          ? resultadoWorker.diagnosticoWorker
          : null,
        observacao: 'CPU e consumo do processo inteiro durante a execucao do Worker; pode incluir requisicoes concorrentes. Event Loop principal mede o impacto sobre a API. O Worker tem diagnostico separado.',
      };
    }

    console.log(`✅ [BACKUP EXCEL] Concluido! Guardado em: ${caminhoCompleto}\n`);
  } catch (error) {
    erroMensagem = error && error.message ? error.message : String(error);
    console.error('❌ [BACKUP EXCEL] Erro ao gerar o Excel:', erroMensagem);
  } finally {
    const totalMs = performance.now() - inicioTotal;
    metricasBackupExcel.emAndamento = Math.max(0, metricasBackupExcel.emAndamento - 1);
    metricasBackupExcel.totalExecucoes += 1;
    if (sucesso) metricasBackupExcel.sucessos += 1;
    else metricasBackupExcel.falhas += 1;

    for (const [fase, duracao] of Object.entries(fasesMs)) {
      if (Number.isFinite(duracao)) {
        metricasBackupExcel.totaisFasesMs[fase] += duracao;
        metricasBackupExcel.contagensFases[fase] += 1;
      }
    }

    metricasBackupExcel.ultimaExecucao = {
      concluidaEm: new Date().toISOString(),
      sucesso,
      totalMs: Number(totalMs.toFixed(1)),
      fasesMs: Object.fromEntries(
        Object.entries(fasesMs).map(([fase, valor]) => [fase, Number(valor.toFixed(1))])
      ),
      registrosEstoque,
      totalFiliais,
      nomeArquivo: nomeArquivoGerado,
      diagnosticoGravacaoXlsx,
      diagnosticoWorker: resultadoWorker ? resultadoWorker.diagnosticoWorker : null,
      erro: erroMensagem,
    };
  }
}

module.exports = { gerarBackupExcel, obterMetricasDesempenhoBackupExcel };
