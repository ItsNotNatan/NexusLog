/*
 * Worker do Acompanhamento de Solicitações.
 * Mantém os mesmos critérios de filtro e ordenação do componente React,
 * mas executa a indexação e o processamento fora da thread da interface.
 */
let registros = [];
let indicesPorRegistro = [];
let aprovacaoPorRegistro = [];
let quantidadeProntaParaAprovacao = 0;
let notasNoEstoque = new Set();
let versaoAtual = 0;

const adicionarValor = (set, valor) => {
  if (valor !== undefined && valor !== null) set.add(String(valor));
};

const criarIndiceRegistro = (registro) => {
  const wbs = new Set();
  const sap = new Set();
  const nf = new Set();

  adicionarValor(wbs, registro.wbs);
  adicionarValor(nf, registro.nfCrossdocking);

  for (const material of registro.itensRaw || []) {
    adicionarValor(wbs, material.wbs);
    adicionarValor(sap, material.sap);
    adicionarValor(nf, material.nf);
  }

  return { wbs, sap, nf };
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

const correspondeAoIndice = (indiceValores, valoresSelecionados) => {
  if (!valoresSelecionados || valoresSelecionados.size === 0) return true;
  if (!indiceValores) return false;

  for (const valor of valoresSelecionados) {
    if (indiceValores.has(valor)) return true;
  }
  return false;
};

const correspondeAoFiltroExato = (valorItem, valorFiltro) => {
  if (!valorFiltro) return true;
  return String(valorFiltro).split(',').includes(String(valorItem));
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

  indicesPorRegistro = registros.map(criarIndiceRegistro);
  aprovacaoPorRegistro = registros.map(estaProntaParaAprovacao);
  quantidadeProntaParaAprovacao = aprovacaoPorRegistro.reduce(
    (total, pronta) => total + (pronta ? 1 : 0),
    0
  );
  versaoAtual = mensagem.version;

  self.postMessage({
    type: 'ready',
    version: versaoAtual,
    approvalCount: quantidadeProntaParaAprovacao,
  });
};

const processarFiltros = (mensagem) => {
  const filtros = mensagem.filtros || {};
  const filtrosAvancados = filtros.filtrosAvancados || {};
  const ordenacao = mensagem.ordenacao || {};
  const coluna = ordenacao.coluna;
  const direcao = ordenacao.direcao === 'asc' ? 'asc' : 'desc';
  const termo = String(filtros.termoPesquisa || '').toLowerCase();
  const tipoMapeado = filtros.filtroAtivo === 'Transfer. WBS'
    ? 'Transferencia WBS'
    : filtros.filtroAtivo === 'Reintegração'
      ? 'Reintegracao'
      : filtros.filtroAtivo;

  const wbsSelecionadas = criarConjuntoFiltro(filtrosAvancados.wbs);
  const sapSelecionados = criarConjuntoFiltro(filtrosAvancados.sap);
  const nfSelecionadas = criarConjuntoFiltro(filtrosAvancados.nf);
  const indicesResultado = [];

  for (let indice = 0; indice < registros.length; indice++) {
    const item = registros[indice];

    if (filtros.filial && item.filial !== filtros.filial) continue;
    if (filtros.somentePrecisamAprovar && aprovacaoPorRegistro[indice] !== true) continue;

    if (filtros.filtroStatus !== 'Todos') {
      if (filtros.filtroStatus === 'Pendente' && item.status !== 'Pendente') continue;
      if (filtros.filtroStatus === 'Em Andamento'
        && item.status !== 'Em Separação' && item.status !== 'Em Andamento') continue;
      if (filtros.filtroStatus === 'Concluído'
        && item.status !== 'Concluído' && item.statusExibicao !== 'Reintegrado') continue;
      if (filtros.filtroStatus === 'Recusado' && item.status !== 'Recusado') continue;
      if (filtros.filtroStatus === 'Cancelado'
        && item.status !== 'Cancelado' && item.statusExibicao !== 'Cancelado') continue;
    }

    if (filtros.filtroAtivo !== 'Todos'
      && item.tipo !== tipoMapeado && item.tipo !== filtros.filtroAtivo) continue;

    const indiceBusca = indicesPorRegistro[indice];
    if (!correspondeAoIndice(indiceBusca?.wbs, wbsSelecionadas)) continue;
    if (!correspondeAoIndice(indiceBusca?.sap, sapSelecionados)) continue;
    if (!correspondeAoIndice(indiceBusca?.nf, nfSelecionadas)) continue;

    if (!correspondeAoFiltroExato(item.tipo, filtrosAvancados.tipo)) continue;
    if (!correspondeAoFiltroExato(item.id, filtrosAvancados.id)) continue;
    if (!correspondeAoFiltroExato(item.solicitante, filtrosAvancados.solicitante)) continue;
    if (!correspondeAoFiltroExato(item.pl, filtrosAvancados.pl)) continue;
    if (!correspondeAoFiltroExato(item.filial, filtrosAvancados.filial)) continue;
    if (!correspondeAoFiltroExato(item.destino, filtrosAvancados.destino)) continue;
    if (!correspondeAoFiltroExato(item.statusExibicao, filtrosAvancados.statusExibicao)) continue;

    if (termo && !String(item.textoBuscavel || '').includes(termo)) continue;

    indicesResultado.push(indice);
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
