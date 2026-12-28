// =================================================================
// ARQUIVO: src/services/estoqueService.js
// DESCRICAO: Estoque fisico no PocketBase e calculo central de reservas.
// =================================================================
const db = require('../db');
const { performance } = require('perf_hooks');

// Tipos que comprometem saldo enquanto a solicitacao ainda esta pendente.
const TIPOS_QUE_RESERVAM = [
  'Material',
  'Transferencia WBS',
  'Transfer. WBS',
  'Crossdocking',
];

// A paginacao do estoque usa quatro leituras simultaneas, um aumento pequeno
// em relacao ao lote anterior (3), limitado para nao sobrecarregar o PocketBase.
const CONCORRENCIA_PAGINACAO_ESTOQUE = 4;

// Metricas locais para separar o custo do banco, das reservas e da preparacao
// da resposta. Nenhum dado dos materiais ou das solicitacoes e armazenado aqui.
const metricasDesempenhoEstoque = {
  totalListagens: 0,
  totalErros: 0,
  requisicoesCompartilhadas: 0,
  tempoBuscaTotalMs: 0,
  tempoReservasTotalMs: 0,
  tempoFormatacaoTotalMs: 0,
  tempoServicoTotalMs: 0,
  tempoLeituraVinculosTotalMs: 0,
  tempoAgrupamentoVinculosTotalMs: 0,
  tempoPreparacaoCrossdockTotalMs: 0,
  tempoDistribuicaoReservasTotalMs: 0,
  tempoFiltroSolicitacoesTotalMs: 0,
  ultimaListagem: null,
  resposta: {
    totalRespostas: 0,
    totalRespostasFinalizadas: 0,
    respostasComErro: 0,
    tempoJsonTotalMs: 0,
    tempoJsonMaximoMs: 0,
    ultimaTempoJsonMs: 0,
    tempoRespostaTotalMs: 0,
    tempoRespostaMaximoMs: 0,
    ultimaTempoRespostaMs: 0,
  },
};

const arredondarMs = (valor) => Number(Math.max(0, Number(valor) || 0).toFixed(1));

function registrarMetricasListagem(metrica) {
  metricasDesempenhoEstoque.totalListagens += 1;
  if (metrica.erro) metricasDesempenhoEstoque.totalErros += 1;
  metricasDesempenhoEstoque.tempoBuscaTotalMs += metrica.tempoBuscaMs || 0;
  metricasDesempenhoEstoque.tempoReservasTotalMs += metrica.tempoReservasMs || 0;
  metricasDesempenhoEstoque.tempoFormatacaoTotalMs += metrica.tempoFormatacaoMs || 0;
  metricasDesempenhoEstoque.tempoServicoTotalMs += metrica.tempoTotalServicoMs || 0;
  metricasDesempenhoEstoque.tempoLeituraVinculosTotalMs += metrica.tempoLeituraVinculosMs || 0;
  metricasDesempenhoEstoque.tempoAgrupamentoVinculosTotalMs += metrica.tempoAgrupamentoVinculosMs || 0;
  metricasDesempenhoEstoque.tempoPreparacaoCrossdockTotalMs += metrica.tempoPreparacaoCrossdockMs || 0;
  metricasDesempenhoEstoque.tempoDistribuicaoReservasTotalMs += metrica.tempoDistribuicaoReservasMs || 0;
  metricasDesempenhoEstoque.tempoFiltroSolicitacoesTotalMs += metrica.tempoFiltroSolicitacoesMs || 0;
  metricasDesempenhoEstoque.ultimaListagem = {
    ...metrica,
    tempoBuscaMs: arredondarMs(metrica.tempoBuscaMs),
    tempoReservasMs: arredondarMs(metrica.tempoReservasMs),
    tempoFormatacaoMs: arredondarMs(metrica.tempoFormatacaoMs),
    tempoTotalServicoMs: arredondarMs(metrica.tempoTotalServicoMs),
    tempoFiltroSolicitacoesMs: arredondarMs(metrica.tempoFiltroSolicitacoesMs),
    tempoLeituraVinculosMs: arredondarMs(metrica.tempoLeituraVinculosMs),
    tempoAgrupamentoVinculosMs: arredondarMs(metrica.tempoAgrupamentoVinculosMs),
    tempoPreparacaoCrossdockMs: arredondarMs(metrica.tempoPreparacaoCrossdockMs),
    tempoDistribuicaoReservasMs: arredondarMs(metrica.tempoDistribuicaoReservasMs),
  };
}

function registrarTempoJsonEstoque(tempoMs, statusCode) {
  const resposta = metricasDesempenhoEstoque.resposta;
  const duracao = Math.max(0, Number(tempoMs) || 0);
  resposta.totalRespostas += 1;
  if (Number(statusCode) >= 500) resposta.respostasComErro += 1;
  resposta.tempoJsonTotalMs += duracao;
  resposta.tempoJsonMaximoMs = Math.max(resposta.tempoJsonMaximoMs, duracao);
  resposta.ultimaTempoJsonMs = duracao;
}

function registrarTempoRespostaEstoque(tempoMs) {
  const resposta = metricasDesempenhoEstoque.resposta;
  const duracao = Math.max(0, Number(tempoMs) || 0);
  resposta.totalRespostasFinalizadas += 1;
  resposta.tempoRespostaTotalMs += duracao;
  resposta.tempoRespostaMaximoMs = Math.max(resposta.tempoRespostaMaximoMs, duracao);
  resposta.ultimaTempoRespostaMs = duracao;
}

function obterMetricasDesempenhoEstoque() {
  const total = metricasDesempenhoEstoque.totalListagens;
  const resposta = metricasDesempenhoEstoque.resposta;
  return {
    concorrenciaPaginacao: CONCORRENCIA_PAGINACAO_ESTOQUE,
    totalListagens: total,
    totalErros: metricasDesempenhoEstoque.totalErros,
    requisicoesCompartilhadas: metricasDesempenhoEstoque.requisicoesCompartilhadas,
    tempoMedioBuscaMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoBuscaTotalMs / total : 0),
    tempoMedioReservasMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoReservasTotalMs / total : 0),
    tempoMedioFormatacaoMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoFormatacaoTotalMs / total : 0),
    tempoMedioServicoMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoServicoTotalMs / total : 0),
    tempoMedioFiltroSolicitacoesMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoFiltroSolicitacoesTotalMs / total : 0),
    tempoMedioLeituraVinculosMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoLeituraVinculosTotalMs / total : 0),
    tempoMedioAgrupamentoVinculosMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoAgrupamentoVinculosTotalMs / total : 0),
    tempoMedioPreparacaoCrossdockMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoPreparacaoCrossdockTotalMs / total : 0),
    tempoMedioDistribuicaoReservasMs: arredondarMs(total ? metricasDesempenhoEstoque.tempoDistribuicaoReservasTotalMs / total : 0),
    ultimaListagem: metricasDesempenhoEstoque.ultimaListagem,
    resposta: {
      totalRespostas: resposta.totalRespostas,
      totalRespostasFinalizadas: resposta.totalRespostasFinalizadas,
      respostasComErro: resposta.respostasComErro,
      tempoMedioJsonMs: arredondarMs(resposta.totalRespostas ? resposta.tempoJsonTotalMs / resposta.totalRespostas : 0),
      tempoMaximoJsonMs: arredondarMs(resposta.tempoJsonMaximoMs),
      ultimaTempoJsonMs: arredondarMs(resposta.ultimaTempoJsonMs),
      tempoMedioRespostaMs: arredondarMs(resposta.totalRespostasFinalizadas ? resposta.tempoRespostaTotalMs / resposta.totalRespostasFinalizadas : 0),
      tempoMaximoRespostaMs: arredondarMs(resposta.tempoRespostaMaximoMs),
      ultimaTempoRespostaMs: arredondarMs(resposta.ultimaTempoRespostaMs),
    },
  };
}

const normalizar = (valor) => String(valor || '').trim().replace(/\s+/g, ' ').toUpperCase();

const normalizarIdentificador = (valor) => {
  const valorNormalizado = normalizar(valor);
  const invalidos = ['', '-', '—', '--', 'SEM-NF', 'SEM-PN', 'SEM-PEDIDO', 'N/A', 'NA'];
  return invalidos.includes(valorNormalizado) ? '' : valorNormalizado;
};

// Calcula reservas sobre os registros de estoque recebidos.
// Além de itens com estoque_id, reconhece Crossdockings ainda sem vínculo:
// - Saída parcial: NF + Pedido de Compra + Desenho SAP + quantidade.
// - Saída total: reserva o saldo livre de todos os registros da NF + Pedido.
// A ordenação por criação mantém as solicitações mais antigas na frente.
// Mantem o filtro por filial quando o chamador conhece o conjunto de filiais.
// O helper retorna a duracao real da consulta, inclusive quando e iniciado em paralelo
// com a leitura paginada do estoque.
async function buscarSolicitacoesPendentes(filiaisEstoque = null) {
  const parametros = { status: 'Pendente' };
  const expressaoTipos = TIPOS_QUE_RESERVAM
    .map((tipo, indice) => {
      parametros[`tipo${indice}`] = tipo;
      return `tipo = {:tipo${indice}}`;
    })
    .join(' || ');

  let expressaoFiliais = '';
  const filiais = Array.isArray(filiaisEstoque)
    ? [...new Set(filiaisEstoque.map((valor) => String(valor || '').trim()).filter(Boolean))]
    : [];

  if (filiais.length > 0) {
    const condicoesFiliais = ['filial_origem_id = {:filialVazia}'];
    parametros.filialVazia = '';
    filiais.forEach((filial, indice) => {
      parametros[`filial${indice}`] = filial;
      condicoesFiliais.push(`filial_origem_id = {:filial${indice}}`);
    });
    expressaoFiliais = ` && (${condicoesFiliais.join(' || ')})`;
  }

  const inicio = performance.now();
  const registros = await db.listar('solicitacoes', {
    filter: db.f(`status = {:status} && (${expressaoTipos})${expressaoFiliais}`, parametros),
    fields: 'id,tipo,filial_origem_id,documento_compras,observacoes,created_at',
    sort: 'created_at',
  });

  return {
    registros,
    tempoMs: arredondarMs(performance.now() - inicio),
  };
}

function chaveEstoqueCrossdock(filial, nf, pedido) {
  return JSON.stringify([String(filial || ''), nf, pedido]);
}

function adicionarValorUnico(conjunto, valor) {
  const normalizado = normalizarIdentificador(valor);
  if (normalizado) conjunto.add(normalizado);
  return normalizado;
}

// Calcula as reservas sem cache persistente. As solicitações podem ser consultadas
// em paralelo com as páginas de estoque; chamadas diretas continuam compatíveis.
const calcularReservasPendentes = async (estoques = [], opcoes = {}) => {
  const reservas = new Map();
  const diagnostico = opcoes && opcoes.__diagnostico ? opcoes.__diagnostico : null;
  const excluirSolicitacaoId = opcoes.excluirSolicitacaoId ? String(opcoes.excluirSolicitacaoId) : '';
  const considerarSomenteAnterioresA = opcoes.considerarSomenteAnterioresA || null;
  const converterData = (valor) => {
    if (!valor) return 0;
    const timestamp = new Date(String(valor).replace(' ', 'T')).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  };
  const dataReferencia = converterData(considerarSomenteAnterioresA);
  const listaEstoque = Array.isArray(estoques) ? estoques : [];

  if (diagnostico) {
    Object.assign(diagnostico, {
      solicitacoesPendentes: 0,
      solicitacoesConsideradas: 0,
      crossdockingsPendentes: 0,
      crossdockingsComBusca: 0,
      chavesCrossdockNecessarias: 0,
      registrosIndexadosCrossdock: 0,
      crossdockSolicitacoesSemNF: 0,
      crossdockSolicitacoesSemPedido: 0,
      crossdockPedidosViaNotasFiscais: 0,
      crossdockParesUsandoPedidoDaNota: 0,
      crossdockParesUsandoPedidoDaSolicitacao: 0,
      crossdockNotasComPedidoDivergenteSolicitacao: 0,
      crossdockNFsEncontradasNoEstoque: 0,
      crossdockPedidosEncontradosNoEstoque: 0,
      crossdockParesEncontradosSemFilial: 0,
      crossdockChavesComCorrespondenciaExata: 0,
      crossdockChavesSemCorrespondenciaNoConjunto: 0,
      estoqueRegistrosComNFEPedido: 0,
      itensSolicitacao: 0,
      notasFiscais: 0,
      indiceCrossdockConstruido: false,
      tempoConsultaSolicitacoesMs: 0,
      tempoConsultaVinculosMs: 0,
      tempoFiltroSolicitacoesMs: 0,
      tempoLeituraVinculosMs: 0,
      tempoAgrupamentoVinculosMs: 0,
      tempoPreparacaoCrossdockMs: 0,
      tempoDistribuicaoReservasMs: 0,
      tempoIndiceCrossdockMs: 0,
    });
  }

  if (listaEstoque.length === 0) return reservas;

  // Se a consulta foi antecipada pela rota, evitamos uma varredura previa do estoque.
  // Nos demais chamadores, preservamos o filtro por todas as filiais presentes.
  let resultadoPendentes;
  if (opcoes.__solicitacoesPendentesPromise) {
    const envelope = await opcoes.__solicitacoesPendentesPromise;
    if (!envelope || envelope.ok !== true) {
      throw (envelope && envelope.erro) || new Error('Falha ao consultar solicitações pendentes.');
    }
    resultadoPendentes = envelope.resultado;
  } else {
    const filiaisSet = new Set();
    let todosEstoquesTemFilial = true;
    for (const estoque of listaEstoque) {
      const filial = String(estoque.filial_id || '').trim();
      if (filial) filiaisSet.add(filial);
      else todosEstoquesTemFilial = false;
    }
    resultadoPendentes = await buscarSolicitacoesPendentes(
      todosEstoquesTemFilial ? [...filiaisSet] : null
    );
  }

  const pendentes = resultadoPendentes.registros || [];
  if (diagnostico) {
    diagnostico.solicitacoesPendentes = pendentes.length;
    diagnostico.tempoConsultaSolicitacoesMs = resultadoPendentes.tempoMs || 0;
  }

  const inicioFiltroSolicitacoes = performance.now();
  const pendentesFiltradas = pendentes.filter((solicitacao) => {
    if (String(solicitacao.id) === excluirSolicitacaoId) return false;
    if (!dataReferencia) return true;

    const dataSolicitacao = converterData(solicitacao.created_at);
    if (dataSolicitacao < dataReferencia) return true;
    if (dataSolicitacao > dataReferencia) return false;
    return String(solicitacao.id) < excluirSolicitacaoId;
  });

  if (diagnostico) {
    diagnostico.solicitacoesConsideradas = pendentesFiltradas.length;
    diagnostico.tempoFiltroSolicitacoesMs = arredondarMs(performance.now() - inicioFiltroSolicitacoes);
  }
  if (pendentesFiltradas.length === 0) return reservas;

  const idsSolicitacoes = pendentesFiltradas.map((item) => item.id);
  const idsCrossdockings = pendentesFiltradas
    .filter((item) => item.tipo === 'Crossdocking')
    .map((item) => item.id);
  if (diagnostico) diagnostico.crossdockingsPendentes = idsCrossdockings.length;

  // Itens e notas fiscais são independentes: consultamos em paralelo. Incluímos
  // doc_compras, existente no schema da coleção notas_fiscais, como fonte de PO.
  const inicioConsultaVinculos = performance.now();
  const [itensPendentes, notasFiscais] = await Promise.all([
    db.listarPorIds('solicitacoes_itens', 'solicitacao_id', idsSolicitacoes, {
      fields: 'id,solicitacao_id,estoque_id,quantidade_solicitada,desenho_sap_manual,nf_entrada,documento_compras',
    }),
    idsCrossdockings.length > 0
      ? db.listarPorIds('notas_fiscais', 'solicitacao_id', idsCrossdockings, {
          fields: 'solicitacao_id,numero_nf,doc_compras',
        })
      : Promise.resolve([]),
  ]);
  const tempoLeituraVinculosMs = performance.now() - inicioConsultaVinculos;
  const inicioAgrupamentoVinculos = performance.now();

  const itensPorSolicitacao = new Map();
  for (const item of itensPendentes) {
    const id = String(item.solicitacao_id);
    const lista = itensPorSolicitacao.get(id) || [];
    lista.push(item);
    itensPorSolicitacao.set(id, lista);
  }

  const notasPorSolicitacao = new Map();
  for (const nota of notasFiscais) {
    const id = String(nota.solicitacao_id);
    const lista = notasPorSolicitacao.get(id) || [];
    lista.push(nota);
    notasPorSolicitacao.set(id, lista);
  }

  // Um único mapa por ID permite distinguir itens já vinculados daqueles que
  // realmente precisam de correspondência NF/PO. Ele é reutilizado no cálculo.
  const estoquePorId = new Map();
  for (const estoque of listaEstoque) estoquePorId.set(String(estoque.id), estoque);

  const idsCrossdockingsComBusca = idsCrossdockings.filter((solicitacaoId) => {
    const itens = itensPorSolicitacao.get(String(solicitacaoId)) || [];
    return itens.length === 0 || itens.some((item) =>
      !item.estoque_id || !estoquePorId.has(String(item.estoque_id))
    );
  });

  if (diagnostico) diagnostico.crossdockingsComBusca = idsCrossdockingsComBusca.length;

  if (diagnostico) {
    diagnostico.itensSolicitacao = itensPendentes.length;
    diagnostico.notasFiscais = notasFiscais.length;
    diagnostico.tempoLeituraVinculosMs = arredondarMs(tempoLeituraVinculosMs);
    diagnostico.tempoAgrupamentoVinculosMs = arredondarMs(performance.now() - inicioAgrupamentoVinculos);
    // Mantido para compatibilidade: este campo continua medindo a leitura
    // mais a montagem dos mapas e a identificação dos Crossdockings sem vínculo.
    diagnostico.tempoConsultaVinculosMs = arredondarMs(performance.now() - inicioConsultaVinculos);
  }

  const inicioPreparacaoCrossdock = performance.now();
  const solicitacoesPorId = new Map(
    pendentesFiltradas.map((solicitacao) => [String(solicitacao.id), solicitacao])
  );
  const dadosCrossdockPorId = new Map();
  const chavesCrossdockNecessarias = new Set();
  const nfsCrossdockSolicitadas = new Set();
  const pedidosCrossdockSolicitados = new Set();
  const filiaisEsperadasPorParNFEPedido = new Map();

  for (const solicitacaoId of idsCrossdockingsComBusca) {
    const id = String(solicitacaoId);
    const solicitacao = solicitacoesPorId.get(id);
    const itens = itensPorSolicitacao.get(id) || [];
    const notas = notasPorSolicitacao.get(id) || [];
    if (!solicitacao) continue;

    const pedidoSolicitacao = normalizarIdentificador(solicitacao.documento_compras);
    const nfs = new Set();
    const pedidos = new Set();
    const pares = new Map();
    const paresUsandoPedidoDaNota = new Set();
    const paresUsandoPedidoDaSolicitacao = new Set();
    const notasComPedidoDivergenteSolicitacao = new Set();

    const adicionarPar = (nfValor, pedidoValor) => {
      const nf = normalizarIdentificador(nfValor);
      const pedido = normalizarIdentificador(pedidoValor);
      if (!nf || !pedido) return;
      nfs.add(nf);
      pedidos.add(pedido);
      const chave = chaveEstoqueCrossdock(solicitacao.filial_origem_id, nf, pedido);
      if (!pares.has(chave)) pares.set(chave, { chave, nf, pedido });
      chavesCrossdockNecessarias.add(chave);
      const chavePar = JSON.stringify([nf, pedido]);
      const filiaisEsperadas = filiaisEsperadasPorParNFEPedido.get(chavePar) || new Set();
      filiaisEsperadas.add(String(solicitacao.filial_origem_id || ''));
      filiaisEsperadasPorParNFEPedido.set(chavePar, filiaisEsperadas);
    };

    // Coleta todos os identificadores válidos antes de montar pares. O campo
    // doc_compras pertence à coleção notas_fiscais (não documento_compras).
    if (pedidoSolicitacao) pedidos.add(pedidoSolicitacao);
    for (const nota of notas) {
      adicionarValorUnico(nfs, nota.numero_nf);
      adicionarValorUnico(pedidos, nota.doc_compras);
    }
    for (const item of itens) {
      adicionarValorUnico(nfs, item.nf_entrada);
      adicionarValorUnico(pedidos, item.documento_compras);
    }

    // O pedido gravado na própria nota fiscal é a associação mais específica
    // para aquela NF. O documento geral da solicitação só é fallback quando
    // a nota não informa doc_compras; inverter essa prioridade cruza NF/PO
    // quando uma solicitação possui várias notas ou pedidos.
    for (const nota of notas) {
      const nf = normalizarIdentificador(nota.numero_nf);
      const pedidoNota = normalizarIdentificador(nota.doc_compras);
      const pedido = pedidoNota || pedidoSolicitacao;
      if (nf && pedido) {
        const chave = chaveEstoqueCrossdock(solicitacao.filial_origem_id, nf, pedido);
        adicionarPar(nf, pedido);
        if (pedidoNota) paresUsandoPedidoDaNota.add(chave);
        else if (pedidoSolicitacao) paresUsandoPedidoDaSolicitacao.add(chave);
        if (pedidoNota && pedidoSolicitacao && pedidoNota !== pedidoSolicitacao) {
          notasComPedidoDivergenteSolicitacao.add(nf);
        }
      }
    }

    // Os itens podem carregar NF/PO individual. Quando um campo está vazio,
    // usamos a fonte global apenas quando ela é inequívoca para a solicitação.
    for (const item of itens) {
      const nfItem = normalizarIdentificador(item.nf_entrada);
      const notaCorrespondente = nfItem
        ? notas.find((nota) => normalizarIdentificador(nota.numero_nf) === nfItem)
        : null;
      const nf = nfItem || (nfs.size === 1 ? [...nfs][0] : '');
      const pedidoItem = normalizarIdentificador(item.documento_compras);
      const pedidoNota = normalizarIdentificador(notaCorrespondente && notaCorrespondente.doc_compras);
      const pedidoUnico = pedidos.size === 1 ? [...pedidos][0] : '';
      // Prioridade: PO explícito no item, PO da nota correspondente à NF,
      // PO geral da solicitação e, por último, uma única opção inequívoca.
      const pedido = pedidoItem || pedidoNota || pedidoSolicitacao || pedidoUnico;
      if (nf && pedido) adicionarPar(nf, pedido);
    }

    // Compatibilidade para os dados antigos: uma única NF e um único PO ainda
    // formam um par válido, mesmo quando os campos estão em tabelas diferentes.
    if (pares.size === 0 && nfs.size === 1 && pedidos.size === 1) {
      adicionarPar([...nfs][0], [...pedidos][0]);
    }

    for (const nf of nfs) nfsCrossdockSolicitadas.add(nf);
    for (const pedido of pedidos) pedidosCrossdockSolicitados.add(pedido);

    if (diagnostico) {
      if (nfs.size === 0) diagnostico.crossdockSolicitacoesSemNF += 1;
      if (pedidos.size === 0) diagnostico.crossdockSolicitacoesSemPedido += 1;
      if (!pedidoSolicitacao && notas.some((nota) => normalizarIdentificador(nota.doc_compras))) {
        diagnostico.crossdockPedidosViaNotasFiscais += 1;
      }
      diagnostico.crossdockParesUsandoPedidoDaNota += paresUsandoPedidoDaNota.size;
      diagnostico.crossdockParesUsandoPedidoDaSolicitacao += paresUsandoPedidoDaSolicitacao.size;
      diagnostico.crossdockNotasComPedidoDivergenteSolicitacao += notasComPedidoDivergenteSolicitacao.size;
    }

    dadosCrossdockPorId.set(id, {
      nfs: [...nfs],
      pedidos: [...pedidos],
      pares: [...pares.values()],
      pedidoSolicitacao,
      notas,
    });
  }

  // O mapa por ID já foi montado para decidir quais Crossdockings precisam
  // de busca. Esta segunda passagem é feita apenas quando há chaves alternativas.
  const estoquePorNFEPedido = new Map();
  const nfsEncontradas = new Set();
  const pedidosEncontrados = new Set();
  const paresEncontradosEmOutraFilial = new Set();
  const chavesExatasEncontradas = new Set();
  let registrosComNFEPedido = 0;
  if (diagnostico) {
    diagnostico.tempoPreparacaoCrossdockMs = arredondarMs(performance.now() - inicioPreparacaoCrossdock);
  }
  const inicioIndiceCrossdock = performance.now();

  if (chavesCrossdockNecessarias.size > 0) {
    for (const estoque of listaEstoque) {
      const nf = normalizarIdentificador(estoque.nf_entrada);
      const pedido = normalizarIdentificador(estoque.documento_compras);
      if (nf && nfsCrossdockSolicitadas.has(nf)) nfsEncontradas.add(nf);
      if (pedido && pedidosCrossdockSolicitados.has(pedido)) pedidosEncontrados.add(pedido);
      if (!nf || !pedido) continue;

      registrosComNFEPedido += 1;
      const chavePar = JSON.stringify([nf, pedido]);
      const filiaisEsperadas = filiaisEsperadasPorParNFEPedido.get(chavePar);
      const filialEstoque = String(estoque.filial_id || '');
      if (filiaisEsperadas) {
        if (filiaisEsperadas.has(filialEstoque)) {
          chavesExatasEncontradas.add(chaveEstoqueCrossdock(filialEstoque, nf, pedido));
        } else {
          paresEncontradosEmOutraFilial.add(chavePar);
        }
      }

      const chave = chaveEstoqueCrossdock(filialEstoque, nf, pedido);
      if (!chavesCrossdockNecessarias.has(chave)) continue;

      let grupo = estoquePorNFEPedido.get(chave);
      if (!grupo) {
        grupo = { itens: [], porSAP: new Map() };
        estoquePorNFEPedido.set(chave, grupo);
      }
      grupo.itens.push(estoque);

      const sap = normalizarIdentificador(estoque.desenho_sap);
      if (sap) {
        const itensSAP = grupo.porSAP.get(sap) || [];
        itensSAP.push(estoque);
        grupo.porSAP.set(sap, itensSAP);
      }
    }
  }

  if (diagnostico) {
    diagnostico.indiceCrossdockConstruido = chavesCrossdockNecessarias.size > 0;
    diagnostico.chavesCrossdockNecessarias = chavesCrossdockNecessarias.size;
    diagnostico.registrosIndexadosCrossdock = [...estoquePorNFEPedido.values()]
      .reduce((total, grupo) => total + grupo.itens.length, 0);
    diagnostico.crossdockNFsEncontradasNoEstoque = nfsEncontradas.size;
    diagnostico.crossdockPedidosEncontradosNoEstoque = pedidosEncontrados.size;
    diagnostico.crossdockParesEncontradosSemFilial = paresEncontradosEmOutraFilial.size;
    diagnostico.crossdockChavesComCorrespondenciaExata = chavesExatasEncontradas.size;
    diagnostico.crossdockChavesSemCorrespondenciaNoConjunto =
      Math.max(0, chavesCrossdockNecessarias.size - chavesExatasEncontradas.size);
    diagnostico.estoqueRegistrosComNFEPedido = registrosComNFEPedido;
    diagnostico.tempoIndiceCrossdockMs = arredondarMs(performance.now() - inicioIndiceCrossdock);
  }

  const adicionarReserva = (estoqueId, quantidade) => {
    const id = String(estoqueId || '');
    if (!id || !estoquePorId.has(id)) return;
    const qtd = Number(quantidade || 0);
    if (!Number.isFinite(qtd) || qtd <= 0) return;
    reservas.set(id, (reservas.get(id) || 0) + qtd);
  };

  const obterSaldoLivreAtual = (estoque) => {
    const saldo = Number(estoque.quantidade_disponivel || 0);
    return Math.max(0, saldo - (reservas.get(String(estoque.id)) || 0));
  };

  const distribuirReserva = (candidatos, quantidade) => {
    let restante = Math.max(0, Number(quantidade || 0));
    for (const estoque of candidatos) {
      if (restante <= 0) break;
      const livre = obterSaldoLivreAtual(estoque);
      if (livre <= 0) continue;
      const reservarAgora = Math.min(livre, restante);
      adicionarReserva(estoque.id, reservarAgora);
      restante -= reservarAgora;
    }
  };

  const inicioDistribuicaoReservas = performance.now();
  for (const solicitacao of pendentesFiltradas) {
    const itens = itensPorSolicitacao.get(String(solicitacao.id)) || [];

    if (solicitacao.tipo !== 'Crossdocking') {
      for (const item of itens) {
        if (item.estoque_id) adicionarReserva(item.estoque_id, item.quantidade_solicitada);
      }
      continue;
    }

    const itensSemVinculo = [];
    for (const item of itens) {
      if (item.estoque_id && estoquePorId.has(String(item.estoque_id))) {
        adicionarReserva(item.estoque_id, item.quantidade_solicitada);
      } else {
        itensSemVinculo.push(item);
      }
    }

    if (itens.length > 0 && itensSemVinculo.length === 0) continue;

    const dadosCrossdock = dadosCrossdockPorId.get(String(solicitacao.id)) || {};
    const observacoes = String(solicitacao.observacoes || '');
    const ehParcial = /sa[íi]da\s+parcial/i.test(observacoes) ||
      (itens.length > 0 && !/sa[íi]da\s+total/i.test(observacoes));

    // Saída total sem itens: percorre todas as NF/PO explícitas da solicitação,
    // sem duplicar linhas de estoque quando pares diferentes convergirem.
    if (!ehParcial && itens.length === 0) {
      const vistos = new Set();
      for (const par of (dadosCrossdock.pares || [])) {
        const grupo = estoquePorNFEPedido.get(par.chave);
        if (!grupo) continue;
        for (const estoque of grupo.itens) {
          const id = String(estoque.id);
          if (vistos.has(id)) continue;
          vistos.add(id);
          distribuirReserva([estoque], obterSaldoLivreAtual(estoque));
        }
      }
      continue;
    }

    // Saída parcial: escolhe a chave explícita do item. Só usa a chave global
    // quando existe uma única possibilidade, evitando reservar outro pedido.
    for (const item of itensSemVinculo) {
      const nfItem = normalizarIdentificador(item.nf_entrada);
      const notasCorrespondentes = nfItem
        ? (dadosCrossdock.notas || []).filter((nota) => normalizarIdentificador(nota.numero_nf) === nfItem)
        : [];
      const pedidosDasNotas = [...new Set(notasCorrespondentes
        .map((nota) => normalizarIdentificador(nota.doc_compras))
        .filter(Boolean))];
      const nf = nfItem || ((dadosCrossdock.nfs || []).length === 1 ? dadosCrossdock.nfs[0] : '');
      const pedidoItem = normalizarIdentificador(item.documento_compras);
      // Se a mesma NF estiver ligada a mais de um pedido, não escolhemos um
      // arbitrariamente: exige-se o PO no item/solicitação ou uma única opção.
      const pedidoNota = pedidosDasNotas.length === 1 ? pedidosDasNotas[0] : '';
      // Mantem a mesma precedencia usada na montagem das chaves: item, nota,
      // solicitacao e somente depois uma opcao global inequivoca.
      const pedido = pedidoItem || pedidoNota || dadosCrossdock.pedidoSolicitacao ||
        ((dadosCrossdock.pedidos || []).length === 1 ? dadosCrossdock.pedidos[0] : '');

      let parEscolhido = null;
      if (nf && pedido) {
        const chave = chaveEstoqueCrossdock(solicitacao.filial_origem_id, nf, pedido);
        parEscolhido = (dadosCrossdock.pares || []).find((par) => par.chave === chave) || null;
      } else if ((dadosCrossdock.pares || []).length === 1) {
        parEscolhido = dadosCrossdock.pares[0];
      }

      if (!parEscolhido) continue;
      const grupo = estoquePorNFEPedido.get(parEscolhido.chave);
      const sapEsperado = normalizarIdentificador(item.desenho_sap_manual);
      if (!sapEsperado || !grupo) continue;
      const candidatos = grupo.porSAP.get(sapEsperado) || [];
      distribuirReserva(candidatos, item.quantidade_solicitada);
    }
  }

  if (diagnostico) {
    diagnostico.tempoDistribuicaoReservasMs = arredondarMs(performance.now() - inicioDistribuicaoReservas);
  }
  return reservas;
};

// Datas do estoque que precisam voltar como ISO (ou null) para o front.
const paraFront = (r) => ({
  ...r,
  data_necessidade: db.dt(r.data_necessidade),
  created_at: db.dt(r.created_at),
  updated_at: db.dt(r.updated_at),
});

// Pagina o estoque sem depender de uma funcao nova exportada por db.js.
// db.pagina ja existe nas versoes anteriores do projeto e mantem a medicao
// individual de cada requisicao. Assim, o service continua compativel caso
// apenas este arquivo seja substituido durante uma atualizacao.
async function listarEstoquePaginado(colecao, opcoes = {}, porPagina = 1000, concorrencia = CONCORRENCIA_PAGINACAO_ESTOQUE) {
  const limite = Math.max(1, Math.min(1000, Number(porPagina) || 1000));
  const paralelismo = Math.max(1, Math.min(4, Number(concorrencia) || CONCORRENCIA_PAGINACAO_ESTOQUE));

  // Compatibilidade com uma instalacao que ja tenha a funcao auxiliar no db.
  if (typeof db.listarPaginadoConcorrente === 'function') {
    return db.listarPaginadoConcorrente(colecao, opcoes, limite, paralelismo);
  }

  if (typeof db.pagina !== 'function') {
    // Fallback final: a listagem antiga continua funcionando, sem bloquear
    // a pagina de estoque por falta do helper de paginacao.
    return db.listar(colecao, { ...opcoes, batch: limite });
  }

  const primeiraPagina = await db.pagina(colecao, 1, limite, opcoes);
  const totalPaginas = Math.max(1, Number(primeiraPagina.totalPages) || 1);
  const registros = [...(primeiraPagina.items || [])];

  for (let inicio = 2; inicio <= totalPaginas; inicio += paralelismo) {
    const fim = Math.min(totalPaginas, inicio + paralelismo - 1);
    const paginas = [];
    for (let numero = inicio; numero <= fim; numero += 1) {
      paginas.push(db.pagina(colecao, numero, limite, opcoes));
    }

    const resultados = await Promise.all(paginas);
    for (const resultado of resultados) registros.push(...(resultado.items || []));
  }

  return registros;
}

// Evita que varias telas solicitem exatamente a mesma listagem pesada ao
// mesmo tempo. Nao ha cache persistente: depois que a resposta termina, a
// proxima chamada consulta o banco novamente e recebe os dados mais recentes.
const listagensEstoqueEmAndamento = new Map();

const listarEstoqueGeral = async (filial = '', incluirZerados = false) => {
  const filialChave = filial === '' || filial == null ? 'TODOS' : String(filial);
  const chave = `${filialChave}|${incluirZerados ? 'todos' : 'com-saldo'}`;
  const existente = listagensEstoqueEmAndamento.get(chave);
  if (existente) {
    metricasDesempenhoEstoque.requisicoesCompartilhadas += 1;
    return existente;
  }

  const requisicao = (async () => {
    const inicioServico = performance.now();
    const metrica = {
      filial: filialChave,
      incluirZerados: Boolean(incluirZerados),
      concorrenciaPaginacao: CONCORRENCIA_PAGINACAO_ESTOQUE,
      registros: 0,
      reservasCalculadas: 0,
      solicitacoesPendentes: 0,
      solicitacoesConsideradas: 0,
      crossdockingsPendentes: 0,
      itensSolicitacao: 0,
      notasFiscais: 0,
      indiceCrossdockConstruido: false,
      crossdockSolicitacoesSemNF: 0,
      crossdockSolicitacoesSemPedido: 0,
      crossdockPedidosViaNotasFiscais: 0,
      crossdockParesUsandoPedidoDaNota: 0,
      crossdockParesUsandoPedidoDaSolicitacao: 0,
      crossdockNotasComPedidoDivergenteSolicitacao: 0,
      crossdockNFsEncontradasNoEstoque: 0,
      crossdockPedidosEncontradosNoEstoque: 0,
      crossdockParesEncontradosSemFilial: 0,
      crossdockChavesComCorrespondenciaExata: 0,
      crossdockChavesSemCorrespondenciaNoConjunto: 0,
      estoqueRegistrosComNFEPedido: 0,
      tempoConsultaSolicitacoesMs: 0,
      tempoConsultaVinculosMs: 0,
      tempoFiltroSolicitacoesMs: 0,
      tempoLeituraVinculosMs: 0,
      tempoAgrupamentoVinculosMs: 0,
      tempoPreparacaoCrossdockMs: 0,
      tempoDistribuicaoReservasMs: 0,
      tempoIndiceCrossdockMs: 0,
      tempoBuscaMs: 0,
      tempoReservasMs: 0,
      tempoFormatacaoMs: 0,
      tempoTotalServicoMs: 0,
      erroCalculoReservas: false,
      erro: false,
    };

    try {
      const condicoes = [];
      const parametros = {};
      if (!incluirZerados) condicoes.push('quantidade_disponivel > 0');
      if (filial && filial !== 'TODOS') {
        condicoes.push('filial_id = {:filial}');
        parametros.filial = String(filial);
      }

      // A consulta de solicitações pendentes não depende das páginas de estoque.
      // Iniciá-la em paralelo reduz a latência total sem manter cache após a resposta.
      const filiaisParaConsulta = filial && filial !== 'TODOS' ? [String(filial)] : null;
      const solicitacoesPendentesPromise = filiaisParaConsulta
        ? buscarSolicitacoesPendentes(filiaisParaConsulta)
            .then((resultado) => ({ ok: true, resultado }))
            .catch((erro) => ({ ok: false, erro }))
        : null;

      const inicioBusca = performance.now();
      const itens = await listarEstoquePaginado('estoque', {
        filter: condicoes.length ? db.f(condicoes.join(' && '), parametros) : '',
        sort: 'part_number',
      }, 1000, CONCORRENCIA_PAGINACAO_ESTOQUE);
      metrica.tempoBuscaMs = performance.now() - inicioBusca;
      metrica.registros = itens.length;

      let mapaReservas = new Map();
      const diagnosticoReservas = {};
      const inicioReservas = performance.now();
      try {
        mapaReservas = await calcularReservasPendentes(itens, {
          __diagnostico: diagnosticoReservas,
          ...(solicitacoesPendentesPromise
            ? { __solicitacoesPendentesPromise: solicitacoesPendentesPromise }
            : {}),
        });
      } catch (erro) {
        metrica.erroCalculoReservas = true;
        // Preserva o comportamento anterior: falha nas reservas nao oculta os itens.
        console.error('[Erro ao calcular reservas do estoque]:', erro.message);
      }
      metrica.tempoReservasMs = performance.now() - inicioReservas;
      metrica.reservasCalculadas = mapaReservas.size;
      Object.assign(metrica, diagnosticoReservas);

      const inicioFormatacao = performance.now();
      const dados = itens.map((item) => ({
        ...paraFront(item),
        quantidade_reservada: mapaReservas.get(String(item.id)) || 0,
      }));
      metrica.tempoFormatacaoMs = performance.now() - inicioFormatacao;
      metrica.tempoTotalServicoMs = performance.now() - inicioServico;
      registrarMetricasListagem(metrica);
      return dados;
    } catch (erro) {
      metrica.erro = true;
      metrica.tempoTotalServicoMs = performance.now() - inicioServico;
      registrarMetricasListagem(metrica);
      throw erro;
    }
  })();

  listagensEstoqueEmAndamento.set(chave, requisicao);
  try {
    return await requisicao;
  } finally {
    if (listagensEstoqueEmAndamento.get(chave) === requisicao) {
      listagensEstoqueEmAndamento.delete(chave);
    }
  }
};

// Atualiza o item e regista cada campo alterado no historico.
const atualizarItemEstoque = async (id, dadosAtualizados) =>
  db.emFila(async () => {
  const usuarioEditor = dadosAtualizados.usuario_editor || 'Sistema';
  delete dadosAtualizados.usuario_editor;

  const camposExclusivosDaExclusao = [
    'excluido', 'excluido_em', 'excluido_por_id', 'excluido_por_nome', 'excluido_por_email',
    'historico_entradas',
  ];
  if (camposExclusivosDaExclusao.some((campo) => Object.prototype.hasOwnProperty.call(dadosAtualizados, campo))) {
    throw criarErroExclusao('CAMPO_PROTEGIDO', 'Campos internos de exclusão e histórico só podem ser alterados pelas rotinas internas do sistema.', 403);
  }

  // O saldo fisico do estoque deve ser sempre um inteiro nao negativo.
  // Valida aqui tambem para impedir gravacoes invalidas feitas diretamente pela API.
  if (Object.prototype.hasOwnProperty.call(dadosAtualizados, 'quantidade_disponivel')) {
    const quantidadeRecebida = dadosAtualizados.quantidade_disponivel;
    const quantidadeTexto = typeof quantidadeRecebida === 'string'
      ? quantidadeRecebida
      : null;
    const quantidadeValida = typeof quantidadeRecebida === 'number'
      ? Number.isSafeInteger(quantidadeRecebida)
      : typeof quantidadeRecebida === 'string'
        && /^\d+$/.test(quantidadeTexto)
        && Number.isSafeInteger(Number(quantidadeTexto));

    if (!quantidadeValida || Number(quantidadeRecebida) < 0) {
      const erro = new Error(
        'Quantidade disponível inválida. Informe somente um número inteiro não negativo.'
      );
      erro.statusCode = 400;
      erro.code = 'QUANTIDADE_INVALIDA';
      throw erro;
    }

    dadosAtualizados.quantidade_disponivel = Number(quantidadeRecebida);
  }

  const itemAntigo = await db.porId('estoque', id);
  if (!itemAntigo) throw new Error('Item de estoque nao encontrado.');

  // Se o saldo aumentar por edição manual na Visão Geral, registra apenas a diferença
  // positiva. A quantidade anterior continua preservada no restante do histórico.
  if (Object.prototype.hasOwnProperty.call(dadosAtualizados, 'quantidade_disponivel')) {
    const saldoAnterior = Math.max(0, Number(itemAntigo.quantidade_disponivel || 0));
    const saldoNovo = Math.max(0, Number(dadosAtualizados.quantidade_disponivel || 0));
    const quantidadeAdicionada = saldoNovo - saldoAnterior;

    if (quantidadeAdicionada > 0) {
      const historicoEntradas = Array.isArray(itemAntigo.historico_entradas)
        ? itemAntigo.historico_entradas
        : [];
      dadosAtualizados.historico_entradas = [
        ...historicoEntradas,
        {
          tipo: 'Ajuste manual de entrada',
          quantidade: quantidadeAdicionada,
          data_entrada: new Date().toISOString(),
          solicitacao_id: '',
          ps: '',
          solicitacao_item_id: '',
          nf_entrada: String(itemAntigo.nf_entrada || ''),
          documento_compras: String(itemAntigo.documento_compras || ''),
          usuario: String(usuarioEditor || 'Sistema'),
          observacao: 'Aumento manual do saldo na Visão Geral do Estoque.',
        },
      ];
    }
  }

  const historico = [];
  for (const campo in dadosAtualizados) {
    // O histórico de entradas é um JSON crescente e já tem sua própria trilha.
    // Não o duplicamos em historico_edicoes (campos de texto limitados a 2.000 chars).
    if (campo === 'historico_entradas') continue;

    const valorVelho = String(itemAntigo[campo] ?? '');
    const valorNovo = String(dadosAtualizados[campo] ?? '');

    if (valorVelho !== valorNovo) {
      historico.push({
        estoque_id: id,
        usuario: usuarioEditor,
        campo_alterado: campo,
        valor_antigo: valorVelho,
        valor_novo: valorNovo,
      });
    }
  }

  await db.atualizar('estoque', id, dadosAtualizados);

  for (const registro of historico) {
    await db.criar('historico_edicoes', registro);
  }

  return true;
});


// Erros de regra de negocio retornados ao controller sem apagar o item.
function criarErroExclusao(codigo, mensagem, statusCode = 409) {
  const erro = new Error(mensagem);
  erro.code = codigo;
  erro.statusCode = statusCode;
  return erro;
}

// Crossdockings podem referenciar o estoque indiretamente por filial + NF +
// pedido + SAP, mesmo quando solicitacoes_itens.estoque_id ainda esta vazio.
// Essa consulta considera todos os status: concluida/cancelada tambem e historico.
async function localizarVinculosCrossdockingImplicitos(itemEstoque) {
  const filial = String(itemEstoque.filial_id || '').trim();
  const nfEstoque = normalizarIdentificador(itemEstoque.nf_entrada);
  const pedidoEstoque = normalizarIdentificador(itemEstoque.documento_compras);
  const sapEstoque = normalizarIdentificador(itemEstoque.desenho_sap);

  if (!filial || !nfEstoque || !pedidoEstoque) return [];

  const crossdockings = await db.listar('solicitacoes', {
    filter: db.f('tipo = {:tipo} && filial_origem_id = {:filial}', {
      tipo: 'Crossdocking',
      filial,
    }),
    fields: 'id,ps,tipo,filial_origem_id,documento_compras,observacoes,status,created_at',
    batch: 500,
  });

  if (crossdockings.length === 0) return [];

  const ids = crossdockings.map((solicitacao) => String(solicitacao.id));
  const [notas, itens] = await Promise.all([
    db.listarPorIds('notas_fiscais', 'solicitacao_id', ids, {
      fields: 'solicitacao_id,numero_nf',
    }),
    db.listarPorIds('solicitacoes_itens', 'solicitacao_id', ids, {
      fields: 'id,solicitacao_id,estoque_id,desenho_sap_manual,nf_entrada,documento_compras',
    }),
  ]);

  const notasPorSolicitacao = new Map();
  for (const nota of notas) {
    const chave = String(nota.solicitacao_id || '');
    if (!notasPorSolicitacao.has(chave)) notasPorSolicitacao.set(chave, []);
    notasPorSolicitacao.get(chave).push(nota.numero_nf);
  }

  const itensPorSolicitacao = new Map();
  for (const linha of itens) {
    const chave = String(linha.solicitacao_id || '');
    if (!itensPorSolicitacao.has(chave)) itensPorSolicitacao.set(chave, []);
    itensPorSolicitacao.get(chave).push(linha);
  }

  const encontrados = [];
  for (const solicitacao of crossdockings) {
    const id = String(solicitacao.id);
    const linhas = itensPorSolicitacao.get(id) || [];
    const nfsSolicitacao = [
      ...(notasPorSolicitacao.get(id) || []),
      ...linhas.map((linha) => linha.nf_entrada),
    ].map(normalizarIdentificador).filter(Boolean);
    const pedidosSolicitacao = [
      solicitacao.documento_compras,
      ...linhas.map((linha) => linha.documento_compras),
    ].map(normalizarIdentificador).filter(Boolean);

    // Algumas solicitações podem conter mais de uma NF/pedido; qualquer chave
    // que corresponda ao item é suficiente para interromper uma exclusão insegura.
    if (!nfsSolicitacao.includes(nfEstoque)) continue;
    if (!pedidosSolicitacao.includes(pedidoEstoque)) continue;

    // No motor de reservas, Crossdocking sem linhas e sem indicacao de saida
    // parcial corresponde a saida total da NF + pedido: todos os itens do grupo.
    if (linhas.length === 0) {
      if (!/sa[íi]da\s+parcial/i.test(String(solicitacao.observacoes || ''))) {
        encontrados.push(solicitacao);
      }
      continue;
    }

    const linhasSemVinculo = linhas.filter((linha) => !String(linha.estoque_id || '').trim());
    const temLinhaAmbigua = linhasSemVinculo.some((linha) => {
      const sapLinha = normalizarIdentificador(linha.desenho_sap_manual);
      // Sem SAP suficiente para excluir uma correspondencia, bloqueamos.
      // E uma decisao conservadora: melhor exigir conferencia do que perder historico.
      if (!sapEstoque || !sapLinha) return true;
      return sapLinha === sapEstoque;
    });

    if (temLinhaAmbigua) encontrados.push(solicitacao);
  }

  return encontrados;
}

async function verificarVinculosAntesDaExclusao(item) {
  // Nao filtra status. Uma linha em solicitacoes_itens bloqueia mesmo que a
  // solicitacao esteja concluida, cancelada ou com o cabecalho indisponivel.
  const vinculosDiretos = await db.listar('solicitacoes_itens', {
    filter: db.f('estoque_id = {:estoqueId}', { estoqueId: String(item.id) }),
    fields: 'id,solicitacao_id,estoque_id',
    batch: 500,
  });

  if (vinculosDiretos.length > 0) {
    const idsSolicitacoes = [...new Set(vinculosDiretos.map((linha) => linha.solicitacao_id).filter(Boolean).map(String))];
    const solicitacoes = idsSolicitacoes.length > 0
      ? await db.listarPorIds('solicitacoes', 'id', idsSolicitacoes, { fields: 'id,ps,status,tipo' })
      : [];
    const identificadores = solicitacoes.map((solicitacao) => solicitacao.ps).filter(Boolean).slice(0, 5);
    const sufixo = identificadores.length ? ` Referências: ${identificadores.join(', ')}.` : '';
    throw criarErroExclusao(
      'ESTOQUE_VINCULADO',
      `Exclusão bloqueada: este item está vinculado a ${vinculosDiretos.length} linha(s) de solicitação.${sufixo}`
    );
  }

  const vinculosCrossdocking = await localizarVinculosCrossdockingImplicitos(item);
  if (vinculosCrossdocking.length > 0) {
    const identificadores = vinculosCrossdocking.map((solicitacao) => solicitacao.ps || solicitacao.id).slice(0, 5);
    throw criarErroExclusao(
      'ESTOQUE_VINCULADO_CROSSDOCKING',
      `Exclusão bloqueada: o item corresponde a um Crossdocking pela filial, NF e pedido de compra${identificadores.length ? ` (${identificadores.join(', ')})` : ''}.`
    );
  }
}

// Exclusao logica: preserva a linha original no banco e grava uma copia imutavel
// dos dados e da identidade do administrador em uma colecao separada.
const excluirItemEstoque = async (id, usuarioAdministrador) => db.emFila(async () => {
  const item = await db.porId('estoque', id);
  if (!item) {
    throw criarErroExclusao('ITEM_NAO_ENCONTRADO', 'Item de estoque não encontrado ou já inativado.', 404);
  }

  try {
    await verificarVinculosAntesDaExclusao(item);
  } catch (erro) {
    if (erro && erro.statusCode) throw erro;
    console.error('[Falha ao verificar vínculos antes da exclusão]:', erro);
    throw criarErroExclusao(
      'FALHA_VERIFICACAO_VINCULOS',
      'Não foi possível verificar todas as solicitações relacionadas. Nenhuma exclusão foi realizada. Tente novamente.',
      503
    );
  }

  if (String((usuarioAdministrador && usuarioAdministrador.cargo) || '').trim().toUpperCase() !== 'ADM') {
    throw criarErroExclusao('ACESSO_NEGADO', 'Somente administradores (ADM) podem excluir itens do estoque.', 403);
  }

  const idAdministrador = String((usuarioAdministrador && usuarioAdministrador.id) || '');
  if (!idAdministrador) {
    throw criarErroExclusao('ADMIN_NAO_IDENTIFICADO', 'Não foi possível identificar o administrador responsável.', 401);
  }

  // Segunda conferência imediatamente antes de gravar a exclusão. Isso reduz
  // a janela em que uma sessão poderia continuar autorizada após rebaixamento.
  let administradorAtual;
  try {
    administradorAtual = await db.porId('usuarios', idAdministrador);
  } catch (erro) {
    console.error('[Falha ao reconfirmar o administrador antes da exclusão]:', erro);
    throw criarErroExclusao(
      'FALHA_VALIDACAO_ADMIN',
      'Não foi possível confirmar sua permissão no banco. Nenhuma exclusão foi realizada.',
      503
    );
  }

  if (!administradorAtual || String(administradorAtual.cargo || '').trim().toUpperCase() !== 'ADM') {
    throw criarErroExclusao('ACESSO_NEGADO', 'Somente administradores (ADM) podem excluir itens do estoque.', 403);
  }

  const nomeAdministrador = String(
    administradorAtual.nome_completo || administradorAtual.nome || administradorAtual.email || 'Administrador'
  );
  const emailAdministrador = String(administradorAtual.email || '');
  const dataExclusao = new Date().toISOString();
  let auditoria;
  try {
    // A auditoria é criada primeiro. Se não puder ser persistida, o item continua ativo.
    auditoria = await db.criar('historico_exclusoes_estoque', {
      estoque_id: String(item.id),
      usuario_id: idAdministrador,
      usuario_nome: nomeAdministrador,
      usuario_email: emailAdministrador,
      usuario_cargo: 'ADM',
      status: 'EM_ANDAMENTO',
      data_exclusao: dataExclusao,
      dados_item: { ...item },
      erro: '',
    });
  } catch (erro) {
    console.error('[Falha ao registrar auditoria de exclusão]:', erro);
    throw criarErroExclusao(
      'FALHA_AUDITORIA',
      'Não foi possível registrar a auditoria. O item não foi excluído.',
      503
    );
  }

  try {
    await db.atualizar('estoque', item.id, {
      excluido: true,
      excluido_em: dataExclusao,
      excluido_por_id: idAdministrador,
      excluido_por_nome: nomeAdministrador,
      excluido_por_email: emailAdministrador,
    });
  } catch (erro) {
    try {
      await db.atualizar('historico_exclusoes_estoque', auditoria.id, {
        status: 'FALHA',
        erro: String((erro && erro.message) || 'Falha ao inativar o item.').slice(0, 1000),
      });
    } catch (erroAuditoria) {
      console.error('[Falha adicional ao atualizar a auditoria da exclusão]:', erroAuditoria);
    }
    console.error('[Falha ao inativar item do estoque]:', erro);
    throw criarErroExclusao(
      'FALHA_INATIVACAO',
      'Não foi possível inativar o item. O registro original foi mantido.',
      503
    );
  }

  try {
    await db.atualizar('historico_exclusoes_estoque', auditoria.id, { status: 'CONCLUIDA' });
    return { auditoriaPendente: false };
  } catch (erro) {
    // O registro principal já guarda excluido_em e o administrador; a auditoria
    // independente também existe com status EM_ANDAMENTO e snapshot completo.
    // A resposta informa a pendência em vez de fingir que o fechamento foi gravado.
    console.error('[Item inativado, mas o fechamento da auditoria ficou pendente]:', erro);
    return { auditoriaPendente: true };
  }
});

const listarHistoricoExclusoesEstoque = async () => db.listar('historico_exclusoes_estoque', {
  sort: '-created_at',
  batch: 100,
});

const listarHistoricoEntradasEstoque = async (id) => {
  const item = await db.porId('estoque', String(id));
  if (!item) return null;

  const historico = Array.isArray(item.historico_entradas)
    ? item.historico_entradas
    : [];
  const registros = historico
    .filter((registro) => registro && typeof registro === 'object')
    .map((registro) => ({
      ...registro,
      quantidade: Math.max(0, Number(registro.quantidade) || 0),
    }))
    .sort((a, b) => {
      const dataA = new Date(a.data_entrada || 0).getTime() || 0;
      const dataB = new Date(b.data_entrada || 0).getTime() || 0;
      return dataB - dataA;
    });

  return {
    estoqueId: String(item.id),
    historico: registros,
    totalQuantidade: registros.reduce((total, registro) => total + registro.quantidade, 0),
  };
};

module.exports = {
  listarEstoqueGeral,
  listarHistoricoEntradasEstoque,
  atualizarItemEstoque,
  excluirItemEstoque,
  listarHistoricoExclusoesEstoque,
  calcularReservasPendentes,
  obterMetricasDesempenhoEstoque,
  registrarTempoJsonEstoque,
  registrarTempoRespostaEstoque,
  TIPOS_QUE_RESERVAM,
};


