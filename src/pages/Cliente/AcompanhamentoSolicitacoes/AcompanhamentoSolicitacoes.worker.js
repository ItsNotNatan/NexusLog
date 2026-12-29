/*
 * Worker do Acompanhamento de Solicitações.
 *
 * Otimizações desta versão:
 * - Pré-compila os filtros exatos em Set uma vez por requisição.
 * - Constrói índices invertidos (Map<valor, Set<índice>>) ao receber os dados.
 * - Usa os índices para reduzir os registros candidatos antes da filtragem textual.
 * - Reutiliza os índices entre alterações de filtros e ordenação; eles só são
 *   reconstruídos quando chega uma nova mensagem "set-data".
 *
 * A regra funcional dos filtros, a ordenação e o formato das mensagens foram
 *   preservados para manter compatibilidade com AcompanhamentoSolicitacoes.jsx.
 */
let registros = [];
let notasNoEstoque = new Set();
let versaoAtual = 0;
let quantidadeProntaParaAprovacao = 0;

// Índices invertidos: valor normalizado -> posições dos registros que o possuem.
const CAMPOS_INDEXADOS = [
  'tipo',
  'id',
  'solicitante',
  'pl',
  'filial',
  'destino',
  'status',
  'statusExibicao',
];

let indicesPorCampo = Object.create(null);
let indicesMateriais = {
  wbs: new Map(),
  sap: new Map(),
  nf: new Map(),
};
let indicesProntasParaAprovacao = new Set();

const adicionarValor = (set, valor) => {
  if (valor !== undefined && valor !== null) set.add(String(valor));
};

const adicionarAoIndice = (indice, valor, posicao) => {
  const chave = String(valor);
  let posicoes = indice.get(chave);
  if (!posicoes) {
    posicoes = new Set();
    indice.set(chave, posicoes);
  }
  posicoes.add(posicao);
};

const adicionarValoresDoRegistroAoIndice = (indice, valores, posicao) => {
  // Um registro pode repetir a mesma WBS/SAP/NF em vários materiais.
  // Deduplicamos por registro para não fazer trabalho repetido na indexação.
  for (const valor of valores) adicionarAoIndice(indice, valor, posicao);
};

const estaProntaParaAprovacao = (solicitacao) => {
  if (solicitacao.status !== 'Pendente') return false;
  if (solicitacao.statusExibicao === 'Reintegrado') return false;
  if (solicitacao.statusExibicao === 'Cancelado' && solicitacao.tipo !== 'Cancelado') return false;

  if (solicitacao.tipo !== 'Crossdocking' || !solicitacao.nfCrossdocking) return true;

  return notasNoEstoque.has(String(solicitacao.nfCrossdocking).trim());
};

const criarConjuntoFiltro = (valor) => {
  if (!valor) return null;
  return new Set(String(valor).split(','));
};

const correspondeAoFiltroExato = (valorItem, valoresSelecionados) => {
  if (!valoresSelecionados || valoresSelecionados.size === 0) return true;
  return valoresSelecionados.has(String(valorItem));
};

const obterUniaoDePosicoes = (indice, valoresSelecionados) => {
  if (!valoresSelecionados || valoresSelecionados.size === 0) return null;

  const resultado = new Set();
  for (const valor of valoresSelecionados) {
    const posicoes = indice.get(String(valor));
    if (!posicoes) continue;
    for (const posicao of posicoes) resultado.add(posicao);
  }
  return resultado;
};

const adicionarRestricao = (restricoes, indice, valoresSelecionados) => {
  const posicoes = obterUniaoDePosicoes(indice, valoresSelecionados);
  if (posicoes !== null) restricoes.push(posicoes);
};

const intersectarRestricoes = (restricoes) => {
  if (restricoes.length === 0) return null;

  // Começa pela condição mais seletiva, reduzindo o número de interseções.
  restricoes.sort((a, b) => a.size - b.size);
  const candidatos = new Set(restricoes[0]);

  for (let indiceRestricao = 1; indiceRestricao < restricoes.length; indiceRestricao++) {
    const restricao = restricoes[indiceRestricao];
    for (const posicao of candidatos) {
      if (!restricao.has(posicao)) candidatos.delete(posicao);
    }
    if (candidatos.size === 0) break;
  }

  // Mantém a ordem original dos registros antes da ordenação solicitada pelo usuário.
  return Array.from(candidatos).sort((a, b) => a - b);
};

const obterValorOrdenacao = (registro, coluna) => {
  const valorBruto = registro[coluna] || '';
  const colunaData = coluna === 'dataCriacaoISO'
    || coluna === 'dataEntrega'
    || coluna === 'dataNecessidadeOriginal';

  if (colunaData) {
    const timestamp = valorBruto ? new Date(valorBruto).getTime() : 0;
    return Number.isFinite(timestamp) ? timestamp : 0;
  }

  if (typeof valorBruto === 'string') return valorBruto.toLowerCase();
  return valorBruto;
};

const prepararConjunto = (mensagem) => {
  registros = Array.isArray(mensagem.registros) ? mensagem.registros : [];
  notasNoEstoque = new Set(
    (Array.isArray(mensagem.notasFiscaisNoEstoque) ? mensagem.notasFiscaisNoEstoque : [])
      .map((nf) => String(nf).trim())
  );

  indicesPorCampo = Object.create(null);
  for (const campo of CAMPOS_INDEXADOS) indicesPorCampo[campo] = new Map();
  indicesMateriais = { wbs: new Map(), sap: new Map(), nf: new Map() };
  indicesProntasParaAprovacao = new Set();

  quantidadeProntaParaAprovacao = 0;

  for (let posicao = 0; posicao < registros.length; posicao++) {
    const registro = registros[posicao];

    for (const campo of CAMPOS_INDEXADOS) {
      adicionarAoIndice(indicesPorCampo[campo], registro[campo], posicao);
    }

    const wbsDoRegistro = new Set();
    const sapDoRegistro = new Set();
    const nfDoRegistro = new Set();

    adicionarValor(wbsDoRegistro, registro.wbs);
    adicionarValor(nfDoRegistro, registro.nfCrossdocking);

    for (const material of registro.itensRaw || []) {
      adicionarValor(wbsDoRegistro, material.wbs);
      adicionarValor(sapDoRegistro, material.sap);
      adicionarValor(nfDoRegistro, material.nf);
    }

    adicionarValoresDoRegistroAoIndice(indicesMateriais.wbs, wbsDoRegistro, posicao);
    adicionarValoresDoRegistroAoIndice(indicesMateriais.sap, sapDoRegistro, posicao);
    adicionarValoresDoRegistroAoIndice(indicesMateriais.nf, nfDoRegistro, posicao);

    if (estaProntaParaAprovacao(registro)) {
      indicesProntasParaAprovacao.add(posicao);
      quantidadeProntaParaAprovacao++;
    }
  }

  versaoAtual = mensagem.version;

  self.postMessage({
    type: 'ready',
    version: versaoAtual,
    approvalCount: quantidadeProntaParaAprovacao,
  });
};

const montarCandidatos = (filtros, filtrosPrecompilados) => {
  const restricoes = [];
  const { tipo, id, solicitante, pl, filial, destino, statusExibicao, wbs, sap, nf } = filtrosPrecompilados;

  // Filtro de filial selecionada no topo da tela.
  if (filtros.filial) {
    adicionarRestricao(restricoes, indicesPorCampo.filial, new Set([String(filtros.filial)]));
  }

  if (filtros.somentePrecisamAprovar) {
    restricoes.push(indicesProntasParaAprovacao);
  }

  // Status é uma regra composta: alguns estados também aceitam statusExibicao.
  if (filtros.filtroStatus === 'Pendente') {
    adicionarRestricao(restricoes, indicesPorCampo.status, new Set(['Pendente']));
  } else if (filtros.filtroStatus === 'Em Andamento') {
    adicionarRestricao(restricoes, indicesPorCampo.status, new Set(['Em Separação', 'Em Andamento']));
  } else if (filtros.filtroStatus === 'Concluído') {
    const porStatus = obterUniaoDePosicoes(indicesPorCampo.status, new Set(['Concluído']));
    const porExibicao = obterUniaoDePosicoes(indicesPorCampo.statusExibicao, new Set(['Reintegrado']));
    if (porStatus !== null && porExibicao !== null) {
      restricoes.push(new Set([...porStatus, ...porExibicao]));
    } else if (porStatus !== null) restricoes.push(porStatus);
    else if (porExibicao !== null) restricoes.push(porExibicao);
  } else if (filtros.filtroStatus === 'Recusado') {
    adicionarRestricao(restricoes, indicesPorCampo.status, new Set(['Recusado']));
  } else if (filtros.filtroStatus === 'Cancelado') {
    const porStatus = obterUniaoDePosicoes(indicesPorCampo.status, new Set(['Cancelado']));
    const porExibicao = obterUniaoDePosicoes(indicesPorCampo.statusExibicao, new Set(['Cancelado']));
    if (porStatus !== null && porExibicao !== null) {
      restricoes.push(new Set([...porStatus, ...porExibicao]));
    } else if (porStatus !== null) restricoes.push(porStatus);
    else if (porExibicao !== null) restricoes.push(porExibicao);
  }

  const tipoMapeado = filtros.filtroAtivo === 'Transfer. WBS'
    ? 'Transferencia WBS'
    : filtros.filtroAtivo === 'Reintegração'
      ? 'Reintegracao'
      : filtros.filtroAtivo;

  if (filtros.filtroAtivo !== 'Todos') {
    adicionarRestricao(
      restricoes,
      indicesPorCampo.tipo,
      new Set([String(tipoMapeado), String(filtros.filtroAtivo)])
    );
  }

  adicionarRestricao(restricoes, indicesMateriais.wbs, wbs);
  adicionarRestricao(restricoes, indicesMateriais.sap, sap);
  adicionarRestricao(restricoes, indicesMateriais.nf, nf);

  adicionarRestricao(restricoes, indicesPorCampo.tipo, tipo);
  adicionarRestricao(restricoes, indicesPorCampo.id, id);
  adicionarRestricao(restricoes, indicesPorCampo.solicitante, solicitante);
  adicionarRestricao(restricoes, indicesPorCampo.pl, pl);
  adicionarRestricao(restricoes, indicesPorCampo.filial, filial);
  adicionarRestricao(restricoes, indicesPorCampo.destino, destino);
  adicionarRestricao(restricoes, indicesPorCampo.statusExibicao, statusExibicao);

  return intersectarRestricoes(restricoes);
};

const processarFiltros = (mensagem) => {
  const filtros = mensagem.filtros || {};
  const filtrosAvancados = filtros.filtrosAvancados || {};
  const ordenacao = mensagem.ordenacao || {};
  const coluna = ordenacao.coluna;
  const direcao = ordenacao.direcao === 'asc' ? 'asc' : 'desc';
  const termo = String(filtros.termoPesquisa || '').toLowerCase();

  // Cada filtro delimitado por vírgula é convertido em Set uma única vez por requisição.
  const filtrosPrecompilados = {
    tipo: criarConjuntoFiltro(filtrosAvancados.tipo),
    id: criarConjuntoFiltro(filtrosAvancados.id),
    solicitante: criarConjuntoFiltro(filtrosAvancados.solicitante),
    pl: criarConjuntoFiltro(filtrosAvancados.pl),
    filial: criarConjuntoFiltro(filtrosAvancados.filial),
    destino: criarConjuntoFiltro(filtrosAvancados.destino),
    statusExibicao: criarConjuntoFiltro(filtrosAvancados.statusExibicao),
    wbs: criarConjuntoFiltro(filtrosAvancados.wbs),
    sap: criarConjuntoFiltro(filtrosAvancados.sap),
    nf: criarConjuntoFiltro(filtrosAvancados.nf),
  };

  const indicesParaExaminar = montarCandidatos(filtros, filtrosPrecompilados);
  const indicesResultado = [];

  const examinarRegistro = (indice) => {
    const item = registros[indice];

    // Mantém a comparação estrita que a tela já utilizava para a filial superior.
    if (filtros.filial && item.filial !== filtros.filial) return;
    if (filtros.somentePrecisamAprovar && !indicesProntasParaAprovacao.has(indice)) return;

    if (filtros.filtroStatus !== 'Todos') {
      if (filtros.filtroStatus === 'Pendente' && item.status !== 'Pendente') return;
      if (filtros.filtroStatus === 'Em Andamento'
        && item.status !== 'Em Separação' && item.status !== 'Em Andamento') return;
      if (filtros.filtroStatus === 'Concluído'
        && item.status !== 'Concluído' && item.statusExibicao !== 'Reintegrado') return;
      if (filtros.filtroStatus === 'Recusado' && item.status !== 'Recusado') return;
      if (filtros.filtroStatus === 'Cancelado'
        && item.status !== 'Cancelado' && item.statusExibicao !== 'Cancelado') return;
    }

    if (filtros.filtroAtivo !== 'Todos'
      && item.tipo !== tipoMapeadoParaFiltro(filtros.filtroAtivo)
      && item.tipo !== filtros.filtroAtivo) return;

    if (!correspondeAoFiltroExato(item.tipo, filtrosPrecompilados.tipo)) return;
    if (!correspondeAoFiltroExato(item.id, filtrosPrecompilados.id)) return;
    if (!correspondeAoFiltroExato(item.solicitante, filtrosPrecompilados.solicitante)) return;
    if (!correspondeAoFiltroExato(item.pl, filtrosPrecompilados.pl)) return;
    if (!correspondeAoFiltroExato(item.filial, filtrosPrecompilados.filial)) return;
    if (!correspondeAoFiltroExato(item.destino, filtrosPrecompilados.destino)) return;
    if (!correspondeAoFiltroExato(item.statusExibicao, filtrosPrecompilados.statusExibicao)) return;

    if (termo && !String(item.textoBuscavel || '').includes(termo)) return;

    indicesResultado.push(indice);
  };

  if (indicesParaExaminar === null) {
    for (let indice = 0; indice < registros.length; indice++) examinarRegistro(indice);
  } else {
    for (const indice of indicesParaExaminar) examinarRegistro(indice);
  }

  if (coluna) {
    const preparados = indicesResultado.map((indice) => ({
      indice,
      valor: obterValorOrdenacao(registros[indice], coluna),
    }));

    preparados.sort((a, b) => {
      if (a.valor < b.valor) return direcao === 'asc' ? -1 : 1;
      if (a.valor > b.valor) return direcao === 'asc' ? 1 : -1;
      return a.indice - b.indice;
    });

    indicesResultado.splice(0, indicesResultado.length, ...preparados.map((item) => item.indice));
  }

  self.postMessage({
    type: 'result',
    version: versaoAtual,
    requestId: mensagem.requestId,
    indices: indicesResultado,
    approvalCount: quantidadeProntaParaAprovacao,
  });
};

// Mantém a conversão de tipos especiais da tela em um único local.
const tipoMapeadoParaFiltro = (tipo) => tipo === 'Transfer. WBS'
  ? 'Transferencia WBS'
  : tipo === 'Reintegração'
    ? 'Reintegracao'
    : tipo;

self.onmessage = (evento) => {
  const mensagem = evento.data || {};

  try {
    if (mensagem.type === 'set-data') {
      prepararConjunto(mensagem);
      return;
    }

    if (mensagem.type === 'filter') {
      if (mensagem.version !== versaoAtual) return;
      processarFiltros(mensagem);
    }
  } catch (erro) {
    self.postMessage({
      type: 'error',
      version: versaoAtual,
      requestId: mensagem.requestId,
      message: erro?.message || String(erro),
    });
  }
};
