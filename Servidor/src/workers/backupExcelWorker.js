// ARQUIVO: src/workers/backupExcelWorker.js
// DESCRICAO: Worker persistente para montar e gravar backups Excel.
//            Recebe varias tarefas do WorkerPool sem recriar a thread.
// =====================================================================
'use strict';

const { parentPort, threadId } = require('node:worker_threads');
const ExcelJS = require('exceljs');
const fs = require('node:fs');
const path = require('node:path');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');

if (!parentPort) {
  throw new Error('backupExcelWorker deve ser iniciado por uma Worker Thread.');
}

function agruparEstoquePorFilial(estoque) {
  const inicio = performance.now();
  const porFilial = new Map();
  const semFilial = [];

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

  return { porFilial, semFilial, tempoMs: performance.now() - inicio };
}

function configurarCabecalho(sheet) {
  sheet.columns = [
    { header: 'NUM SAP | DESENHO', key: 'sap', width: 20 },
    { header: 'DESCRIÇÃO', key: 'desc', width: 40 },
    { header: 'FABRICANTE', key: 'pn', width: 25 },
    { header: 'QTDE ENTRADA (SALDO)', key: 'qtd', width: 18 },
    { header: 'HISTÓRICO DE ENTRADAS', key: 'qtdInicial', width: 22 },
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
}

function adicionarItemNaAba(sheet, item) {
  sheet.addRow({
    sap: item.desenho_sap || '-',
    desc: item.descricao || '-',
    pn: item.part_number || '-',
    qtd: item.quantidade_disponivel || 0,
    qtdInicial: item.quantidade_inicial ?? item.quantidade_disponivel ?? 0,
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
}

function percentual(valor) {
  return Number(((Number(valor) || 0) * 100).toFixed(1));
}

function nanosParaMs(valor) {
  return Number.isFinite(valor) ? Number((valor / 1e6).toFixed(2)) : null;
}

async function executarBackup(dados) {
  const inicioTotalWorker = performance.now();
  const eluAntesWorker = performance.eventLoopUtilization();
  const atrasoWorker = monitorEventLoopDelay({ resolution: 10 });
  atrasoWorker.enable();

  try {
    const filiais = Array.isArray(dados.filiais) ? dados.filiais : [];
    const estoque = Array.isArray(dados.estoque) ? dados.estoque : [];
    const caminhoCompleto = dados.caminhoCompleto;

    if (typeof caminhoCompleto !== 'string' || !caminhoCompleto.trim()) {
      throw new Error('Caminho de destino do backup nao informado ao Worker.');
    }

    const fasesMs = {};
    let inicioFase = performance.now();
    const { porFilial, semFilial } = agruparEstoquePorFilial(estoque);
    fasesMs.agrupamento = performance.now() - inicioFase;

    inicioFase = performance.now();
    const workbook = new ExcelJS.Workbook();
    workbook.creator = 'NexusLog Auto-Backup';
    workbook.created = new Date();

    if (filiais.length === 0) {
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
        const sheetSemFilial = workbook.addWorksheet('Sem Filial');
        configurarCabecalho(sheetSemFilial);
        for (const item of semFilial) adicionarItemNaAba(sheetSemFilial, item);
      }
    }
    fasesMs.montagemExcel = performance.now() - inicioFase;

    fs.mkdirSync(path.dirname(caminhoCompleto), { recursive: true });
    inicioFase = performance.now();
    await workbook.xlsx.writeFile(caminhoCompleto);
    fasesMs.gravacaoXlsx = performance.now() - inicioFase;

    atrasoWorker.disable();
    const eluWorker = performance.eventLoopUtilization(eluAntesWorker);
    const diagnosticoWorker = {
      threadId,
      duracaoTotalMs: Number((performance.now() - inicioTotalWorker).toFixed(1)),
      eventLoopUtilizacaoPercentual: percentual(eluWorker.utilization),
      eventLoopAtraso: {
        amostras: Number(atrasoWorker.count || 0),
        mediaMs: nanosParaMs(atrasoWorker.mean),
        maximoMs: nanosParaMs(atrasoWorker.max),
        p95Ms: nanosParaMs(atrasoWorker.percentile(95)),
        p99Ms: nanosParaMs(atrasoWorker.percentile(99)),
      },
    };

    return {
      fasesMs: Object.fromEntries(
        Object.entries(fasesMs).map(([fase, valor]) => [fase, Number(valor.toFixed(1))])
      ),
      registrosEstoque: estoque.length,
      totalFiliais: filiais.length,
      diagnosticoWorker,
    };
  } finally {
    atrasoWorker.disable();
  }
}

let processando = false;
parentPort.on('message', async (mensagem) => {
  const taskId = mensagem && mensagem.taskId;

  if (processando) {
    parentPort.postMessage({
      taskId,
      sucesso: false,
      erro: { mensagem: 'Worker recebeu uma tarefa enquanto ja estava ocupado.' },
    });
    return;
  }

  processando = true;
  try {
    const resultado = await executarBackup(mensagem && mensagem.payload ? mensagem.payload : {});
    parentPort.postMessage({ taskId, sucesso: true, resultado });
  } catch (erro) {
    parentPort.postMessage({
      taskId,
      sucesso: false,
      erro: {
        mensagem: erro && erro.message ? erro.message : String(erro),
        stack: erro && erro.stack ? erro.stack : null,
      },
    });
  } finally {
    processando = false;
  }
});
