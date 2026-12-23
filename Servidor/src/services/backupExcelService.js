// =================================================================
// ARQUIVO: src/services/backupExcelService.js
// DESCRICAO: Backup automatico do estoque em Excel, otimizado para reduzir
//            o volume lido do PocketBase e o custo de distribuicao por filial.
// =================================================================
const ExcelJS = require('exceljs');
const path = require('path');
const fs = require('fs');
const db = require('../db');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');

// Metricas acumuladas em memoria; leitura somente pelo endpoint manual local.
const metricasBackupExcel = {
  totalExecucoes: 0,
  sucessos: 0,
  falhas: 0,
  emAndamento: 0,
  ultimaExecucao: null,
  totaisFasesMs: { consultaFiliais: 0, consultaEstoque: 0, agrupamento: 0, montagemExcel: 0, gravacaoXlsx: 0 },
  contagensFases: { consultaFiliais: 0, consultaEstoque: 0, agrupamento: 0, montagemExcel: 0, gravacaoXlsx: 0 },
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
    ultimaExecucao: metricasBackupExcel.ultimaExecucao,
    mediasFasesMs: mediasMs,
  };
}


// O arquivo Excel usa somente estes campos. Projetar a consulta evita trazer
// colunas que nao participam do backup, sem alterar nenhuma coluna exportada.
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

async function carregarEstoqueParaBackup() {
  const opcoes = { fields: CAMPOS_ESTOQUE_BACKUP };

  // Reutiliza o helper ja existente no db.js: primeira pagina calcula o total
  // e as demais usam skipTotal. Mantem todos os registros e a medicao central.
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

function agruparEstoquePorFilial(estoque) {
  const porFilial = new Map();
  const semFilial = [];

  // Uma unica passagem substitui um filter completo para cada filial.
  for (const item of estoque || []) {
    const filialId = item && item.filial_id;
    if (!filialId || (typeof filialId === 'string' && filialId.trim() === '')) {
      semFilial.push(item);
      continue;
    }

    let itensDaFilial = porFilial.get(filialId);
    if (!itensDaFilial) {
      itensDaFilial = [];
      porFilial.set(filialId, itensDaFilial);
    }
    itensDaFilial.push(item);
  }

  return { porFilial, semFilial };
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
  metricasBackupExcel.emAndamento += 1;

  try {
    console.log('\n📊 [BACKUP EXCEL] Iniciando a geração do backup distribuído por filiais...');

    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'NexusLog Auto-Backup';
    workbook.created = new Date();

    // As filiais continuam sendo consultadas normalmente; o estoque agora
    // vem paginado e somente com os campos efetivamente exportados.
    let inicioFase = performance.now();
    const filiais = await db.listar('filiais');
    fasesMs.consultaFiliais = performance.now() - inicioFase;
    totalFiliais = Array.isArray(filiais) ? filiais.length : 0;

    inicioFase = performance.now();
    const estoque = await carregarEstoqueParaBackup();
    fasesMs.consultaEstoque = performance.now() - inicioFase;
    registrosEstoque = Array.isArray(estoque) ? estoque.length : 0;

    inicioFase = performance.now();
    const { porFilial, semFilial } = agruparEstoquePorFilial(estoque);
    fasesMs.agrupamento = performance.now() - inicioFase;

    const configurarCabecalho = (sheet) => {
      sheet.columns = [
        { header: 'NUM SAP | DESENHO', key: 'sap', width: 20 },
        { header: 'DESCRIÇÃO', key: 'desc', width: 40 },
        { header: 'FABRICANTE', key: 'pn', width: 25 },
        { header: 'QTDE ENTRADA', key: 'qtd', width: 15 },
        { header: 'REFERÊNCIA', key: 'ref', width: 20 },
        { header: 'UNID. MEDIDA', key: 'unid', width: 15 },
        { header: 'NUM DA NOTA FISCAL', key: 'nf', width: 20 },
        { header: 'FORNECEDOR / REGISTRO', key: 'fornecedor', width: 25 },
        { header: 'CENTRO DE CUSTO - WBS', key: 'wbs', width: 25 },
        { header: 'NOME CENTRO DE CUSTO / PROJETO', key: 'projeto', width: 35 },
        { header: 'EMISSÃO NF', key: 'emi', width: 15 },
        { header: 'RECEB. NF', key: 'rec', width: 15 },
        { header: 'Nº PEDIDO DE COMPRA / CPV', key: 'doc', width: 25 },
        { header: 'VLR. UNITÁRIO NOTA FISCAL', key: 'val', width: 25 },
        { header: 'FILIAL', key: 'filial', width: 15 },
        { header: 'DEPÓSITO', key: 'dep', width: 15 },
        { header: 'ALOCAÇÃO', key: 'aloc', width: 20 },
      ];

      const linhaCabecalho = sheet.getRow(1);
      linhaCabecalho.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
        cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = {
          top: { style: 'thin' },
          left: { style: 'thin' },
          bottom: { style: 'thin' },
          right: { style: 'thin' },
        };
      });
      linhaCabecalho.height = 25;
    };

    const adicionarItemNaAba = (sheet, item) => {
      sheet.addRow({
        sap: item.desenho_sap || '-',
        desc: item.descricao || '-',
        pn: item.part_number || '-',
        qtd: item.quantidade_disponivel || 0,
        ref: item.referencia || '-',
        unid: item.unidade_medida || 'Unid',
        nf: item.nf_entrada || '-',
        fornecedor: item.fornecedor || '-',
        wbs: item.wbs || '-',
        projeto: item.nome_projeto || '-',
        emi: item.emissao_nf || '-',
        rec: item.receb_nf || '-',
        doc: item.documento_compras || '-',
        val: item.valor_unitario || 0,
        filial: item.filial_id || '-',
        dep: item.deposito || '-',
        aloc: item.alocacao || '-',
      });
    };

    const inicioMontagemExcel = performance.now();
    if (!filiais || filiais.length === 0) {
      console.log('⚠️ [BACKUP EXCEL] Nenhuma filial encontrada. A gerar aba única "Estoque Geral".');
      const sheetGeral = workbook.addWorksheet('Estoque Geral');
      configurarCabecalho(sheetGeral);
      for (const item of estoque) adicionarItemNaAba(sheetGeral, item);
    } else {
      for (const filial of filiais) {
        const codigoFilial = filial.codigo || filial.id;
        const nomeAba = `Estoque ${codigoFilial}`.substring(0, 31);
        const sheetFilial = workbook.addWorksheet(nomeAba);
        configurarCabecalho(sheetFilial);

        const itensDestaFilial = porFilial.get(codigoFilial) || [];
        for (const item of itensDestaFilial) adicionarItemNaAba(sheetFilial, item);
      }

      if (semFilial.length > 0) {
        console.log(`⚠️ [BACKUP EXCEL] Encontrados ${semFilial.length} itens sem filial atribuída.`);
        const sheetSemFilial = workbook.addWorksheet('Sem Filial');
        configurarCabecalho(sheetSemFilial);
        for (const item of semFilial) adicionarItemNaAba(sheetSemFilial, item);
      }
    }

    const pastaDestino = path.join(__dirname, '../../BackupsExcel');
    if (!fs.existsSync(pastaDestino)) fs.mkdirSync(pastaDestino, { recursive: true });

    const dataAtual = new Date();
    const dataFormatada = dataAtual.toISOString().replace(/T/, '_').replace(/:/g, '-').slice(0, 16);
    const nomeArquivo = `Backup_NexusLog_${dataFormatada}.xlsx`;
    const caminhoCompleto = path.join(pastaDestino, nomeArquivo);
    nomeArquivoGerado = nomeArquivo;
    fasesMs.montagemExcel = performance.now() - inicioMontagemExcel;

    // Diagnostico isolado da gravacao: mede CPU consumida pelo processo da API
    // e atraso do Event Loop durante a operacao. Isso ajuda a decidir se a
    // serializacao/compactacao do XLSX merece ser executada em Worker Thread.
    const inicioGravacao = performance.now();
    const cpuAntesGravacao = process.cpuUsage();
    const eluAntesGravacao = performance.eventLoopUtilization();
    const atrasoEventLoopGravacao = monitorEventLoopDelay({ resolution: 10 });
    atrasoEventLoopGravacao.enable();

    try {
      await workbook.xlsx.writeFile(caminhoCompleto);
      sucesso = true;
    } finally {
      atrasoEventLoopGravacao.disable();

      const duracaoGravacaoMs = performance.now() - inicioGravacao;
      const cpuGravacao = process.cpuUsage(cpuAntesGravacao);
      const eluGravacao = performance.eventLoopUtilization(eluAntesGravacao);
      const cpuProcessoMs = (cpuGravacao.user + cpuGravacao.system) / 1000;
      const histograma = atrasoEventLoopGravacao;
      const paraMs = (valorNs) => Number.isFinite(valorNs)
        ? Number((valorNs / 1e6).toFixed(2))
        : null;

      diagnosticoGravacaoXlsx = {
        duracaoMs: Number(duracaoGravacaoMs.toFixed(1)),
        cpuProcessoMs: Number(cpuProcessoMs.toFixed(1)),
        cpuPercentualDeUmNucleo: duracaoGravacaoMs > 0
          ? Number(((cpuProcessoMs / duracaoGravacaoMs) * 100).toFixed(1))
          : 0,
        eventLoopUtilizacaoPercentual: Number(((eluGravacao.utilization || 0) * 100).toFixed(1)),
        eventLoopAtraso: {
          amostras: Number(histograma.count || 0),
          mediaMs: paraMs(histograma.mean),
          maximoMs: paraMs(histograma.max),
          p95Ms: paraMs(histograma.percentile(95)),
          p99Ms: paraMs(histograma.percentile(99)),
        },
        observacao: 'CPU mede o processo inteiro da API durante a gravacao; pode incluir outras requisicoes concorrentes.'
      };
      fasesMs.gravacaoXlsx = duracaoGravacaoMs;
    }
    console.log(`✅ [BACKUP EXCEL] Concluído! Guardado em: ${caminhoCompleto}\n`);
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
      fasesMs: Object.fromEntries(Object.entries(fasesMs).map(([fase, valor]) => [fase, Number(valor.toFixed(1))])),
      registrosEstoque,
      totalFiliais,
      nomeArquivo: nomeArquivoGerado,
      diagnosticoGravacaoXlsx,
      erro: erroMensagem,
    };
  }
}

module.exports = { gerarBackupExcel, obterMetricasDesempenhoBackupExcel };
