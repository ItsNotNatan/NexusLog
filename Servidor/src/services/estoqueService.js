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
  metricasDesempenhoEstoque.ultimaListagem = {
    ...metrica,
    tempoBuscaMs: arredondarMs(metrica.tempoBuscaMs),
    tempoReservasMs: arredondarMs(metrica.tempoReservasMs),
    tempoFormatacaoMs: arredondarMs(metrica.tempoFormatacaoMs),
    tempoTotalServicoMs: arredondarMs(metrica.tempoTotalServicoMs),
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
    diagnostico.solicitacoesPendentes = 0;
    diagnostico.solicitacoesConsideradas = 0;
    diagnostico.crossdockingsPendentes = 0;
    diagnostico.crossdockingsComBusca = 0;
    diagnostico.chavesCrossdockNecessarias = 0;
    diagnostico.registrosIndexadosCrossdock = 0;
    diagnostico.crossdockSolicitacoesSemNF = 0;
    diagnostico.crossdockSolicitacoesSemPedido = 0;
    diagnostico.crossdockNFsEncontradasNoEstoque = 0;
    diagnostico.crossdockPedidosEncontradosNoEstoque = 0;
    diagnostico.crossdockParesEncontradosSemFilial = 0;
    diagnostico.crossdockChavesComCorrespondenciaExata = 0;
    diagnostico.crossdockChavesSemCorrespondenciaNoConjunto = 0;
    diagnostico.estoqueRegistrosComNFEPedido = 0;
    diagnostico.itensSolicitacao = 0;
    diagnostico.notasFiscais = 0;
    diagnostico.indiceCrossdockConstruido = false;
    diagnostico.tempoConsultaSolicitacoesMs = 0;
    diagnostico.tempoConsultaVinculosMs = 0;
    diagnostico.tempoIndiceCrossdockMs = 0;
  }

  if (listaEstoque.length === 0) return reservas;

  // Primeiro coletamos apenas as filiais. A Map completa de 22 mil registros
  // e o indice de Crossdocking so sao montados quando ha reservas a calcular.
  const filiaisSet = new Set();
  let todosEstoquesTemFilial = true;
  for (const estoque of listaEstoque) {
    const filial = String(estoque.filial_id || '').trim();
    if (filial) filiaisSet.add(filial);
    else todosEstoquesTemFilial = false;
  }
  const filiaisEstoque = [...filiaisSet];

  const parametrosTipos = { status: 'Pendente' };
  const expressaoTipos = TIPOS_QUE_RESERVAM
    .map((tipo, indice) => {
      parametrosTipos[`tipo${indice}`] = tipo;
      return `tipo = {:tipo${indice}}`;
    })
    .join(' || ');

  // Quando o estoque carregado possui filiais identificadas, nao precisamos
  // trazer solicitacoes pendentes de filiais que nao participam deste calculo.
  // Registros sem filial continuam incluidos para preservar reservas antigas
  // que estejam vinculadas diretamente por estoque_id.
  let expressaoFiliais = '';

  if (todosEstoquesTemFilial && filiaisEstoque.length > 0) {
    const condicoesFiliais = ['filial_origem_id = {:filialVazia}'];
    parametrosTipos.filialVazia = '';

    filiaisEstoque.forEach((filial, indice) => {
      parametrosTipos[`filial${indice}`] = filial;
      condicoesFiliais.push(`filial_origem_id = {:filial${indice}}`);
    });

    expressaoFiliais = ` && (${condicoesFiliais.join(' || ')})`;
  }

  const inicioConsultaSolicitacoes = performance.now();
  const pendentes = await db.listar('solicitacoes', {
    filter: db.f(`status = {:status} && (${expressaoTipos})${expressaoFiliais}`, parametrosTipos),
    fields: 'id,tipo,filial_origem_id,documento_compras,observacoes,created_at',
    sort: 'created_at',
  });
  if (diagnostico) {
    diagnostico.solicitacoesPendentes = pendentes.length;
    diagnostico.tempoConsultaSolicitacoesMs = arredondarMs(performance.now() - inicioConsultaSolicitacoes);
  }

  const pendentesFiltradas = pendentes.filter((solicitacao) => {
    if (String(solicitacao.id) === excluirSolicitacaoId) return false;
    if (!dataReferencia) return true;

    const dataSolicitacao = converterData(solicitacao.created_at);
    if (dataSolicitacao < dataReferencia) return true;
    if (dataSolicitacao > dataReferencia) return false;

    // Desempate determinístico caso duas PS tenham sido criadas no mesmo instante.
    return String(solicitacao.id) < excluirSolicitacaoId;
  });

  if (diagnostico) diagnostico.solicitacoesConsideradas = pendentesFiltradas.length;
  if (pendentesFiltradas.length === 0) return reservas;

  // A partir daqui ha solicitacoes que podem reservar itens. Montamos o indice
  // por ID apenas agora, evitando uma Map grande em cargas sem reservas.
  const estoquePorId = new Map();
  for (const estoque of listaEstoque) estoquePorId.set(String(estoque.id), estoque);

  const idsSolicitacoes = pendentesFiltradas.map((item) => item.id);
  const idsCrossdockings = pendentesFiltradas
    .filter((item) => item.tipo === 'Crossdocking')
    .map((item) => item.id);
  if (diagnostico) diagnostico.crossdockingsPendentes = idsCrossdockings.length;

  const inicioConsultaVinculos = performance.now();
  const itensPendentes = await db.listarPorIds('solicitacoes_itens', 'solicitacao_id', idsSolicitacoes, {
    fields: 'id,solicitacao_id,estoque_id,quantidade_solicitada,desenho_sap_manual,nf_entrada,documento_compras',
  });

  const itensPorSolicitacao = new Map();
  for (const item of itensPendentes) {
    const lista = itensPorSolicitacao.get(String(item.solicitacao_id)) || [];
    lista.push(item);
    itensPorSolicitacao.set(String(item.solicitacao_id), lista);
  }

  // Crossdocking com todos os itens ja vinculados reserva por estoque_id; nao
  // precisa consultar notas fiscais nem montar o indice alternativo NF/Pedido/SAP.
  const idsCrossdockingsComBusca = idsCrossdockings.filter((solicitacaoId) => {
    const itens = itensPorSolicitacao.get(String(solicitacaoId)) || [];
    return itens.length === 0 || itens.some((item) =>
      !item.estoque_id || !estoquePorId.has(String(item.estoque_id))
    );
  });

  const notasFiscais = idsCrossdockingsComBusca.length > 0
    ? await db.listarPorIds('notas_fiscais', 'solicitacao_id', idsCrossdockingsComBusca, {
        fields: 'solicitacao_id,numero_nf',
      })
    : [];

  if (diagnostico) {
    diagnostico.itensSolicitacao = itensPendentes.length;
    diagnostico.crossdockingsComBusca = idsCrossdockingsComBusca.length;
    diagnostico.notasFiscais = notasFiscais.length;
    diagnostico.tempoConsultaVinculosMs = arredondarMs(performance.now() - inicioConsultaVinculos);
  }

  const nfPorSolicitacao = new Map();
  for (const nf of notasFiscais) {
    if (!nfPorSolicitacao.has(String(nf.solicitacao_id))) {
      nfPorSolicitacao.set(String(nf.solicitacao_id), nf.numero_nf);
    }
  }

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
    if (!solicitacao) continue;

    const nfEsperada = normalizarIdentificador(
      nfPorSolicitacao.get(id) || (itens[0] && itens[0].nf_entrada)
    );
    const pedidoEsperado = normalizarIdentificador(
      solicitacao.documento_compras ||
      (itens.find((item) => item.documento_compras) || {}).documento_compras
    );
    const chaveEstoque = nfEsperada && pedidoEsperado
      ? JSON.stringify([String(solicitacao.filial_origem_id || ''), nfEsperada, pedidoEsperado])
      : '';

    dadosCrossdockPorId.set(id, { nfEsperada, pedidoEsperado, chaveEstoque });
    if (nfEsperada) nfsCrossdockSolicitadas.add(nfEsperada);
    if (pedidoEsperado) pedidosCrossdockSolicitados.add(pedidoEsperado);
    if (!nfEsperada && diagnostico) diagnostico.crossdockSolicitacoesSemNF += 1;
    if (!pedidoEsperado && diagnostico) diagnostico.crossdockSolicitacoesSemPedido += 1;

    if (chaveEstoque) {
      chavesCrossdockNecessarias.add(chaveEstoque);
      const chavePar = JSON.stringify([nfEsperada, pedidoEsperado]);
      const filiaisEsperadas = filiaisEsperadasPorParNFEPedido.get(chavePar) || new Set();
      filiaisEsperadas.add(String(solicitacao.filial_origem_id || ''));
      filiaisEsperadasPorParNFEPedido.set(chavePar, filiaisEsperadas);
    }
  }

  // O indice NF + Pedido + SAP custa uma varredura do estoque, mas agora so
  // armazena grupos realmente solicitados por Crossdockings sem vinculo.
  const estoquePorNFEPedido = new Map();
  if (chavesCrossdockNecessarias.size > 0) {
    const inicioIndiceCrossdock = performance.now();
    const nfsEncontradas = new Set();
    const pedidosEncontrados = new Set();
    const paresEncontrados = new Set();
    const chavesExatasEncontradas = new Set();
    const paresEncontradosEmOutraFilial = new Set();
    let registrosComNFEPedido = 0;

    for (const estoque of listaEstoque) {
      const nf = normalizarIdentificador(estoque.nf_entrada);
      const pedido = normalizarIdentificador(estoque.documento_compras);
      if (nf && nfsCrossdockSolicitadas.has(nf)) nfsEncontradas.add(nf);
      if (pedido && pedidosCrossdockSolicitados.has(pedido)) pedidosEncontrados.add(pedido);
      if (!nf || !pedido) continue;

      registrosComNFEPedido += 1;
      const chavePar = JSON.stringify([nf, pedido]);
      const filiaisEsperadas = filiaisEsperadasPorParNFEPedido.get(chavePar);
      if (filiaisEsperadas) {
        paresEncontrados.add(chavePar);
        const filialEstoque = String(estoque.filial_id || '');
        if (filiaisEsperadas.has(filialEstoque)) {
          chavesExatasEncontradas.add(JSON.stringify([filialEstoque, nf, pedido]));
        } else {
          paresEncontradosEmOutraFilial.add(chavePar);
        }
      }

      const chave = JSON.stringify([String(estoque.filial_id || ''), nf, pedido]);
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
    if (diagnostico) {
      diagnostico.indiceCrossdockConstruido = true;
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
  } else if (diagnostico) {
    diagnostico.indiceCrossdockConstruido = false;
    diagnostico.chavesCrossdockNecessarias = 0;
    diagnostico.registrosIndexadosCrossdock = 0;
    diagnostico.crossdockNFsEncontradasNoEstoque = 0;
    diagnostico.crossdockPedidosEncontradosNoEstoque = 0;
    diagnostico.crossdockParesEncontradosSemFilial = 0;
    diagnostico.crossdockChavesComCorrespondenciaExata = 0;
    diagnostico.crossdockChavesSemCorrespondenciaNoConjunto = 0;
    diagnostico.estoqueRegistrosComNFEPedido = 0;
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

  for (const solicitacao of pendentesFiltradas) {
    const itens = itensPorSolicitacao.get(String(solicitacao.id)) || [];

    // Solicitações tradicionais já apontam diretamente para a linha de estoque.
    if (solicitacao.tipo !== 'Crossdocking') {
      for (const item of itens) {
        if (item.estoque_id) adicionarReserva(item.estoque_id, item.quantidade_solicitada);
      }
      continue;
    }

    // Um Crossdocking vinculado pela entrada reserva o ID diretamente.
    const itensSemVinculo = [];
    for (const item of itens) {
      if (item.estoque_id && estoquePorId.has(String(item.estoque_id))) {
        adicionarReserva(item.estoque_id, item.quantidade_solicitada);
      } else {
        itensSemVinculo.push(item);
      }
    }

    // Se todos os itens ja foram vinculados, as reservas acima resolvem o caso.
    // Evita qualquer trabalho adicional de NF/Pedido para essa solicitacao.
    if (itens.length > 0 && itensSemVinculo.length === 0) continue;

    const dadosCrossdock = dadosCrossdockPorId.get(String(solicitacao.id)) || {};
    const nfEsperada = dadosCrossdock.nfEsperada || '';
    const pedidoEsperado = dadosCrossdock.pedidoEsperado || '';
    const chaveEstoque = dadosCrossdock.chaveEstoque || '';
    if (!nfEsperada || !pedidoEsperado || !chaveEstoque) continue;

    const grupoEstoque = estoquePorNFEPedido.get(chaveEstoque);
    const estoqueDaNFEPedido = grupoEstoque ? grupoEstoque.itens : [];

    const observacoes = String(solicitacao.observacoes || '');
    const ehParcial = /sa[íi]da\s+parcial/i.test(observacoes) ||
      (itens.length > 0 && !/sa[íi]da\s+total/i.test(observacoes));

    // Saída total sem itens vinculados: reserva o saldo que ainda não pertence
    // a outra solicitação. Quando a entrada vincular os itens, o ID passa a ser usado.
    if (!ehParcial && itens.length === 0) {
      for (const estoque of estoqueDaNFEPedido) {
        distribuirReserva([estoque], obterSaldoLivreAtual(estoque));
      }
      continue;
    }

    // Saída parcial (ou itens ainda não associados): reserva pelo conjunto
    // NF + Pedido + SAP, sem depender de estoque_id existir previamente.
    for (const item of itensSemVinculo) {
      const sapEsperado = normalizarIdentificador(item.desenho_sap_manual);
      if (!sapEsperado) continue;

      const candidatos = grupoEstoque
        ? (grupoEstoque.porSAP.get(sapEsperado) || [])
        : [];

      distribuirReserva(candidatos, item.quantidade_solicitada);
    }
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
      crossdockNFsEncontradasNoEstoque: 0,
      crossdockPedidosEncontradosNoEstoque: 0,
      crossdockParesEncontradosSemFilial: 0,
      crossdockChavesComCorrespondenciaExata: 0,
      crossdockChavesSemCorrespondenciaNoConjunto: 0,
      estoqueRegistrosComNFEPedido: 0,
      tempoConsultaSolicitacoesMs: 0,
      tempoConsultaVinculosMs: 0,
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
        mapaReservas = await calcularReservasPendentes(itens, { __diagnostico: diagnosticoReservas });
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

  const itemAntigo = await db.porId('estoque', id);
  if (!itemAntigo) throw new Error('Item de estoque nao encontrado.');

  const historico = [];
  for (const campo in dadosAtualizados) {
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

module.exports = {
  listarEstoqueGeral,
  atualizarItemEstoque,
  calcularReservasPendentes,
  obterMetricasDesempenhoEstoque,
  registrarTempoJsonEstoque,
  registrarTempoRespostaEstoque,
  TIPOS_QUE_RESERVAM,
};
