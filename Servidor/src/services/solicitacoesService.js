// ARQUIVO: src/services/solicitacoesService.js
// DESCRICAO: Lógica de negócio (Fuso Horário Brasil UTC-3 + Curas Universais)
// =================================================================
const db = require('../db');
const estoqueService = require('./estoqueService');
const { performance } = require('perf_hooks');



// -------------------------------------------------------------------
// Diagnostico de desempenho da criacao de solicitacoes.
// Armazena somente tempos, tipo e quantidades; nunca guarda dados pessoais,
// observacoes, IDs ou conteudo dos materiais.
const metricasCriacaoSolicitacao = {
  total: 0,
  falhas: 0,
  porTipo: new Map(),
  ultimaExecucao: null,
};

const arredondarMetricasMs = (valor) => Number(Math.max(0, Number(valor) || 0).toFixed(1));

function acumularEtapaCriacao(destino, etapa, duracaoMs) {
  const duracao = arredondarMetricasMs(duracaoMs);
  const atual = destino[etapa] || { chamadas: 0, tempoTotalMs: 0, tempoMaximoMs: 0, ultimaDuracaoMs: 0 };
  atual.chamadas += 1;
  atual.tempoTotalMs += duracao;
  atual.tempoMaximoMs = Math.max(atual.tempoMaximoMs, duracao);
  atual.ultimaDuracaoMs = duracao;
  destino[etapa] = atual;
}

function registrarMetricasCriacaoSolicitacao(execucao) {
  metricasCriacaoSolicitacao.total += 1;
  if (!execucao.sucesso) metricasCriacaoSolicitacao.falhas += 1;

  const tipo = execucao.tipo || 'Desconhecido';
  const agregado = metricasCriacaoSolicitacao.porTipo.get(tipo) || {
    chamadas: 0, falhas: 0, etapas: {},
  };
  agregado.chamadas += 1;
  if (!execucao.sucesso) agregado.falhas += 1;

  for (const [etapa, duracao] of Object.entries(execucao.etapasMs)) {
    acumularEtapaCriacao(agregado.etapas, etapa, duracao);
  }
  metricasCriacaoSolicitacao.porTipo.set(tipo, agregado);

  metricasCriacaoSolicitacao.ultimaExecucao = {
    tipo,
    sucesso: Boolean(execucao.sucesso),
    dataHora: new Date().toISOString(),
    duracaoTotalMs: arredondarMetricasMs(execucao.duracaoTotalMs),
    etapasMs: Object.fromEntries(
      Object.entries(execucao.etapasMs).map(([etapa, duracao]) => [etapa, arredondarMetricasMs(duracao)])
    ),
    tentativasPS: execucao.tentativasPS,
    quantidadeItens: execucao.quantidadeItens,
    quantidadeAnexos: execucao.quantidadeAnexos,
    possuiNotaFiscal: execucao.possuiNotaFiscal,
    erro: execucao.erro || null,
  };
}

function obterMetricasDesempenhoCriacaoSolicitacao() {
  const porTipo = {};
  for (const [tipo, agregado] of metricasCriacaoSolicitacao.porTipo.entries()) {
    const etapas = {};
    for (const [nome, etapa] of Object.entries(agregado.etapas)) {
      etapas[nome] = {
        chamadas: etapa.chamadas,
        tempoMedioMs: arredondarMetricasMs(etapa.chamadas ? etapa.tempoTotalMs / etapa.chamadas : 0),
        tempoMaximoMs: arredondarMetricasMs(etapa.tempoMaximoMs),
        ultimaDuracaoMs: arredondarMetricasMs(etapa.ultimaDuracaoMs),
      };
    }
    porTipo[tipo] = { chamadas: agregado.chamadas, falhas: agregado.falhas, etapas };
  }

  return {
    total: metricasCriacaoSolicitacao.total,
    falhas: metricasCriacaoSolicitacao.falhas,
    porTipo,
    ultimaExecucao: metricasCriacaoSolicitacao.ultimaExecucao,
  };
}

const LIMITE_CARACTERES = 2000;

const limitarTexto = (texto) => {
  if (!texto) return '-';
  const str = String(texto).trim();
  if (str.length <= LIMITE_CARACTERES) return str;
  const textoCortado = str.substring(0, LIMITE_CARACTERES - 25);
  return `${textoCortado}... [LIMITE ATINGIDO]`;
};

const limparIdEstoque = (id) => {
  if (!id) return null;
  const idString = String(id);
  if (idString.startsWith('manual-')) return null;
  return idString;
};

const formatarDataBrasil = (isoString) => {
  if (!isoString) return null;
  try {
    return new Date(isoString).toLocaleString('pt-BR', {
      timeZone: 'America/Sao_Paulo',
      day: '2-digit', month: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit'
    }).replace(',', ' às');
  } catch (e) {
    return isoString;
  }
};

const normalizar = (txt) => String(txt || '').trim().replace(/\s+/g, ' ').toUpperCase();

// Lotes WBS geram estoque normal no destino. A expressão alternativa mantém
// compatibilidade com solicitações em lote criadas pela versão anterior.
const ehTransferenciaWbsEmLote = (solicitacao) => {
  const observacoes = String(solicitacao?.observacoes || '');
  return /\[TRANSFERENCIA_WBS_LOTE\]/i.test(observacoes)
    || /^\s*transfer[eê]ncia\s+wbs\s+em\s+lote\./i.test(observacoes);
};

// Identificadores vazios ou usados como placeholder nunca podem gerar um match.
const normalizarIdentificador = (valor) => {
  const normalizado = normalizar(valor);
  const invalidos = ['', '-', '—', '--', 'SEM-NF', 'SEM-PN', 'SEM-PEDIDO', 'N/A', 'NA'];
  return invalidos.includes(normalizado) ? '' : normalizado;
};

// O cruzamento de Crossdocking depende obrigatoriamente da NF e do Pedido de Compra.
const correspondeNFEPedido = (nfEsperada, pedidoEsperado, nfRecebida, pedidoRecebido) => {
  const nfSolicitada = normalizarIdentificador(nfEsperada);
  const pedidoSolicitado = normalizarIdentificador(pedidoEsperado);
  const nfEntrada = normalizarIdentificador(nfRecebida);
  const pedidoEntrada = normalizarIdentificador(pedidoRecebido);

  return Boolean(
    nfSolicitada && pedidoSolicitado && nfEntrada && pedidoEntrada &&
    nfSolicitada === nfEntrada && pedidoSolicitado === pedidoEntrada
  );
};

// Somente solicitações que representam retirada física de materiais
// validam saldo e comprometem reservas do estoque. General Stock e
// Robótica são solicitações genéricas: seguem para aprovação/PL, mas não
// movimentam o estoque físico.
const TIPOS_COM_SAIDA_DE_ESTOQUE = new Set([
  'Material',
  'Transferencia WBS',
  'Transfer. WBS',
]);

const erroDeRegraEstoque = (mensagem, codigo = 'SALDO_INSUFICIENTE') => {
  const erro = new Error(mensagem);
  erro.code = codigo;
  erro.statusCode = 409;
  erro.publicMessage = mensagem;
  return erro;
};

// Projecao enxuta usada na validacao/aprovacao de solicitacoes.
// Mantem todos os campos lidos pelos calculos de reserva, vinculo de itens,
// Crossdocking e criacao de linhas derivadas no estoque, sem transferir
// colunas que esses fluxos nao utilizam.
const CAMPOS_ESTOQUE_APROVACAO = [
  'id',
  'material_id',
  'filial_id',
  'desenho_sap',
  'part_number',
  'fabricante',
  'descricao',
  'nf_entrada',
  'documento_compras',
  'quantidade_disponivel',
  'status',
  'wbs',
  'nome_projeto',
  'is_transferencia',
  'alocacao',
  'fornecedor',
  'referencia',
  'unidade_medida',
  'emissao_nf',
  'receb_nf',
  'valor_unitario',
  'centro',
  'deposito',
].join(',');

const carregarEstoqueDaFilial = async (filialId) => db.listar('estoque', {
  filter: db.f('filial_id = {:filial}', { filial: String(filialId || '') }),
  fields: CAMPOS_ESTOQUE_APROVACAO,
});

const encontrarEstoqueDoItem = (item, estoqueFilial) => {
  const estoqueId = limparIdEstoque(item.estoque_id);
  if (estoqueId) {
    const porId = estoqueFilial.find((registro) => String(registro.id) === estoqueId);
    if (porId) return porId;
  }

  const sap = normalizarIdentificador(item.desenho_sap_manual);
  const partNumber = normalizarIdentificador(item.part_number_manual);
  return estoqueFilial.find((registro) => {
    const sapEstoque = normalizarIdentificador(registro.desenho_sap);
    const pnEstoque = normalizarIdentificador(registro.part_number);
    return (sap && sapEstoque === sap) || (partNumber && pnEstoque === partNumber);
  }) || null;
};

// Valida em lote para que duas linhas da mesma solicitação não consumam
// individualmente o mesmo saldo como se fossem materiais independentes.
const validarItensContraSaldo = async ({
  filialId,
  itens,
  excluirSolicitacaoId = null,
  considerarSomenteAnterioresA = null,
  estoqueFilial = null,
  reservasConhecidas = null,
  bloquearTransferidos = false,
}) => {
  const registrosEstoque = estoqueFilial || await carregarEstoqueDaFilial(filialId);
  const reservas = reservasConhecidas || await estoqueService.calcularReservasPendentes(
    registrosEstoque,
    { excluirSolicitacaoId, considerarSomenteAnterioresA }
  );

  const quantidadesPorEstoque = new Map();
  const registrosPorEstoque = new Map();

  for (const item of (itens || [])) {
    const estoqueFisico = encontrarEstoqueDoItem(item, registrosEstoque);
    if (!estoqueFisico) {
      const identificador = item.desenho_sap_manual || item.part_number_manual || 'não identificado';
      throw erroDeRegraEstoque(
        `Não foi possível localizar o material ${identificador} no estoque da filial ${filialId}. Atualize a tela e tente novamente.`,
        'ITEM_NAO_LOCALIZADO'
      );
    }

    if (bloquearTransferidos && (estoqueFisico.is_transferencia || estoqueFisico.isTransferencia)) {
      const identificador = estoqueFisico.desenho_sap || estoqueFisico.part_number || estoqueFisico.descricao || estoqueFisico.id;
      throw erroDeRegraEstoque(
        `O material ${identificador} já veio de uma Transferência WBS convencional e não pode ser transferido novamente por esse fluxo.`,
        'MATERIAL_JA_TRANSFERIDO'
      );
    }

    const quantidade = Number(item.quantidade_solicitada || 0);
    const estoqueId = String(estoqueFisico.id);
    quantidadesPorEstoque.set(estoqueId, (quantidadesPorEstoque.get(estoqueId) || 0) + quantidade);
    registrosPorEstoque.set(estoqueId, estoqueFisico);
  }

  for (const [estoqueId, quantidadeSolicitada] of quantidadesPorEstoque) {
    const estoqueFisico = registrosPorEstoque.get(estoqueId);
    const saldoAtual = Number(estoqueFisico.quantidade_disponivel || 0);
    const quantidadeReservada = Number(reservas.get(estoqueId) || 0);
    const saldoLivre = Math.max(0, saldoAtual - quantidadeReservada);

    if (quantidadeSolicitada > saldoLivre) {
      const identificador = estoqueFisico.desenho_sap || estoqueFisico.part_number || estoqueFisico.descricao || estoqueId;
      throw erroDeRegraEstoque(
        `Saldo insuficiente para o material ${identificador}. Saldo físico: ${saldoAtual}; reservado: ${quantidadeReservada}; livre: ${saldoLivre}; solicitado: ${quantidadeSolicitada}.`,
        'SALDO_INSUFICIENTE'
      );
    }
  }

  return { estoqueFilial: registrosEstoque, reservas };
};

const validarNovaSolicitacao = async (dadosPrincipais, itensArray) => {
  if (!TIPOS_COM_SAIDA_DE_ESTOQUE.has(dadosPrincipais.tipo)) return;

  await validarItensContraSaldo({
    filialId: dadosPrincipais.filial_origem_id,
    itens: itensArray,
    bloquearTransferidos: ['Transferencia WBS', 'Transfer. WBS'].includes(dadosPrincipais.tipo),
  });
};

const validarAprovacaoCrossdocking = async (solicitacao, estoqueFilial, reservas) => {
  const nfRecord = await db.um('notas_fiscais', db.f('solicitacao_id = {:sid}', { sid: solicitacao.id }));
  const itensCross = await db.listar('solicitacoes_itens', {
    filter: db.f('solicitacao_id = {:sid}', { sid: solicitacao.id }),
  });

  const nfCross =
    normalizarIdentificador(nfRecord && nfRecord.numero_nf) ||
    normalizarIdentificador(itensCross[0] && itensCross[0].nf_entrada);
  const pedidoCross =
    normalizarIdentificador(solicitacao.documento_compras) ||
    normalizarIdentificador((itensCross.find((item) => item.documento_compras) || {}).documento_compras);

  if (!nfCross || !pedidoCross) {
    throw erroDeRegraEstoque(
      'Não foi possível identificar a Nota Fiscal e o Pedido de Compra do Crossdocking.',
      'CROSSDOCKING_SEM_IDENTIFICADORES'
    );
  }

  const estoqueValido = estoqueFilial.filter((estoque) =>
    correspondeNFEPedido(nfCross, pedidoCross, estoque.nf_entrada, estoque.documento_compras) &&
    Number(estoque.quantidade_disponivel || 0) > 0
  );

  if (estoqueValido.length === 0) {
    throw erroDeRegraEstoque(
      `O Crossdocking ainda está aguardando a entrada do material da NF ${nfCross} / Pedido ${pedidoCross}. A aprovação foi bloqueada e o PL não foi gerado.`,
      'CROSSDOCKING_AGUARDANDO_ENTRADA'
    );
  }

  const observacoes = String(solicitacao.observacoes || '');
  const ehParcial = /sa[íi]da\s+parcial/i.test(observacoes) ||
    (itensCross.length > 0 && !/sa[íi]da\s+total/i.test(observacoes));

  if (!ehParcial) {
    // Saída total consome todo o saldo desses registros. Por isso, não pode
    // passar à frente de uma reserva anterior feita por outra solicitação.
    const reservasConflitantes = estoqueValido
      .map((estoque) => ({
        estoque,
        reservado: Number(reservas.get(String(estoque.id)) || 0),
      }))
      .filter((item) => item.reservado > 0);

    if (reservasConflitantes.length > 0) {
      const totalReservado = reservasConflitantes.reduce((soma, item) => soma + item.reservado, 0);
      throw erroDeRegraEstoque(
        `A Saída Total do Crossdocking não pode ser aprovada porque existem ${totalReservado} unidade(s) reservadas por outras solicitações. Aguarde a conclusão ou o cancelamento dessas reservas.`,
        'CROSSDOCKING_COM_OUTRAS_RESERVAS'
      );
    }

    return { nfCross, pedidoCross, itensCross, estoqueValido, ehParcial: false };
  }

  if (itensCross.length === 0) {
    throw erroDeRegraEstoque(
      'A Saída Parcial não possui itens vinculados. Aguarde a entrada do material para que o sistema identifique os Desenhos SAP.',
      'CROSSDOCKING_SEM_ITENS_VINCULADOS'
    );
  }

  const quantidadesPorEstoque = new Map();
  const registrosPorEstoque = new Map();

  for (const item of itensCross) {
    const sap = normalizarIdentificador(item.desenho_sap_manual);
    if (!sap) {
      throw erroDeRegraEstoque('Existe um item do Crossdocking sem Desenho SAP válido.', 'CROSSDOCKING_SEM_SAP');
    }

    const estoqueDoItem = item.estoque_id
      ? estoqueValido.find((registro) => String(registro.id) === String(item.estoque_id))
      : null;
    const estoqueFisico = estoqueDoItem || estoqueValido.find((registro) =>
      normalizarIdentificador(registro.desenho_sap) === sap
    );

    if (!estoqueFisico) {
      throw erroDeRegraEstoque(
        `O item de Desenho SAP ${sap} ainda não foi recebido/vinculado ao estoque. O Crossdocking continua pendente.`,
        'CROSSDOCKING_ITEM_AGUARDANDO_ENTRADA'
      );
    }

    const estoqueId = String(estoqueFisico.id);
    quantidadesPorEstoque.set(
      estoqueId,
      (quantidadesPorEstoque.get(estoqueId) || 0) + Number(item.quantidade_solicitada || 0)
    );
    registrosPorEstoque.set(estoqueId, estoqueFisico);
  }

  for (const [estoqueId, quantidadeSolicitada] of quantidadesPorEstoque) {
    const estoqueFisico = registrosPorEstoque.get(estoqueId);
    const saldoAtual = Number(estoqueFisico.quantidade_disponivel || 0);
    const reservadoPorOutros = Number(reservas.get(estoqueId) || 0);
    const saldoLivre = Math.max(0, saldoAtual - reservadoPorOutros);

    if (quantidadeSolicitada > saldoLivre) {
      const sap = estoqueFisico.desenho_sap || 'não identificado';
      throw erroDeRegraEstoque(
        `Não há saldo livre suficiente para aprovar o Crossdocking do Desenho SAP ${sap}. Saldo físico: ${saldoAtual}; reservado por outras solicitações: ${reservadoPorOutros}; livre: ${saldoLivre}; solicitado: ${quantidadeSolicitada}.`,
        'CROSSDOCKING_SALDO_INSUFICIENTE'
      );
    }
  }

  return { nfCross, pedidoCross, itensCross, estoqueValido, ehParcial: true };
};

const validarAprovacaoEstoque = async (solicitacao) => {
  // Crossdocking tem validação própria. Solicitações genéricas (Robótica e
  // General Stock) não dependem de saldo e não devem consultar o estoque.
  if (solicitacao.tipo !== 'Crossdocking' && !TIPOS_COM_SAIDA_DE_ESTOQUE.has(solicitacao.tipo)) {
    return true;
  }

  const estoqueFilial = await carregarEstoqueDaFilial(solicitacao.filial_origem_id);
  const reservas = await estoqueService.calcularReservasPendentes(
    estoqueFilial,
    {
      excluirSolicitacaoId: solicitacao.id,
      considerarSomenteAnterioresA: solicitacao.created_at,
    }
  );

  if (solicitacao.tipo === 'Crossdocking') {
    return validarAprovacaoCrossdocking(solicitacao, estoqueFilial, reservas);
  }

  if (TIPOS_COM_SAIDA_DE_ESTOQUE.has(solicitacao.tipo)) {
    const itens = await db.listar('solicitacoes_itens', {
      filter: db.f('solicitacao_id = {:sid}', { sid: solicitacao.id }),
    });

    if (itens.length === 0) {
      throw erroDeRegraEstoque('A solicitação não possui itens para retirar do estoque.', 'SOLICITACAO_SEM_ITENS');
    }

    await validarItensContraSaldo({
      filialId: solicitacao.filial_origem_id,
      itens,
      excluirSolicitacaoId: solicitacao.id,
      estoqueFilial,
      reservasConhecidas: reservas,
      bloquearTransferidos: ['Transferencia WBS', 'Transfer. WBS'].includes(solicitacao.tipo),
    });

    // A aprovação reutiliza os mesmos itens e o estoque já lidos/validados.
    // Isso evita buscar os itens novamente e permite resolver vínculos em lote.
    return { estoqueFilial, itens };
  }

  return true;
};

const solicitacaoParaFront = (r) => ({
  ...r,
  observacoes_logistica: db.txt(r.observacoes_logistica),
  data_necessidade: db.dt(r.data_necessidade),
  data_entrega: db.dt(r.data_entrega),
  data_aprovacao_pl: db.dt(r.data_aprovacao_pl),
  prazo_finalizacao_pl: db.dt(r.prazo_finalizacao_pl),
  created_at: db.dt(r.created_at),
  updated_at: db.dt(r.updated_at),
});

// A listagem e o detalhe devolvem um DTO explicito ao frontend. Buscar todos
// os campos da solicitacao no PocketBase transfere dados que nao entram nessa
// resposta. Mantemos todos os campos efetivamente usados abaixo, inclusive os
// campos de filtro/ordenacao (a projecao nao altera a busca no banco).
const CAMPOS_SOLICITACAO_RESPOSTA = [
  'id',
  'ps',
  'tipo',
  'documento_compras',
  'nome_solicitante',
  'wbs_destino',
  'wbs_origem',
  'pl',
  'filial_origem_id',
  'destino',
  'created_at',
  'data_necessidade',
  'data_aprovacao_pl',
  'prazo_finalizacao_pl',
  'updated_at',
  'data_entrega',
  'status',
  'observacoes',
  'observacoes_logistica',
  'entrega_urgente',
].join(',');

const gerarPS = () => {
  const dataAtual = new Date().toLocaleString('pt-BR', { timeZone: 'America/Sao_Paulo' }).substring(0, 10).replace(/\//g, '');
  const numeroAleatorio = Math.floor(1000 + Math.random() * 9000);
  return `PS-${dataAtual}-${numeroAleatorio}`;
};

const salvarNoBanco = async (dadosPrincipais, itensArray, anexosArray = [], numeroDaNota = null) => {
  const inicioChamada = performance.now();
  const execucao = {
    tipo: String((dadosPrincipais && dadosPrincipais.tipo) || 'Desconhecido'),
    sucesso: false,
    etapasMs: {
      esperaFila: 0,
      validacaoEstoque: 0,
      criarSolicitacao: 0,
      criarItens: 0,
      criarAnexos: 0,
      criarNotaFiscal: 0,
      tempoExecucaoCritica: 0,
    },
    tentativasPS: 0,
    quantidadeItens: Array.isArray(itensArray) ? itensArray.length : 0,
    quantidadeAnexos: Array.isArray(anexosArray) ? anexosArray.length : 0,
    possuiNotaFiscal: Boolean(numeroDaNota),
    duracaoTotalMs: 0,
    erro: null,
  };

  return db.emFila(async () => {
    const inicioExecucao = performance.now();
    execucao.etapasMs.esperaFila = inicioExecucao - inicioChamada;
    let erroExecucao = null;

    try {
      if (!dadosPrincipais.filial_origem_id || dadosPrincipais.filial_origem_id === 'TODOS') {
        throw new Error('Ação bloqueada: Por favor, selecione uma filial física no topo da página.');
      }

      // Mantem a validacao dentro da mesma fila critica para evitar duas
      // criacoes simultaneas consumirem o mesmo saldo disponivel.
      let inicioEtapa = performance.now();
      try {
        await validarNovaSolicitacao(dadosPrincipais, itensArray || []);
      } finally {
        execucao.etapasMs.validacaoEstoque = performance.now() - inicioEtapa;
      }

      let solicitacaoCriada = null;
      let psGerado = null;
      inicioEtapa = performance.now();
      try {
        for (let tentativa = 0; tentativa < 5 && !solicitacaoCriada; tentativa++) {
          execucao.tentativasPS = tentativa + 1;
          psGerado = gerarPS();
          try {
            solicitacaoCriada = await db.criar('solicitacoes', {
              ps: psGerado,
              pl: dadosPrincipais.pl || '',
              nome_solicitante: dadosPrincipais.nome_solicitante || '',
              tipo: dadosPrincipais.tipo,
              filial_origem_id: dadosPrincipais.filial_origem_id,
              documento_compras: dadosPrincipais.documento_compras || '',
              destino: dadosPrincipais.destino || '',
              wbs_origem: dadosPrincipais.wbs_origem || '',
              wbs_destino: dadosPrincipais.wbs_destino || '',
              data_necessidade: db.paraData(dadosPrincipais.data_necessidade),
              observacoes: dadosPrincipais.observacoes || '',
              observacoes_logistica: '',
              entrega_urgente: dadosPrincipais.entrega_urgente || false,
              status: dadosPrincipais.status || 'Pendente',
            });
          } catch (erro) {
            const ehPsRepetido = erro && erro.status === 400 && tentativa < 4;
            if (!ehPsRepetido) throw erro;
          }
        }
      } finally {
        execucao.etapasMs.criarSolicitacao = performance.now() - inicioEtapa;
      }

      if (!solicitacaoCriada) throw new Error('Não foi possível gerar um número de PS único.');

      const idGerado = solicitacaoCriada.id;

      if (itensArray && itensArray.length > 0) {
        inicioEtapa = performance.now();
        try {
          await db.criarVarios(
            'solicitacoes_itens',
            itensArray.map((item) => ({ ...item, solicitacao_id: idGerado }))
          );
        } finally {
          execucao.etapasMs.criarItens = performance.now() - inicioEtapa;
        }
      }

      if (anexosArray && anexosArray.length > 0) {
        inicioEtapa = performance.now();
        try {
          await db.criarVarios(
            'anexos',
            anexosArray.map((anexo) => ({
              solicitacao_id: idGerado,
              nome_arquivo: anexo.nome_arquivo,
              url_arquivo: anexo.url_arquivo,
              origem: anexo.origem || 'cliente',
            }))
          );
        } finally {
          execucao.etapasMs.criarAnexos = performance.now() - inicioEtapa;
        }
      }

      if (numeroDaNota) {
        inicioEtapa = performance.now();
        try {
          await db.criar('notas_fiscais', { solicitacao_id: idGerado, numero_nf: normalizar(numeroDaNota) });
        } finally {
          execucao.etapasMs.criarNotaFiscal = performance.now() - inicioEtapa;
        }
      }

      execucao.sucesso = true;
      return { id: idGerado, ps: psGerado };
    } catch (erro) {
      erroExecucao = erro;
      execucao.erro = String((erro && (erro.code || erro.statusCode || erro.name)) || 'Erro');
      throw erro;
    } finally {
      execucao.etapasMs.tempoExecucaoCritica = performance.now() - inicioExecucao;
      execucao.duracaoTotalMs = performance.now() - inicioChamada;
      if (erroExecucao && !execucao.erro) execucao.erro = 'Erro';
      registrarMetricasCriacaoSolicitacao(execucao);
    }
  });
};

const listarSolicitacoes = async (page = 1, limit = 10, busca = '', tipo = '', filial = '', status = '', resumido = false, cabecalho = false) => {
  const condicoes = [];
  const parametros = {};

  if (tipo && tipo !== 'Todos') {
    condicoes.push('tipo = {:tipo}');
    parametros.tipo = tipo;
  }

  if (filial && filial !== 'TODOS') {
    condicoes.push('filial_origem_id = {:filial}');
    parametros.filial = String(filial);
  }

  if (status && status !== 'Todos') {
    condicoes.push('status = {:status}');
    parametros.status = status;
  }

  if (busca) {
    condicoes.push('(ps ~ {:busca} || nome_solicitante ~ {:busca} || wbs_destino ~ {:busca} || wbs_origem ~ {:busca} || pl ~ {:busca})');
    parametros.busca = busca;
  }

  const resultado = await db.pagina('solicitacoes', page, limit, {
    filter: condicoes.length ? db.f(condicoes.join(' && '), parametros) : '',
    sort: '-created_at',
    fields: CAMPOS_SOLICITACAO_RESPOSTA,
  });

  const solicitacoes = resultado.items;
  const ids = solicitacoes.map((s) => s.id);

  // O Dashboard usa apenas os campos principais da solicitação para montar
  // as linhas. Nesse modo, só buscamos itens quando algum WBS precisa do
  // fallback legado; anexos e NFs ficam para o endpoint de detalhes.
  const idsItensParaConsulta = cabecalho
    ? solicitacoes
        .filter((solicitacao) => {
          const transferencia = solicitacao.tipo === 'Transferencia WBS' || solicitacao.tipo === 'Transfer. WBS';
          const destinoAusente = !String(solicitacao.wbs_destino || '').trim();
          const origemAusente = transferencia && !String(solicitacao.wbs_origem || '').trim();
          return destinoAusente || origemAusente;
        })
        .map((solicitacao) => solicitacao.id)
    : ids;

  const opcoesItens = cabecalho
    ? { fields: 'id,solicitacao_id,wbs_element,wbsOrigem,wbs_origem,wbs,nf_entrada' }
    : resumido
      ? { fields: 'id,solicitacao_id,quantidade_solicitada,wbs_element,wbsOrigem,wbs_origem,wbs,desenho_sap_manual,fornecedor,nf_entrada' }
      : {};
  const opcoesAnexos = resumido
    ? { fields: 'id,solicitacao_id' }
    : {};

  // PL continua tendo fallback quando o campo principal está vazio.
  const idsSemPL = solicitacoes
    .filter((solicitacao) => {
      if (solicitacao.pl) return false;
      if (cabecalho && ['Pendente', 'Cancelado', 'Recusado'].includes(solicitacao.status)) return false;
      return true;
    })
    .map((solicitacao) => solicitacao.id);

  const idsCrossdockings = solicitacoes
    .filter((solicitacao) => solicitacao.tipo === 'Crossdocking')
    .map((solicitacao) => solicitacao.id);

  const [itens, anexos, packingLists, notasFiscais] = await Promise.all([
    idsItensParaConsulta.length > 0
      ? db.listarPorIds('solicitacoes_itens', 'solicitacao_id', idsItensParaConsulta, opcoesItens)
      : Promise.resolve([]),
    // Listagens resumidas nao precisam consultar anexos: a tela de
    // Acompanhamento carrega os dados completos pelo endpoint de detalhes
    // somente quando a solicitacao e expandida. Evita varias consultas por IDs.
    (cabecalho || resumido)
      ? Promise.resolve([])
      : db.listarPorIds('anexos', 'solicitacao_id', ids, opcoesAnexos),
    idsSemPL.length > 0
      ? db.listarPorIds('packing_lists', 'solicitacao_id', idsSemPL, {
          fields: 'id,solicitacao_id,numero_pl',
        })
      : Promise.resolve([]),
    !cabecalho && idsCrossdockings.length > 0
      ? db.listarPorIds('notas_fiscais', 'solicitacao_id', idsCrossdockings, {
          fields: 'id,solicitacao_id,numero_nf',
        })
      : Promise.resolve([]),
  ]);

  const agrupar = (lista) => {
    const mapa = {};
    for (const registro of lista) {
      (mapa[registro.solicitacao_id] = mapa[registro.solicitacao_id] || []).push(registro);
    }
    return mapa;
  };

  const itensPorSol = agrupar(itens);
  const anexosPorSol = agrupar(anexos);
  const plPorSol = agrupar(packingLists);
  const nfPorSol = agrupar(notasFiscais);

  const dadosFormatados = solicitacoes.map((registro) => {
    const sol = solicitacaoParaFront(registro);

    const listaPL = plPorSol[sol.id] || [];
    const listaNF = nfPorSol[sol.id] || [];
    const listaItens = itensPorSol[sol.id] || [];
    const listaAnexos = anexosPorSol[sol.id] || [];
    const numeroPL = listaPL.length > 0 ? listaPL[0].numero_pl : null;

    const plFinal = sol.pl || (numeroPL ? `PL #${numeroPL}` : null);
    const dataAprovacaoValida = sol.data_aprovacao_pl || (sol.status !== 'Pendente' ? sol.updated_at : null);

    let wbsExibicao = sol.wbs_destino || '';

    if (sol.tipo === 'Transferencia WBS' || sol.tipo === 'Transfer. WBS') {
      let origemLimpa = (sol.wbs_origem && sol.wbs_origem !== 'N/A' && sol.wbs_origem !== 'null') ? sol.wbs_origem : null;
      let destinoLimpo = (sol.wbs_destino && sol.wbs_destino !== 'N/A' && sol.wbs_destino !== 'null') ? sol.wbs_destino : null;

      if ((!origemLimpa || !destinoLimpo) && listaItens.length > 0) {
        const primeiroItem = listaItens[0];
        if (!origemLimpa) origemLimpa = primeiroItem.wbsOrigem || primeiroItem.wbs_origem || 'Estoque / Desconhecida';
        if (!destinoLimpo) destinoLimpo = primeiroItem.wbs_element || primeiroItem.wbs || '—';
      }

      origemLimpa = origemLimpa || 'Estoque / Desconhecida';
      destinoLimpo = destinoLimpo || '—';
      wbsExibicao = `${origemLimpa} ➔ ${destinoLimpo}`;
    } else {
      if (!wbsExibicao && listaItens.length > 0) {
        wbsExibicao = listaItens[0].wbs_element || listaItens[0].wbs || '—';
      } else {
        wbsExibicao = wbsExibicao || '—';
      }
    }

    const nfCross = listaNF.length > 0 ? listaNF[0].numero_nf : (listaItens.length > 0 ? listaItens[0].nf_entrada : null);

    return {
      id: sol.id,
      ps: sol.ps,
      tipo: sol.tipo,
      nfCrossdocking: nfCross,
      documento_compras: sol.documento_compras || '',
      solicitante: sol.nome_solicitante || 'Não informado',
      wbs: wbsExibicao,
      pl: plFinal,
      filial: sol.filial_origem_id || '-',
      destino: sol.destino || 'Não informado',
      dataSolicitacao: formatarDataBrasil(sol.created_at) || "-",
      dataCriacaoISO: sol.created_at,

      data_necessidade: sol.data_necessidade,

      dataAprovacaoPL: dataAprovacaoValida,
      // Informa se a data de aprovação precisou ser estimada por updated_at.
      // O frontend só calcula risco quando existe a data real persistida.
      dataAprovacaoInferida: !sol.data_aprovacao_pl && sol.status !== 'Pendente',
      prazoFinalizacao: sol.prazo_finalizacao_pl,
      criacaoPl: formatarDataBrasil(dataAprovacaoValida),
      dataFinalizacaoISO: sol.status === 'Concluído' && sol.updated_at ? sol.updated_at : null,
      dataEntrega: sol.data_entrega ? formatarDataBrasil(sol.data_entrega) : sol.status === 'Concluído' ? 'Disponível' : null,

      status: sol.status,
      observacoes: db.txt(sol.observacoes),
      observacoes_logistica: sol.observacoes_logistica, 
      entregaUrgente: sol.entrega_urgente,

      anexos: cabecalho ? [] : (resumido ? listaAnexos.map(a => ({ id: a.id })) : listaAnexos),
      itens: cabecalho ? [] : listaItens,
      totalItens: cabecalho ? 0 : listaItens.length,
      totalAnexos: cabecalho ? 0 : listaAnexos.length,
    };
  });

  return { dados: dadosFormatados, total: resultado.totalItems || 0 };
};

const obterSolicitacaoDetalhada = async (id) => {
  const registro = await db.porId('solicitacoes', id, {
    fields: CAMPOS_SOLICITACAO_RESPOSTA,
  });
  if (!registro) return null;

  const sol = solicitacaoParaFront(registro);

  const [itens, anexos, packingLists, notasFiscais] = await Promise.all([
    db.listar('solicitacoes_itens', { filter: db.f('solicitacao_id = {:sid}', { sid: id }) }),
    db.listar('anexos', { filter: db.f('solicitacao_id = {:sid}', { sid: id }) }),
    db.listar('packing_lists', { filter: db.f('solicitacao_id = {:sid}', { sid: id }) }),
    db.listar('notas_fiscais', { filter: db.f('solicitacao_id = {:sid}', { sid: id }) }),
  ]);

  const numeroPL = packingLists.length > 0 ? packingLists[0].numero_pl : null;
  const plFinal = sol.pl || (numeroPL ? `PL #${numeroPL}` : null);
  const dataAprovacaoValida = sol.data_aprovacao_pl || (sol.status !== 'Pendente' ? sol.updated_at : null);

  let wbsExibicao = sol.wbs_destino || '';

  if (sol.tipo === 'Transferencia WBS' || sol.tipo === 'Transfer. WBS') {
    let origemLimpa = (sol.wbs_origem && sol.wbs_origem !== 'N/A' && sol.wbs_origem !== 'null') ? sol.wbs_origem : null;
    let destinoLimpo = (sol.wbs_destino && sol.wbs_destino !== 'N/A' && sol.wbs_destino !== 'null') ? sol.wbs_destino : null;

    if ((!origemLimpa || !destinoLimpo) && itens.length > 0) {
      const primeiroItem = itens[0];
      if (!origemLimpa) origemLimpa = primeiroItem.wbsOrigem || primeiroItem.wbs_origem || 'Estoque / Desconhecida';
      if (!destinoLimpo) destinoLimpo = primeiroItem.wbs_element || primeiroItem.wbs || '—';
    }

    origemLimpa = origemLimpa || 'Estoque / Desconhecida';
    destinoLimpo = destinoLimpo || '—';
    wbsExibicao = `${origemLimpa} ➔ ${destinoLimpo}`;
  } else {
    if (!wbsExibicao && itens.length > 0) {
      wbsExibicao = itens[0].wbs_element || itens[0].wbs || '—';
    } else {
      wbsExibicao = wbsExibicao || '—';
    }
  }

  const nfCross = notasFiscais.length > 0 ? notasFiscais[0].numero_nf : (itens.length > 0 ? itens[0].nf_entrada : null);

  return {
    id: sol.id,
    ps: sol.ps,
    tipo: sol.tipo,
    nfCrossdocking: nfCross,
    documento_compras: sol.documento_compras || '',
    solicitante: sol.nome_solicitante || 'Não informado',
    wbs: wbsExibicao,
    wbs_origem: sol.wbs_origem,
    wbs_destino: sol.wbs_destino,
    pl: plFinal,
    filial: sol.filial_origem_id || '-',
    destino: sol.destino || 'Não informado',
    dataSolicitacao: formatarDataBrasil(sol.created_at) || "-",
    dataCriacaoISO: sol.created_at,

    data_necessidade: sol.data_necessidade,

    dataAprovacaoPL: dataAprovacaoValida,
    // Informa se a data de aprovação precisou ser estimada por updated_at.
    // O frontend só calcula risco quando existe a data real persistida.
    dataAprovacaoInferida: !sol.data_aprovacao_pl && sol.status !== 'Pendente',
    prazoFinalizacao: sol.prazo_finalizacao_pl,
    criacaoPl: formatarDataBrasil(dataAprovacaoValida),
    dataFinalizacaoISO: sol.status === 'Concluído' && sol.updated_at ? sol.updated_at : null,
    dataEntrega: sol.data_entrega ? formatarDataBrasil(sol.data_entrega) : sol.status === 'Concluído' ? 'Disponível' : null,

    status: sol.status,
    observacoes: db.txt(sol.observacoes),
    observacoes_logistica: sol.observacoes_logistica, 
    entregaUrgente: sol.entrega_urgente,
    anexos: anexos,
    itens: itens,
    packingLists: packingLists,
    notasFiscais: notasFiscais,
  };
};

const limparValor = (valorFront) => {
  if (!valorFront) return 0;
  let v = String(valorFront).replace(/[^\d.,-]/g, '');
  if (v.includes('.') && v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
  else if (v.includes(',')) v = v.replace(',', '.');
  return parseFloat(v) || 0;
};

// Prioriza preços positivos e usa zero apenas quando não existe outro valor válido.
// Isso evita que um zero antigo esconda o preço disponível no registro de estoque.
const obterPrecoInformado = (...valores) => {
  const candidatos = valores
    .filter((valor) => {
      if (valor === undefined || valor === null) return false;
      const texto = String(valor).trim();
      return texto !== '' && texto !== '-' && texto !== '—' && texto.toLowerCase() !== 'null';
    })
    .map(limparValor);

  return candidatos.find((valor) => valor > 0) ?? candidatos[0] ?? 0;
};

const criarMaterial = async (solicitante, itens, anexos) => {
  const dados = {
    tipo: 'Material',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    data_necessidade: solicitante.dataNecessidade || null,
    observacoes: solicitante.observacoes,
    entrega_urgente: solicitante.entregaUrgente || false,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = itens.map((i) => ({
    estoque_id: limparIdEstoque(i.estoque_id || i.id),
    desenho_sap_manual: i.desenhoSAP || i.desenho_sap || null,
    part_number_manual: i.numPecaFabricante || i.part_number || null,
    fabricante: i.fabricante || null, 
    descricao_manual: limitarTexto(i.materialDescription || i.descricao || 'Sem descrição'),
    quantidade_solicitada: Math.max(1, Number(i.qtdSelecionada || i.quantidade || 1)),
    unidade_medida_manual: i.unidadeMedida || i.unidade_medida || 'Unid',
    fornecedor: i.fornecedor || null,
    referencia: i.referencia || null,
    wbs_element: i.wbs || i.wbs_element || null,
    alocacao: i.alocacao || null,
    nf_entrada: i.nf_entrada || i.nfEntrada || i.nf || null,
    valor_unitario_manual: limparValor(i.valor_unitario || i.poNetPrice || i.val),
    centro: i.centro || null,
    deposito: i.deposito || null,
    documento_compras: i.documento_compras || i.docCompras || null,
  }));

  return salvarNoBanco(dados, itensDB, anexos);
};

const criarTransferencia = async (solicitante, itens, anexos) => {
  const itensRecebidos = Array.isArray(itens) ? itens : [];

  let wbsOrig = null;
  if (itensRecebidos.length > 0) {
    wbsOrig = itensRecebidos[0].wbsOrigem ||
      itensRecebidos[0].wbs ||
      itensRecebidos[0].wbs_element ||
      null;
  }

  const dados = {
    tipo: 'Transferencia WBS',
    nome_solicitante: solicitante.nome,
    wbs_origem: wbsOrig,
    wbs_destino: solicitante.wbs || solicitante.wbs_destino,
    destino: solicitante.destino,
    observacoes: solicitante.observacoes,
    entrega_urgente: solicitante.entregaUrgente || false,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  // Busca em lote os registros de estoque vinculados aos itens da transferência.
  // Assim, mesmo que o frontend envie o preço vazio, recuperamos o valor original.
  const idsEstoque = [...new Set(
    itensRecebidos
      .map((item) => limparIdEstoque(item.estoque_id || item.id))
      .filter(Boolean)
  )];

  const registrosEstoque = idsEstoque.length > 0
    ? await db.listarPorIds('estoque', 'id', idsEstoque)
    : [];

  const estoquePorId = new Map(
    registrosEstoque.map((registro) => [String(registro.id), registro])
  );

  const itensDB = itensRecebidos.map((i) => {
    const estoqueId = limparIdEstoque(i.estoque_id || i.id);
    const estoqueFisico = estoqueId ? (estoquePorId.get(String(estoqueId)) || {}) : {};

    return {
      estoque_id: estoqueId,
      desenho_sap_manual:
        i.desenho_sap || i.desenhoSAP || i.desenho_sap_manual || estoqueFisico.desenho_sap || null,
      part_number_manual:
        i.numPecaFabricante || i.pn || i.part_number_manual || i.part_number || estoqueFisico.part_number || null,
      fabricante: i.fabricante || estoqueFisico.fabricante || null,
      descricao_manual: limitarTexto(
        i.materialDescription || i.desc || i.descricao_manual || i.descricao || estoqueFisico.descricao || 'Sem descrição'
      ),
      quantidade_solicitada: Math.max(1, Number(i.qtd || i.qtdTransferencia || i.quantidade_solicitada || 1)),
      unidade_medida_manual:
        i.unidade_medida || i.unidadeMedida || i.unidade_medida_manual || estoqueFisico.unidade_medida || 'Unid',
      fornecedor: i.fornecedor || estoqueFisico.fornecedor || null,
      referencia: i.referencia || estoqueFisico.referencia || null,
      wbs_element: i.wbs || i.wbs_element || estoqueFisico.wbs || null,
      alocacao: i.alocacao || estoqueFisico.alocacao || null,
      nf_entrada: i.nf_entrada || i.nfEntrada || i.nf || estoqueFisico.nf_entrada || null,
      valor_unitario_manual: obterPrecoInformado(
        i.valor_unitario_manual,
        i.valor_unitario,
        i.poNetPrice,
        i.val,
        estoqueFisico.valor_unitario
      ),
      centro: i.centro || estoqueFisico.centro || null,
      deposito: i.deposito || estoqueFisico.deposito || null,
      documento_compras: i.documento_compras || i.docCompras || estoqueFisico.documento_compras || null,
    };
  });

  return salvarNoBanco(dados, itensDB, anexos);
};

const criarEntrada = async (solicitante, itens, anexos) => {
  const dados = {
    tipo: 'Entrada',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    observacoes: solicitante.observacoes,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = itens.map((i) => ({
    desenho_sap_manual: normalizar(i.desenho_sap || i.desenhoSAP || '-'),
    part_number_manual: i.part_number || i.numPecaFabricante || 'SEM-PN',
    fabricante: i.fabricante || null, 
    descricao_manual: limitarTexto(i.descricao || i.materialDescription || i.vendorDescription || 'Sem descrição'),
    quantidade_solicitada: Math.max(1, Number(i.qtd || i.qtdFornecida || 1)),
    unidade_medida_manual: i.unidade_medida || i.unidadeMedida || 'Unid',
    valor_unitario_manual: limparValor(i.valor_unitario || i.poNetPrice),
    fornecedor: normalizar(i.fornecedor),
    referencia: i.referencia || null,
    nf_entrada: normalizar(i.nf_entrada || i.nfEntrada),
    wbs_element: i.wbs_element || i.wbsElement || null,
    nome_projeto: i.nome_projeto || i.nomeProjeto || null,
    emissao_nf: i.emissao_nf || i.emissaoNF || null,
    receb_nf: i.receb_nf || i.recebNF || null,
    documento_compras: i.documento_compras || i.docCompras || null,
    centro: i.centro || null,
    deposito: i.deposito || null,
    alocacao: i.alocacao || null,
  }));

  return salvarNoBanco(dados, itensDB, anexos);
};

const criarCrossdocking = async (solicitante, itens, anexos) => {
  const nfSolicitante = normalizarIdentificador(solicitante.nf);
  const pedidoSolicitante = normalizarIdentificador(
    solicitante.documento_compras || solicitante.docCompras
  );

  if (!nfSolicitante) {
    throw new Error('Informe um Número de Nota Fiscal válido para o Crossdocking.');
  }
  if (!pedidoSolicitante) {
    throw new Error('Informe um Número de Pedido de Compra válido para o Crossdocking.');
  }

  const dados = {
    tipo: 'Crossdocking',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    observacoes: solicitante.observacoes,
    documento_compras: pedidoSolicitante,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const fornSolicitante = normalizar(solicitante.fornecedor);

  const itensDB = (itens || []).map((i) => ({
    desenho_sap_manual: normalizar(i.desenho_sap_manual || i.desenhoSAP || '-'),
    quantidade_solicitada: Math.max(1, Number(i.quantidade_solicitada || i.qtdSelecionada || i.quantidade || 1)),
    unidade_medida_manual: i.unidade_medida_manual || i.unidadeMedida || 'Unid',
    nf_entrada: nfSolicitante,
    documento_compras: pedidoSolicitante,
    fornecedor: normalizar(i.fornecedor || fornSolicitante),
    fabricante: i.fabricante || null,
    descricao_manual: limitarTexto(i.descricao_manual || i.materialDescription || i.descricao || 'Sem descrição'),
  }));

  return salvarNoBanco(dados, itensDB, anexos, nfSolicitante);
};

const criarNotaFiscal = async (solicitante, anexos) => {
  const dados = {
    tipo: 'Nota Fiscal',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    observacoes: solicitante.observacoes,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = [{
    descricao_manual: limitarTexto(solicitante.descricao),
    quantidade_solicitada: 1,
    valor_unitario_manual: limparValor(solicitante.valorEstimado || '0'),
  }];

  return salvarNoBanco(dados, itensDB, anexos);
};

const criarReintegracao = async (solicitante, itens, anexos) => {
  const dados = {
    tipo: 'Reintegracao',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    observacoes: `[Reintegração] Originado da PL #${solicitante.pl_origem}. ${solicitante.observacoes || ''}`.trim(),
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = (itens || []).map((i) => ({
    estoque_id: limparIdEstoque(i.estoque_id || i.id),
    desenho_sap_manual: i.desenho_sap_manual || i.desenhoSAP || '-',
    part_number_manual: i.part_number_manual || i.part_number || '-',
    fabricante: i.fabricante || null,
    descricao_manual: limitarTexto(i.descricao_manual || i.descricao || 'Sem descrição'),
    quantidade_solicitada: Math.max(1, Number(i.quantidade_devolvida || i.quantidade_solicitada || 1)),
    unidade_medida_manual: i.unidade_medida_manual || i.unidade || 'Unid',
    wbs_element: i.wbs_element || null,
    alocacao: i.alocacao || null,
  }));

  return salvarNoBanco(dados, itensDB, anexos);
};

const cancelarPL = async (solicitante, anexos) => {
  const dados = {
    tipo: 'Cancelado',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    observacoes: solicitante.observacoes,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = (solicitante.itens || []).map((i) => ({
    estoque_id: limparIdEstoque(i.estoque_id || i.id),
    desenho_sap_manual: i.desenho_sap_manual || i.desenhoSAP || '-',
    part_number_manual: i.part_number_manual || i.part_number || '-',
    fabricante: i.fabricante || null,
    descricao_manual: limitarTexto(i.descricao_manual || i.descricao || 'Sem descrição'),
    quantidade_solicitada: Math.max(1, Number(i.quantidade_solicitada || 1)),
    unidade_medida_manual: i.unidade_medida_manual || i.unidade || 'Unid',
  }));

  return salvarNoBanco(dados, itensDB, anexos);
};

// ===============================================
// NOVAS FUNÇÕES PARA ROBÓTICA E GENERAL STOCK
// ===============================================

const criarRobotica = async (solicitante, itens, anexos) => {
  const dados = {
    tipo: 'Robótica',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    data_necessidade: solicitante.dataNecessidade || null,
    observacoes: solicitante.observacoes,
    entrega_urgente: solicitante.entregaUrgente || false,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = itens.map((i) => ({
    estoque_id: limparIdEstoque(i.estoque_id || i.id),
    desenho_sap_manual: i.desenhoSAP || i.desenho_sap || null,
    part_number_manual: i.numPecaFabricante || i.part_number || null,
    fabricante: i.fabricante || null, 
    descricao_manual: limitarTexto(i.materialDescription || i.descricao || 'Sem descrição'),
    quantidade_solicitada: Math.max(1, Number(i.qtdSelecionada || i.quantidade || 1)),
    unidade_medida_manual: i.unidadeMedida || i.unidade_medida || 'Unid',
    fornecedor: i.fornecedor || null,
    referencia: i.referencia || null,
    wbs_element: i.wbs || i.wbs_element || null,
    alocacao: i.alocacao || null,
    nf_entrada: i.nf_entrada || i.nfEntrada || i.nf || null,
    valor_unitario_manual: limparValor(i.valor_unitario || i.poNetPrice || i.val),
    centro: i.centro || null,
    deposito: i.deposito || null,
    documento_compras: i.documento_compras || i.docCompras || null,
  }));

  return salvarNoBanco(dados, itensDB, anexos);
};

const criarGeneralStock = async (solicitante, itens, anexos) => {
  const dados = {
    tipo: 'General Stock',
    nome_solicitante: solicitante.nome,
    wbs_destino: solicitante.wbs,
    destino: solicitante.destino,
    data_necessidade: solicitante.dataNecessidade || null,
    observacoes: solicitante.observacoes,
    entrega_urgente: solicitante.entregaUrgente || false,
    status: 'Pendente',
    filial_origem_id: solicitante.filial_origem || solicitante.filial_id,
  };

  const itensDB = itens.map((i) => ({
    estoque_id: limparIdEstoque(i.estoque_id || i.id),
    desenho_sap_manual: i.desenhoSAP || i.desenho_sap || null,
    part_number_manual: i.numPecaFabricante || i.part_number || null,
    fabricante: i.fabricante || null, 
    descricao_manual: limitarTexto(i.materialDescription || i.descricao || 'Sem descrição'),
    quantidade_solicitada: Math.max(1, Number(i.qtdSelecionada || i.quantidade || 1)),
    unidade_medida_manual: i.unidadeMedida || i.unidade_medida || 'Unid',
    fornecedor: i.fornecedor || null,
    referencia: i.referencia || null,
    wbs_element: i.wbs || i.wbs_element || null,
    alocacao: i.alocacao || null,
    nf_entrada: i.nf_entrada || i.nfEntrada || i.nf || null,
    valor_unitario_manual: limparValor(i.valor_unitario || i.poNetPrice || i.val),
    centro: i.centro || null,
    deposito: i.deposito || null,
    documento_compras: i.documento_compras || i.docCompras || null,
  }));

  return salvarNoBanco(dados, itensDB, anexos);
};

// Chamado somente de dentro de atualizarStatus, que já está protegido
// pela fila global. Não abrir outra fila aqui para evitar deadlock.
const criarPackingList = async (solicitacaoId, status) => {
  const jaExiste = await db.um(
    'packing_lists',
    db.f('solicitacao_id = {:sid}', { sid: solicitacaoId })
  );
  if (jaExiste) return null;

  const maiores = await db.pagina('packing_lists', 1, 1, {
    sort: '-numero_pl',
    fields: 'numero_pl',
  });
  const ultima = maiores.items[0];
  const proximoNumero = ultima && ultima.numero_pl ? Number(ultima.numero_pl) + 1 : 1;

  const criada = await db.criar('packing_lists', {
    numero_pl: proximoNumero,
    solicitacao_id: solicitacaoId,
    status,
  });

  return criada.numero_pl;
};

const acharIdOriginalNoTexto = (observacoes) => {
  if (!observacoes) return null;
  const porFormato = observacoes.match(/\/\s*([A-Za-z0-9_-]{10,})\s*\)/);
  if (porFormato) return porFormato[1];

  const porUuid = porFormato ? null : observacoes.match(
    /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/
  );
  return porUuid ? porUuid[0] : null;
};

// ===================== PROCESSAMENTO DE STATUS E DEDUÇÃO =====================

const atualizarStatus = async (id, statusRecebido, motivoRecusa, numeroPL) =>
  db.emFila(async () => {
  const solicitacao = await db.porId('solicitacoes', id);
  if (!solicitacao) throw new Error('Solicitação não encontrada.');

  let statusFinal = statusRecebido;

  if (
    ['Entrada', 'Transferencia WBS', 'Cancelado'].includes(solicitacao.tipo) &&
    (statusRecebido === 'Em Separação' || statusRecebido === 'Aprovado' || statusRecebido === 'Concluído')
  ) {
    statusFinal = 'Concluído';
  }

  const atualizacaoPS = { status: statusFinal };
  const foiAprovado = statusFinal === 'Em Separação' || statusFinal === 'Concluído';
  const acabouDeSerAprovado = solicitacao.status === 'Pendente' && foiAprovado;

  // A aprovação só pode começar depois de confirmar, no servidor, que o saldo
  // continua livre. Se falhar, nem o status nem o PL são alterados.
  let contextoAprovacaoEstoque = null;
  if (acabouDeSerAprovado) {
    contextoAprovacaoEstoque = await validarAprovacaoEstoque(solicitacao);
  }

  if (foiAprovado && !solicitacao.data_aprovacao_pl) {
    const dataAprovacao = new Date();
    atualizacaoPS.data_aprovacao_pl = db.paraData(dataAprovacao);

    const prazoLimite = new Date(dataAprovacao);
    prazoLimite.setDate(prazoLimite.getDate() + 3);
    atualizacaoPS.prazo_finalizacao_pl = db.paraData(prazoLimite);
  }

  if (numeroPL) atualizacaoPS.pl = numeroPL;

  if (motivoRecusa) {
    const obsAntiga = solicitacao.observacoes || '';
    atualizacaoPS.observacoes = `${obsAntiga}\n[RECUSADO]: ${motivoRecusa}`.trim();
  }

  await db.atualizar('solicitacoes', id, atualizacaoPS);

  let numeroPLGerado = null;

  if (!acabouDeSerAprovado && statusFinal === 'Concluído') {
    await db.atualizarOnde(
      'packing_lists',
      db.f('solicitacao_id = {:sid}', { sid: id }),
      { status: 'Concluído' }
    );
  }

  if (acabouDeSerAprovado) {
    numeroPLGerado = await criarPackingList(id, 'Em Separação');

    if (numeroPLGerado) {
      await db.atualizar('solicitacoes', id, { pl: `PL #${numeroPLGerado}` });
    }

    // =========================================================================
    // CENÁRIO 1: APROVAÇÃO DA ENTRADA DE MATERIAL
    // =========================================================================
    if (solicitacao.tipo === 'Entrada') {
      const itensEntrada = await db.listar('solicitacoes_itens', {
        filter: db.f('solicitacao_id = {:sid}', { sid: id }),
      });

      if (itensEntrada.length > 0) {
        const estoqueCriado = await db.criarVarios(
          'estoque',
          itensEntrada.map((item) => ({
            material_id: item.material_id || '',
            desenho_sap: item.desenho_sap_manual || item.desenho_sap || '-',
            part_number: item.part_number_manual || 'SEM-PN',
            fabricante: item.fabricante || '', 
            descricao: item.descricao_manual || 'Sem descrição',
            filial_id: solicitacao.filial_origem_id || '',
            nf_entrada: item.nf_entrada || 'SEM-NF',
            documento_compras: item.documento_compras || '-',
            wbs: item.wbs_element || '-',
            nome_projeto: item.nome_projeto || '',
            alocacao: item.alocacao || 'Pendente',
            quantidade_disponivel: Number(item.quantidade_solicitada) || 0,
            quantidade_inicial: Number(item.quantidade_solicitada) || 0,
            status: 'Disponível',
            fornecedor: item.fornecedor || '',
            referencia: item.referencia || '',
            unidade_medida: item.unidade_medida_manual || 'Unid',
            emissao_nf: item.emissao_nf || '',
            receb_nf: item.receb_nf || '',
            valor_unitario: item.valor_unitario_manual || 0,
            centro: item.centro || '',
            deposito: item.deposito || '',
          }))
        );

        const nfsDaEntrada = [...new Set(itensEntrada.map(i => normalizar(i.nf_entrada)).filter(nf => nf !== 'SEM-NF' && nf !== '-'))];

        if (nfsDaEntrada.length > 0) {
          const notasCandidatas = await db.listar('notas_fiscais', { fields: 'solicitacao_id,numero_nf' });
          const idsCandidatos = notasCandidatas
            .filter((n) => nfsDaEntrada.includes(normalizar(n.numero_nf)))
            .map((n) => n.solicitacao_id)
            .filter(Boolean);

          if (idsCandidatos.length > 0) {
            const candidatos = await db.listarPorIds('solicitacoes', 'id', idsCandidatos);

            const crossdockingsAlvo = candidatos
              .filter((s) => s.tipo === 'Crossdocking' && (s.status === 'Pendente' || s.status === 'Em Separação' || s.status === 'Concluído'))
              .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));

            // Reaproveita as notas ja carregadas para localizar os candidatos.
            // O comportamento equivale ao db.um antigo: mantemos a primeira NF
            // encontrada para cada solicitacao, respeitando a ordem retornada.
            const notaFiscalPorSolicitacao = new Map();
            for (const nota of notasCandidatas) {
              const solicitacaoId = String(nota.solicitacao_id || '');
              if (solicitacaoId && !notaFiscalPorSolicitacao.has(solicitacaoId)) {
                notaFiscalPorSolicitacao.set(solicitacaoId, nota);
              }
            }

            // Antes eram feitas duas consultas dentro de cada iteracao do loop
            // (uma para a NF e outra para os itens). Agora buscamos os itens de
            // todos os Crossdockings elegiveis em lotes e agrupamos em memoria.
            // Nenhum item ou Crossdocking e descartado; o loop abaixo continua
            // processando na mesma ordem cronologica e com as mesmas regras.
            const idsCrossdockingsParaVincular = crossdockingsAlvo
              .filter((cross) => !(cross.observacoes && cross.observacoes.includes('[NF VINCULADA]')))
              .map((cross) => cross.id);

            const itensCrossdockings = idsCrossdockingsParaVincular.length > 0
              ? await db.listarPorIds('solicitacoes_itens', 'solicitacao_id', idsCrossdockingsParaVincular, {
                  fields: 'id,solicitacao_id,estoque_id,desenho_sap_manual,documento_compras,quantidade_solicitada,part_number_manual,fabricante,descricao_manual,valor_unitario_manual,fornecedor,referencia,nf_entrada,wbs_element,nome_projeto,centro,deposito,alocacao,unidade_medida_manual',
                })
              : [];

            const itensPorSolicitacao = new Map();
            for (const item of itensCrossdockings) {
              const solicitacaoId = String(item.solicitacao_id || '');
              if (!solicitacaoId) continue;
              if (!itensPorSolicitacao.has(solicitacaoId)) itensPorSolicitacao.set(solicitacaoId, []);
              itensPorSolicitacao.get(solicitacaoId).push(item);
            }

            for (const cross of crossdockingsAlvo) {
              if (cross.observacoes && cross.observacoes.includes('[NF VINCULADA]')) continue;

              const nfRec = notaFiscalPorSolicitacao.get(String(cross.id)) || null;
              const itensPedidosCross = itensPorSolicitacao.get(String(cross.id)) || [];

              const nfCrossLimpa =
                normalizarIdentificador(nfRec && nfRec.numero_nf) ||
                normalizarIdentificador(itensPedidosCross[0] && itensPedidosCross[0].nf_entrada);
              const pedidoCross =
                normalizarIdentificador(cross.documento_compras) ||
                normalizarIdentificador(
                  (itensPedidosCross.find((item) => item.documento_compras) || {}).documento_compras
                );

              const obs = String(cross.observacoes || '');
              const isParcial = /sa[íi]da\s+parcial/i.test(obs) || (itensPedidosCross.length > 0 && !/sa[íi]da\s+total/i.test(obs));

              const indicesItensValidos = [];
              itensEntrada.forEach((item, idx) => {
                const bateuNFEPedido = correspondeNFEPedido(
                  nfCrossLimpa,
                  pedidoCross,
                  item.nf_entrada,
                  item.documento_compras
                );

                if (bateuNFEPedido) indicesItensValidos.push(idx);
              });

              if (indicesItensValidos.length === 0) continue;

              if (!isParcial) {
                // ==================== CROSSDOCKING TOTAL ====================
                await db.removerOnde('solicitacoes_itens', db.f('solicitacao_id = {:sid}', { sid: cross.id }));

                const novosItens = indicesItensValidos.map((idxOriginal) => {
                  const item = itensEntrada[idxOriginal];
                  return {
                    solicitacao_id: cross.id,
                    estoque_id: estoqueCriado[idxOriginal] ? estoqueCriado[idxOriginal].id : null,
                    desenho_sap_manual: item.desenho_sap_manual,
                    part_number_manual: item.part_number_manual,
                    fabricante: item.fabricante,
                    descricao_manual: item.descricao_manual,
                    quantidade_solicitada: item.quantidade_solicitada,
                    unidade_medida_manual: item.unidade_medida_manual,
                    valor_unitario_manual: item.valor_unitario_manual,
                    fornecedor: item.fornecedor,
                    referencia: item.referencia,
                    nf_entrada: item.nf_entrada,
                    documento_compras: item.documento_compras,
                    wbs_element: cross.wbs_destino || item.wbs_element,
                    nome_projeto: item.nome_projeto,
                    centro: item.centro,
                    deposito: item.deposito,
                    alocacao: item.alocacao || '-', 
                  };
                });

                await db.criarVarios('solicitacoes_itens', novosItens);

                if (cross.status !== 'Pendente') {
                  for (const idxOriginal of indicesItensValidos) {
                    const itemEst = estoqueCriado[idxOriginal];
                    if (itemEst) {
                      await db.atualizar('estoque', itemEst.id, { quantidade_disponivel: 0, status: 'Zerado' });
                      itemEst.quantidade_disponivel = 0;
                    }
                  }
                  await db.atualizar('solicitacoes', cross.id, { 
                    observacoes: (cross.observacoes || '') + '\n[NF VINCULADA]' 
                  });
                }

              } else {
                // ==================== CROSSDOCKING PARCIAL ====================
                const itensVinculados = new Set(
                  itensPedidosCross.filter((item) => item.estoque_id).map((item) => item.id)
                );

                for (const pedido of itensPedidosCross) {
                  const sapCross = normalizarIdentificador(pedido.desenho_sap_manual);
                  if (!sapCross) continue;

                  const indexEncontrado = indicesItensValidos.find(idx => {
                    const e = estoqueCriado[idx];
                    if (!e) return false;
                    return normalizarIdentificador(e.desenho_sap) === sapCross;
                  });

                  if (indexEncontrado !== undefined) {
                    const itemEstoqueCriado = estoqueCriado[indexEncontrado];
                    const itemEnt = itensEntrada[indexEncontrado];

                    await db.atualizar('solicitacoes_itens', pedido.id, {
                      estoque_id: itemEstoqueCriado.id,
                      part_number_manual: itemEnt.part_number_manual || pedido.part_number_manual,
                      fabricante: itemEnt.fabricante || pedido.fabricante,
                      descricao_manual: itemEnt.descricao_manual || pedido.descricao_manual,
                      valor_unitario_manual: itemEnt.valor_unitario_manual || pedido.valor_unitario_manual,
                      fornecedor: itemEnt.fornecedor || pedido.fornecedor,
                      referencia: itemEnt.referencia || pedido.referencia,
                      nf_entrada: itemEnt.nf_entrada || pedido.nf_entrada,
                      documento_compras: itemEnt.documento_compras || pedido.documento_compras,
                      wbs_element: cross.wbs_destino || itemEnt.wbs_element,
                      nome_projeto: itemEnt.nome_projeto,
                      centro: itemEnt.centro,
                      deposito: itemEnt.deposito,
                      alocacao: itemEnt.alocacao || pedido.alocacao || '-',
                    });
                    itensVinculados.add(pedido.id);

                    if (cross.status !== 'Pendente') {
                      const qtdPedida = Number(pedido.quantidade_solicitada || 0);
                      const qtdDisp = Number(itemEstoqueCriado.quantidade_disponivel || 0);
                      const novoSaldo = Math.max(0, qtdDisp - qtdPedida);

                      await db.atualizar('estoque', itemEstoqueCriado.id, {
                        quantidade_disponivel: novoSaldo,
                        status: novoSaldo <= 0 ? 'Zerado' : 'Disponível'
                      });
                      itemEstoqueCriado.quantidade_disponivel = novoSaldo;
                    }
                  }
                }

                const todosItensParciaisVinculados =
                  itensPedidosCross.length > 0 &&
                  itensPedidosCross.every((item) => itensVinculados.has(item.id));

                if (cross.status !== 'Pendente' && todosItensParciaisVinculados) {
                  await db.atualizar('solicitacoes', cross.id, { 
                    observacoes: (cross.observacoes || '') + '\n[NF VINCULADA]' 
                  });
                }
              }
            }
          }
        }
      }
    }

    // =========================================================================
    // CENÁRIO 2: APROVAÇÃO DO CROSSDOCKING (MATERIAL JÁ ESTAVA NO ESTOQUE)
    // =========================================================================
    else if (solicitacao.tipo === 'Crossdocking') {
      const jaFoiDeduzido = solicitacao.observacoes && solicitacao.observacoes.includes('[NF VINCULADA]');

      if (!jaFoiDeduzido && foiAprovado) {
        const nfRecord = await db.um('notas_fiscais', db.f('solicitacao_id = {:sid}', { sid: id }));
        const itensCross = await db.listar('solicitacoes_itens', { filter: db.f('solicitacao_id = {:sid}', { sid: id }) });

        const nfCross =
          normalizarIdentificador(nfRecord && nfRecord.numero_nf) ||
          normalizarIdentificador(itensCross[0] && itensCross[0].nf_entrada);
        const pedidoCross =
          normalizarIdentificador(solicitacao.documento_compras) ||
          normalizarIdentificador(
            (itensCross.find((item) => item.documento_compras) || {}).documento_compras
          );

        const obs = String(solicitacao.observacoes || '');
        const isParcial = /sa[íi]da\s+parcial/i.test(obs) || (itensCross.length > 0 && !/sa[íi]da\s+total/i.test(obs));

        const candidatosEstoque = await db.listar('estoque', { 
          filter: db.f('filial_id = {:filial}', { filial: solicitacao.filial_origem_id }) 
        });

        const estoqueValido = candidatosEstoque.filter(e => {
          const bateuNFEPedido = correspondeNFEPedido(
            nfCross,
            pedidoCross,
            e.nf_entrada,
            e.documento_compras
          );

          return bateuNFEPedido && Number(e.quantidade_disponivel || 0) > 0;
        });

        if (!isParcial) {
          if (estoqueValido.length > 0) {
            await db.removerOnde('solicitacoes_itens', db.f('solicitacao_id = {:sid}', { sid: id }));

            const novosItens = estoqueValido.map(e => ({
              solicitacao_id: id,
              estoque_id: e.id, 
              desenho_sap_manual: e.desenho_sap,
              part_number_manual: e.part_number,
              fabricante: e.fabricante,
              descricao_manual: e.descricao,
              quantidade_solicitada: Number(e.quantidade_disponivel),
              unidade_medida_manual: e.unidade_medida || 'Unid',
              valor_unitario_manual: e.valor_unitario || 0,
              fornecedor: e.fornecedor,
              referencia: e.referencia,
              nf_entrada: e.nf_entrada,
              documento_compras: e.documento_compras,
              wbs_element: solicitacao.wbs_destino || e.wbs,
              nome_projeto: e.nome_projeto,
              centro: e.centro,
              deposito: e.deposito,
              alocacao: e.alocacao || '-',
            }));

            await db.criarVarios('solicitacoes_itens', novosItens);

            for (const e of estoqueValido) {
              await db.atualizar('estoque', e.id, {
                quantidade_disponivel: 0,
                status: 'Zerado'
              });
            }

            await db.atualizar('solicitacoes', id, { 
              observacoes: (solicitacao.observacoes || '') + '\n[NF VINCULADA]' 
            });
          }
        } else {
          let deduziuAlgo = false;
          const itensVinculados = new Set(
            itensCross.filter((item) => item.estoque_id).map((item) => item.id)
          );

          for (const itemPedido of itensCross) {
            const sapCross = normalizarIdentificador(itemPedido.desenho_sap_manual);

            const itemEstoque = (itemPedido.estoque_id
              ? estoqueValido.find(e => String(e.id) === String(itemPedido.estoque_id))
              : null) || estoqueValido.find(e => {
                return sapCross && normalizarIdentificador(e.desenho_sap) === sapCross;
              });

            if (itemEstoque) {
              const qtdPedida = Number(itemPedido.quantidade_solicitada || 1);
              const qtdDisp = Number(itemEstoque.quantidade_disponivel || 0);
              const novoSaldo = Math.max(0, qtdDisp - qtdPedida);

              await db.atualizar('solicitacoes_itens', itemPedido.id, {
                estoque_id: itemEstoque.id, 
                part_number_manual: itemEstoque.part_number || itemPedido.part_number_manual,
                fabricante: itemEstoque.fabricante || itemPedido.fabricante,
                descricao_manual: itemEstoque.descricao || itemPedido.descricao_manual,
                valor_unitario_manual: itemEstoque.valor_unitario || itemPedido.valor_unitario_manual,
                fornecedor: itemEstoque.fornecedor || itemPedido.fornecedor,
                referencia: itemEstoque.referencia || itemPedido.referencia,
                nf_entrada: itemEstoque.nf_entrada || itemPedido.nf_entrada,
                documento_compras: itemEstoque.documento_compras || itemPedido.documento_compras,
                wbs_element: solicitacao.wbs_destino || itemEstoque.wbs,
                nome_projeto: itemEstoque.nome_projeto,
                centro: itemEstoque.centro,
                deposito: itemEstoque.deposito,
                alocacao: itemEstoque.alocacao || itemPedido.alocacao || '-'
              });
              itensVinculados.add(itemPedido.id);

              await db.atualizar('estoque', itemEstoque.id, {
                quantidade_disponivel: novoSaldo,
                status: novoSaldo <= 0 ? 'Zerado' : 'Disponível'
              });
              // Mantém o objeto local atualizado caso mais de uma linha SAP
              // desta mesma solicitação aponte para o mesmo registro de estoque.
              itemEstoque.quantidade_disponivel = novoSaldo;

              deduziuAlgo = true;
            }
          }

          const todosItensParciaisVinculados =
            itensCross.length > 0 && itensCross.every((item) => itensVinculados.has(item.id));

          if (deduziuAlgo && todosItensParciaisVinculados) {
            await db.atualizar('solicitacoes', id, { 
              observacoes: (solicitacao.observacoes || '') + '\n[NF VINCULADA]' 
            });
          }
        }
      }
    }

    // =========================================================================
    // CENÁRIO 3: SAÍDA DE MATERIAL OU TRANSFERÊNCIA WBS
    // Robótica e General Stock não movimentam o estoque físico.
    // =========================================================================
    else if (solicitacao.tipo === 'Material' || solicitacao.tipo === 'Transferencia WBS') {
      // A validação já carregou os itens completos e o estoque da filial.
      // Reutilizamos esses dados e buscamos, em lote, apenas os IDs explícitos
      // para manter a leitura do saldo tão atual quanto possível.
      const itensPedidos = Array.isArray(contextoAprovacaoEstoque?.itens)
        ? contextoAprovacaoEstoque.itens
        : await db.listar('solicitacoes_itens', {
            filter: db.f('solicitacao_id = {:sid}', { sid: id }),
          });

      const idsEstoqueVinculados = [...new Set(
        itensPedidos.map((item) => item.estoque_id).filter(Boolean).map(String)
      )];
      const registrosEstoqueVinculados = idsEstoqueVinculados.length > 0
        ? await db.listarPorIds('estoque', 'id', idsEstoqueVinculados)
        : [];
      const estoquePorId = new Map(
        registrosEstoqueVinculados.map((registro) => [String(registro.id), registro])
      );

      // Para itens sem vínculo (ou com vínculo antigo/inválido), usamos a lista
      // já carregada na validação, em vez de consultar a filial dentro do loop.
      let candidatosEstoque = Array.isArray(contextoAprovacaoEstoque?.estoqueFilial)
        ? contextoAprovacaoEstoque.estoqueFilial.map((registro) =>
            estoquePorId.get(String(registro.id)) || registro
          )
        : null;

      if (!candidatosEstoque && itensPedidos.some((item) => {
        const estoqueId = String(item.estoque_id || '');
        return !estoqueId || !estoquePorId.has(estoqueId);
      })) {
        candidatosEstoque = await db.listar('estoque', {
          filter: db.f('filial_id = {:filial}', { filial: solicitacao.filial_origem_id }),
        });
      }

      if (candidatosEstoque) {
        // Compartilha as mesmas referências locais: se dois itens apontarem
        // para o mesmo material, o segundo verá o saldo atualizado pelo primeiro.
        candidatosEstoque = candidatosEstoque.map((registro) => {
          const idEstoque = String(registro.id);
          const registroAtual = estoquePorId.get(idEstoque) || registro;
          if (!estoquePorId.has(idEstoque)) estoquePorId.set(idEstoque, registroAtual);
          return registroAtual;
        });
      }

      for (const item of itensPedidos) {
        let estoqueFisico = item.estoque_id
          ? estoquePorId.get(String(item.estoque_id)) || null
          : null;

        if (!estoqueFisico) {
          const sapItem = normalizar(item.desenho_sap_manual);
          const pnItem = normalizar(item.part_number_manual);
          const listaCandidatos = candidatosEstoque || [];

          estoqueFisico = listaCandidatos.find((e) => {
            const sapE = normalizar(e.desenho_sap);
            const pnE = normalizar(e.part_number);
            return (sapE && sapE !== '-' && sapE === sapItem) || (pnE && pnE !== '-' && pnE === pnItem);
          }) || null;

          if (estoqueFisico) {
            estoquePorId.set(String(estoqueFisico.id), estoqueFisico);
            await db.atualizar('solicitacoes_itens', item.id, { estoque_id: estoqueFisico.id });
          }
        }

        if (!estoqueFisico) continue;

        const saldoAtual = Number(estoqueFisico.quantidade_disponivel || 0);
        const quantidadeRetirada = Number(item.quantidade_solicitada || 0);
        const novoSaldo = Math.max(0, saldoAtual - quantidadeRetirada);
        const novoStatusEstoque = novoSaldo <= 0 ? 'Zerado' : 'Disponível';

        await db.atualizar('estoque', estoqueFisico.id, {
          quantidade_disponivel: novoSaldo,
          status: novoStatusEstoque,
        });
        estoqueFisico.quantidade_disponivel = novoSaldo;
        estoqueFisico.status = novoStatusEstoque;

        if (solicitacao.tipo === 'Transferencia WBS') {
          await db.criar('estoque', {
            material_id: estoqueFisico.material_id || '', filial_id: estoqueFisico.filial_id || '',
            desenho_sap: estoqueFisico.desenho_sap, part_number: estoqueFisico.part_number,
            fabricante: estoqueFisico.fabricante || '', descricao: estoqueFisico.descricao,
            nf_entrada: estoqueFisico.nf_entrada, documento_compras: estoqueFisico.documento_compras,
            quantidade_disponivel: quantidadeRetirada, quantidade_inicial: quantidadeRetirada,
            status: 'Disponível', wbs: solicitacao.wbs_destino,
            nome_projeto: solicitacao.destino || estoqueFisico.nome_projeto || '',
            // Transferências em lote entram como estoque normal: sem destaque amarelo
            // e disponíveis para uma transferência WBS convencional posterior.
            is_transferencia: !ehTransferenciaWbsEmLote(solicitacao),
            alocacao: estoqueFisico.alocacao || '', fornecedor: estoqueFisico.fornecedor || '',
            referencia: estoqueFisico.referencia || '', unidade_medida: estoqueFisico.unidade_medida || 'Unid',
            emissao_nf: estoqueFisico.emissao_nf || '', receb_nf: estoqueFisico.receb_nf || '',
            valor_unitario: estoqueFisico.valor_unitario || 0, centro: estoqueFisico.centro || '', deposito: estoqueFisico.deposito || '',
          });
        }
      }
    }

    // =========================================================================
    // CENÁRIO 4: REINTEGRAÇÃO / CANCELAMENTO
    // =========================================================================
    else if (solicitacao.tipo === 'Reintegracao' || solicitacao.tipo === 'Reintegração' || solicitacao.tipo === 'Cancelado') {
      let deveDevolverAoEstoque = true;
      let wbsDestinoTransferencia = null; 

      if (solicitacao.tipo === 'Cancelado' && solicitacao.observacoes) {
        const idOriginalParaCancelar = acharIdOriginalNoTexto(solicitacao.observacoes);
        if (idOriginalParaCancelar) {
          const solOriginal = await db.porId('solicitacoes', idOriginalParaCancelar);
          if (solOriginal) {
            if (solOriginal.status === 'Pendente') deveDevolverAoEstoque = false;
            if (solOriginal.tipo === 'Transferencia WBS' && (solOriginal.status === 'Em Separação' || solOriginal.status === 'Concluído')) wbsDestinoTransferencia = solOriginal.wbs_destino;
            await db.atualizar('solicitacoes', idOriginalParaCancelar, { status: 'Cancelado' });
            await db.atualizarOnde('packing_lists', db.f('solicitacao_id = {:sid}', { sid: idOriginalParaCancelar }), { status: 'Cancelado' });
          }
        }
      } else if ((solicitacao.tipo === 'Reintegracao' || solicitacao.tipo === 'Reintegração') && solicitacao.observacoes) {
        const matchPL = solicitacao.observacoes.match(/PL #(\d+)/);
        if (matchPL) {
          const plOrigem = await db.um('packing_lists', db.f('numero_pl = {:n}', { n: Number(matchPL[1]) }));
          if (plOrigem) {
            const solOrigem = await db.porId('solicitacoes', plOrigem.solicitacao_id);
            if (solOrigem && solOrigem.tipo === 'Transferencia WBS') wbsDestinoTransferencia = solOrigem.wbs_destino;
          }
        }
      }

      if (deveDevolverAoEstoque) {
        const itensReintegracao = await db.listar('solicitacoes_itens', {
          filter: db.f('solicitacao_id = {:sid}', { sid: id }),
        });
        const idsEstoqueReintegracao = [...new Set(
          itensReintegracao.map((item) => item.estoque_id).filter(Boolean).map(String)
        )];
        const registrosEstoqueReintegracao = idsEstoqueReintegracao.length > 0
          ? await db.listarPorIds('estoque', 'id', idsEstoqueReintegracao)
          : [];
        const estoquePorIdReintegracao = new Map(
          registrosEstoqueReintegracao.map((registro) => [String(registro.id), registro])
        );
        const candidatosAmarelosPorFilial = new Map();

        const obterCandidatosAmarelos = async (filialId) => {
          const chaveFilial = String(filialId || '');
          if (!candidatosAmarelosPorFilial.has(chaveFilial)) {
            const registros = await db.listar('estoque', {
              filter: db.f('is_transferencia = true && filial_id = {:filial}', { filial: chaveFilial }),
            });
            const compartilhados = registros.map((registro) => {
              const idEstoque = String(registro.id);
              const registroAtual = estoquePorIdReintegracao.get(idEstoque) || registro;
              if (!estoquePorIdReintegracao.has(idEstoque)) {
                estoquePorIdReintegracao.set(idEstoque, registroAtual);
              }
              return registroAtual;
            });
            candidatosAmarelosPorFilial.set(chaveFilial, compartilhados);
          }
          return candidatosAmarelosPorFilial.get(chaveFilial);
        };

        for (const item of itensReintegracao) {
          if (!item.estoque_id) continue;
          let estoqueAtual = estoquePorIdReintegracao.get(String(item.estoque_id)) || null;
          const quantidadeDevolvida = Number(item.quantidade_solicitada || 0);

          if (!estoqueAtual) {
            try {
              const novaLinha = await db.criar('estoque', {
                material_id: item.material_id || '', filial_id: solicitacao.filial_origem_id || '',
                desenho_sap: item.desenho_sap_manual || item.desenhoSAP || '-', part_number: item.part_number_manual || '-',
                fabricante: item.fabricante || '', descricao: item.descricao_manual || 'Item Reintegrado',
                nf_entrada: item.nf_entrada || '', documento_compras: item.documento_compras || '',
                quantidade_disponivel: quantidadeDevolvida, quantidade_inicial: quantidadeDevolvida,
                status: 'Disponível', wbs: item.wbs_element || '',
                nome_projeto: item.nome_projeto || '', is_transferencia: false, alocacao: item.alocacao || '',
                fornecedor: item.fornecedor || '', referencia: item.referencia || '',
                unidade_medida: item.unidade_medida_manual || 'Unid', emissao_nf: item.emissao_nf || '',
                receb_nf: item.receb_nf || '', valor_unitario: item.valor_unitario_manual || 0,
                centro: item.centro || '', deposito: item.deposito || ''
              });
              estoqueAtual = novaLinha;
              estoquePorIdReintegracao.set(String(novaLinha.id), novaLinha);
              await db.atualizar('solicitacoes_itens', item.id, { estoque_id: novaLinha.id });
            } catch (e) { continue; }
          } else {
            const novaQuantidade = Number(estoqueAtual.quantidade_disponivel || 0) + quantidadeDevolvida;
            await db.atualizar('estoque', estoqueAtual.id, {
              quantidade_disponivel: novaQuantidade,
              status: 'Disponível',
            });
            estoqueAtual.quantidade_disponivel = novaQuantidade;
            estoqueAtual.status = 'Disponível';
          }

          if (wbsDestinoTransferencia) {
            const sapOrigin = normalizar(estoqueAtual.desenho_sap);
            const pnOrigin = normalizar(estoqueAtual.part_number);
            const wbsDestinoLimpo = normalizar(wbsDestinoTransferencia);
            const candidatosAmarelos = await obterCandidatosAmarelos(estoqueAtual.filial_id || '');
            const linhaAmarela = candidatosAmarelos.find((e) => {
              const bateWbs = normalizar(e.wbs) === wbsDestinoLimpo;
              const bateSapPn = (normalizar(e.desenho_sap) === sapOrigin) || (normalizar(e.part_number) === pnOrigin);
              return bateWbs && bateSapPn;
            });

            if (linhaAmarela) {
              const novoSaldoAmarelo = Math.max(0, Number(linhaAmarela.quantidade_disponivel || 0) - quantidadeDevolvida);
              const novoStatusAmarelo = novoSaldoAmarelo <= 0 ? 'Zerado' : 'Disponível';
              await db.atualizar('estoque', linhaAmarela.id, {
                quantidade_disponivel: novoSaldoAmarelo,
                status: novoStatusAmarelo,
              });
              linhaAmarela.quantidade_disponivel = novoSaldoAmarelo;
              linhaAmarela.status = novoStatusAmarelo;
            }
          }
        }
      }
    }
  }
  return { sucesso: true, numeroPL: numeroPLGerado };
});

const extrairIdDocumento = (url) => { const m = String(url).match(/\/api\/arquivos\/([A-Za-z0-9_-]+)/); return m ? m[1] : null; }

const salvarAnexosExtras = async (solicitacaoId, anexosArray) => {
  if (!anexosArray || anexosArray.length === 0) return false;
  await db.criarVarios('anexos', anexosArray.map((anexo) => ({ solicitacao_id: solicitacaoId, nome_arquivo: anexo.nome_arquivo, url_arquivo: anexo.url_arquivo, origem: 'logistica' })));
  return true;
};

const atualizarObservacoesLogistica = async (id, texto) => {
  return await db.atualizar('solicitacoes', id, { observacoes_logistica: texto || '' });
};

const deletarAnexo = async (anexoId) => {
  const anexo = await db.porId('anexos', anexoId);
  if (anexo && anexo.url_arquivo) {
    const idDocumento = extrairIdDocumento(anexo.url_arquivo);
    if (idDocumento) { try { await db.remover('documentos', idDocumento); } catch (erro) { } }
  }
  await db.remover('anexos', anexoId);
  return true;
};

const reverterItemParaEstoque = async (idItem, qtdDevolver) =>
  db.emFila(async () => {
  const itemPedido = await db.porId('solicitacoes_itens', idItem);
  if (!itemPedido) throw new Error('Item não encontrado na solicitação.');
  if (!itemPedido.estoque_id) throw new Error('Este item não possui vínculo direto com uma prateleira de estoque para devolução.');
  const itemEstoque = await db.porId('estoque', itemPedido.estoque_id);
  if (!itemEstoque) throw new Error('Material não encontrado no estoque para devolução.');

  const qtdRealDevolver = qtdDevolver ? Number(qtdDevolver) : Number(itemPedido.quantidade_solicitada);
  await db.atualizar('estoque', itemEstoque.id, { quantidade_disponivel: Number(itemEstoque.quantidade_disponivel || 0) + qtdRealDevolver, status: 'Disponível' });

  const novaQtdPedido = Number(itemPedido.quantidade_solicitada) - qtdRealDevolver;
  if (novaQtdPedido <= 0) await db.remover('solicitacoes_itens', idItem);
  else await db.atualizar('solicitacoes_itens', idItem, { quantidade_solicitada: novaQtdPedido });

  return true;
});

const buscarHistoricoItem = async (estoqueId) => {
  const itens = await db.listar('solicitacoes_itens', { filter: db.f('estoque_id = {:eid}', { eid: String(estoqueId) }) });
  const solicitacoes = await db.listarPorIds('solicitacoes', 'id', itens.map((i) => i.solicitacao_id));
  const porId = Object.fromEntries(solicitacoes.map((s) => [s.id, solicitacaoParaFront(s)]));

  return itens.map((item) => {
    const sol = porId[item.solicitacao_id];
    return { quantidade: item.quantidade_solicitada, dataSaida: formatarDataBrasil(sol?.created_at), solicitacao: sol?.id, solicitante: sol?.nome_solicitante, status: sol?.status, wbs: sol?.wbs_destino };
  });
};

const atualizarLocalizacao = async (id, dadosLocal) => {
  const atualizacaoSol = {};
  if (dadosLocal.filial) atualizacaoSol.filial_origem_id = dadosLocal.filial;
  if (dadosLocal.data_entrega !== undefined) atualizacaoSol.data_entrega = db.paraData(dadosLocal.data_entrega);

  if (Object.keys(atualizacaoSol).length > 0) await db.atualizar('solicitacoes', id, atualizacaoSol);

  if (dadosLocal.centro || dadosLocal.deposito) {
    const atualizacaoItens = {};
    if (dadosLocal.centro) atualizacaoItens.centro = dadosLocal.centro;
    if (dadosLocal.deposito) atualizacaoItens.deposito = dadosLocal.deposito;
    await db.atualizarOnde('solicitacoes_itens', db.f('solicitacao_id = {:sid}', { sid: id }), atualizacaoItens);
  }
  return true;
};

const atualizarItensDaSolicitacao = async (solicitacaoId, itens) =>
  db.emFila(async () => {
  const solicitacao = await db.porId('solicitacoes', solicitacaoId);
  if (!solicitacao) throw new Error('Solicitação não encontrada.');

  const itensRecebidos = Array.isArray(itens) ? itens : [];
  const itensDB = itensRecebidos.map((i) => ({
    solicitacao_id: solicitacaoId, estoque_id: limparIdEstoque(i.estoque_id || i.idBD), 
    desenho_sap_manual: i.desenho_sap || i.desenhoSAP || i.desenho_sap_manual || null,
    part_number_manual: i.part_number || i.numPecaFabricante || i.part_number_manual || null,
    fabricante: i.fabricante || null, fornecedor: i.fornecedor || null, referencia: i.referencia || null,
    quantidade_solicitada: Math.max(1, Number(i.qtd || i.qtdFornecida || i.quantidade_solicitada || i.quantidade || 1)),
    nf_entrada: i.nf_entrada || i.nfEntrada || null, unidade_medida_manual: i.unidade_medida || i.unidadeMedida || i.unidade_medida_manual || 'Unid',
    descricao_manual: limitarTexto(i.descricao || i.vendorDescription || i.materialDescription || i.descricao_manual || 'Sem descrição'),
    wbs_element: i.wbs_element || i.wbsElement || i.wbs || null, nome_projeto: i.nome_projeto || i.nomeProjeto || null,
    emissao_nf: i.emissao_nf || i.emissaoNF || null, receb_nf: i.receb_nf || i.recebNF || null,
    documento_compras: i.documento_compras || i.docCompras || null, valor_unitario_manual: obterPrecoInformado(i.valor_unitario_manual, i.valor_unitario, i.poNetPrice, i.val),
    centro: i.centro || null, deposito: i.deposito || null, alocacao: i.alocacao || null,
  }));

  // Alterações de quantidade em solicitações pendentes também precisam
  // respeitar as reservas já existentes, desconsiderando a própria PS.
  if (solicitacao.status === 'Pendente' && TIPOS_COM_SAIDA_DE_ESTOQUE.has(solicitacao.tipo)) {
    await validarItensContraSaldo({
      filialId: solicitacao.filial_origem_id,
      itens: itensDB,
      excluirSolicitacaoId: solicitacao.id,
      considerarSomenteAnterioresA: solicitacao.created_at,
      bloquearTransferidos: ['Transferencia WBS', 'Transfer. WBS'].includes(solicitacao.tipo),
    });
  }

  await db.removerOnde('solicitacoes_itens', db.f('solicitacao_id = {:sid}', { sid: solicitacaoId }));
  if (itensDB.length > 0) await db.criarVarios('solicitacoes_itens', itensDB);
  return true;
});

const listarDemandasPorEstoque = async (estoqueId) => {
  const itens = await db.listar('solicitacoes_itens', { filter: db.f('estoque_id = {:eid}', { eid: String(estoqueId) }) });
  const solicitacoes = await db.listarPorIds('solicitacoes', 'id', itens.map((i) => i.solicitacao_id));
  const porId = Object.fromEntries(solicitacoes.map((s) => [s.id, solicitacaoParaFront(s)]));

  const demandas = itens.filter((item) => porId[item.solicitacao_id]).map((item) => ({
    quantidade_solicitada: item.quantidade_solicitada,
    unidade_medida_manual: item.unidade_medida_manual,
    solicitacoes: porId[item.solicitacao_id],
  }));

  const edicoesCruas = await db.listar('historico_edicoes', { filter: db.f('estoque_id = {:eid}', { eid: String(estoqueId) }) });
  const edicoes = edicoesCruas.map((e) => ({ ...e, created_at: formatarDataBrasil(e.created_at) }));

  return { demandas, edicoes };
};


// ===================== RELATORIO DE EMBARQUE =====================
// Um PL so pode ser listado/impresso se o proprio PL e a solicitacao
// vinculada estiverem em um estado aprovado. A validacao e repetida no POST
// para impedir que um PL cancelado depois da selecao seja impresso.
const STATUS_APROVADOS_RELATORIO_EMBARQUE = new Set(['Em Separação', 'Concluído']);
const CAMPOS_SOLICITACAO_RELATORIO_EMBARQUE = [
  'id', 'ps', 'pl', 'nome_solicitante', 'tipo', 'status', 'filial_origem_id',
  'wbs_origem', 'wbs_destino', 'destino', 'data_aprovacao_pl', 'created_at',
  'data_entrega',
].join(',');
const CAMPOS_ITEM_RELATORIO_EMBARQUE = [
  'id', 'solicitacao_id', 'material_id', 'estoque_id',
  'desenho_sap_manual', 'part_number_manual', 'descricao_manual',
  'quantidade_solicitada', 'unidade_medida_manual', 'valor_unitario_manual',
  'fabricante', 'fornecedor', 'referencia', 'nf_entrada', 'wbs_element',
  'nome_projeto', 'documento_compras', 'centro', 'deposito', 'alocacao', 'created_at',
].join(',');

function criarErroRelatorioEmbarque(mensagem, statusCode = 400) {
  const erro = new Error(mensagem);
  erro.statusCode = statusCode;
  erro.publicMessage = mensagem;
  erro.code = 'RELATORIO_EMBARQUE_INVALIDO';
  return erro;
}

const listarPackingListsAprovadasParaEmbarque = async (page = 1, limit = 50, busca = '') => {
  const paginaAtual = Math.max(1, Math.floor(Number(page) || 1));
  const limitePagina = Math.min(100, Math.max(10, Math.floor(Number(limit) || 50)));
  const numeroBusca = String(busca || '').replace(/\D/g, '');

  const parametros = {
    separacao: 'Em Separação',
    concluido: 'Concluído',
  };
  let filtro = '(status = {:separacao} || status = {:concluido})';
  if (numeroBusca) {
    filtro = `(${filtro}) && numero_pl = {:numero}`;
    parametros.numero = Number(numeroBusca);
  }

  // packing_lists possui created_at, mas nao possui updated_at no schema atual.
  const resultado = await db.pagina('packing_lists', paginaAtual, limitePagina, {
    filter: db.f(filtro, parametros),
    sort: '-numero_pl',
    fields: 'id,numero_pl,solicitacao_id,status,created_at',
  });

  const solicitacaoIds = [...new Set(
    (resultado.items || []).map((pl) => pl.solicitacao_id).filter(Boolean).map(String)
  )];
  const solicitacoes = solicitacaoIds.length > 0
    ? await db.listarPorIds('solicitacoes', 'id', solicitacaoIds, {
        fields: CAMPOS_SOLICITACAO_RELATORIO_EMBARQUE,
      })
    : [];
  const solicitacoesPorId = new Map(solicitacoes.map((solicitacao) => [String(solicitacao.id), solicitacao]));

  const aprovadas = (resultado.items || [])
    .map((pl) => ({ pl, solicitacao: solicitacoesPorId.get(String(pl.solicitacao_id || '')) }))
    .filter(({ pl, solicitacao }) => (
      solicitacao &&
      STATUS_APROVADOS_RELATORIO_EMBARQUE.has(String(solicitacao.status || '')) &&
      String(solicitacao.tipo || '').toLowerCase() !== 'cancelado' &&
      STATUS_APROVADOS_RELATORIO_EMBARQUE.has(String(pl.status || ''))
    ))
    .map(({ pl, solicitacao }) => ({
      id: pl.id,
      numero_pl: pl.numero_pl,
      status: pl.status,
      created_at: pl.created_at,
      solicitacao_id: solicitacao.id,
      ps: solicitacao.ps || '-',
      solicitante: solicitacao.nome_solicitante || '-',
      tipo: solicitacao.tipo || '-',
      filial: solicitacao.filial_origem_id || '-',
      wbs_origem: solicitacao.wbs_origem || '-',
      wbs_destino: solicitacao.wbs_destino || '-',
      data_aprovacao_pl: solicitacao.data_aprovacao_pl || null,
      data_entrega: solicitacao.data_entrega || null,
    }));

  return {
    dados: aprovadas,
    // O total e o total de PLs que atendem o status do proprio registro.
    // O resultado pode ter menos registros apos validar o status da solicitacao.
    total: Number(resultado.totalItems) || 0,
    page: paginaAtual,
    limit: limitePagina,
    totalPages: Number(resultado.totalPages) || 1,
  };
};

const obterDadosRelatorioEmbarque = async (idsRecebidos = []) => {
  if (!Array.isArray(idsRecebidos)) {
    throw criarErroRelatorioEmbarque('Selecione um ou mais PLs para gerar o relatório.');
  }

  const ids = [...new Set(idsRecebidos.map((id) => String(id || '').trim()).filter(Boolean))];
  if (ids.length === 0) {
    throw criarErroRelatorioEmbarque('Selecione um ou mais PLs para gerar o relatório.');
  }
  if (ids.length > 100) {
    throw criarErroRelatorioEmbarque('Selecione no máximo 100 PLs por relatório.');
  }

  const packingLists = await db.listarPorIds('packing_lists', 'id', ids, {
    fields: 'id,numero_pl,solicitacao_id,status,created_at',
  });
  if (packingLists.length !== ids.length) {
    throw criarErroRelatorioEmbarque('Um ou mais PLs selecionados não existem mais. Atualize a lista e tente novamente.', 404);
  }

  const solicitacaoIds = [...new Set(packingLists.map((pl) => String(pl.solicitacao_id || '')).filter(Boolean))];
  const solicitacoes = solicitacaoIds.length > 0
    ? await db.listarPorIds('solicitacoes', 'id', solicitacaoIds, {
        fields: CAMPOS_SOLICITACAO_RELATORIO_EMBARQUE,
      })
    : [];
  const solicitacoesPorId = new Map(solicitacoes.map((solicitacao) => [String(solicitacao.id), solicitacao]));

  const selecionadosValidados = packingLists.map((pl) => {
    const solicitacao = solicitacoesPorId.get(String(pl.solicitacao_id || ''));
    const aprovado = (
      solicitacao &&
      STATUS_APROVADOS_RELATORIO_EMBARQUE.has(String(solicitacao.status || '')) &&
      String(solicitacao.tipo || '').toLowerCase() !== 'cancelado' &&
      STATUS_APROVADOS_RELATORIO_EMBARQUE.has(String(pl.status || ''))
    );

    if (!aprovado) {
      throw criarErroRelatorioEmbarque(
        `O PL #${pl.numero_pl || '?'} não está aprovado ou foi cancelado. Atualize a lista antes de gerar o PDF.`
      );
    }
    return { pl, solicitacao };
  });

  const itens = solicitacaoIds.length > 0
    ? await db.listarPorIds('solicitacoes_itens', 'solicitacao_id', solicitacaoIds, {
        fields: CAMPOS_ITEM_RELATORIO_EMBARQUE,
        sort: 'created_at',
      })
    : [];
  const itensPorSolicitacao = new Map();
  for (const item of itens) {
    const chave = String(item.solicitacao_id || '');
    if (!itensPorSolicitacao.has(chave)) itensPorSolicitacao.set(chave, []);
    itensPorSolicitacao.get(chave).push(item);
  }

  return selecionadosValidados
    .sort((a, b) => Number(a.pl.numero_pl || 0) - Number(b.pl.numero_pl || 0))
    .map(({ pl, solicitacao }) => ({
      id: pl.id,
      numero_pl: pl.numero_pl,
      status: pl.status,
      created_at: pl.created_at,
      solicitacao: {
        id: solicitacao.id,
        ps: solicitacao.ps || '-',
        pl: solicitacao.pl || (pl.numero_pl ? `PL #${pl.numero_pl}` : '-'),
        solicitante: solicitacao.nome_solicitante || '-',
        tipo: solicitacao.tipo || '-',
        status: solicitacao.status || '-',
        filial: solicitacao.filial_origem_id || '-',
        wbs_origem: solicitacao.wbs_origem || '-',
        wbs_destino: solicitacao.wbs_destino || '-',
        destino: solicitacao.destino || '-',
        data_aprovacao_pl: solicitacao.data_aprovacao_pl || null,
        data_entrega: solicitacao.data_entrega || null,
        created_at: solicitacao.created_at || null,
      },
      itens: itensPorSolicitacao.get(String(solicitacao.id)) || [],
    }));
};


module.exports = {
  listarSolicitacoes, obterSolicitacaoDetalhada, criarMaterial, criarTransferencia, criarEntrada, atualizarLocalizacao,
  criarCrossdocking, criarNotaFiscal, criarReintegracao, cancelarPL, atualizarStatus, atualizarObservacoesLogistica, deletarAnexo, reverterItemParaEstoque,
  buscarHistoricoItem, salvarAnexosExtras, atualizarItensDaSolicitacao, listarDemandasPorEstoque,
  criarRobotica, criarGeneralStock,
  obterMetricasDesempenhoCriacaoSolicitacao,
  listarPackingListsAprovadasParaEmbarque,
  obterDadosRelatorioEmbarque
};
