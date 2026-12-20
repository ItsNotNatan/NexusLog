// =================================================================
// ARQUIVO: src/services/estoqueService.js
// DESCRICAO: Estoque fisico no PocketBase e calculo central de reservas.
// =================================================================
const db = require('../db');

// Tipos que comprometem saldo enquanto a solicitacao ainda esta pendente.
const TIPOS_QUE_RESERVAM = [
  'Material',
  'Transferencia WBS',
  'Transfer. WBS',
  'Crossdocking',
];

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
  const estoquePorId = new Map((estoques || []).map((item) => [String(item.id), item]));
  const reservas = new Map();
  const excluirSolicitacaoId = opcoes.excluirSolicitacaoId ? String(opcoes.excluirSolicitacaoId) : '';
  const considerarSomenteAnterioresA = opcoes.considerarSomenteAnterioresA || null;
  const converterData = (valor) => {
    if (!valor) return 0;
    const timestamp = new Date(String(valor).replace(' ', 'T')).getTime();
    return Number.isFinite(timestamp) ? timestamp : 0;
  };
  const dataReferencia = converterData(considerarSomenteAnterioresA);

  if (estoquePorId.size === 0) return reservas;

  // Pre-indexa o estoque para as reservas de Crossdocking.
  // Antes, cada Crossdocking percorria novamente todos os registros de estoque
  // para localizar NF + Pedido e, depois, fazia outra filtragem por SAP.
  // Com 17 mil itens e varias solicitacoes pendentes isso gerava muitas
  // comparacoes repetidas. Os arrays preservam a ordem original do estoque.
  const estoquePorNFEPedido = new Map();
  for (const estoque of estoquePorId.values()) {
    const filial = String(estoque.filial_id || '');
    const nf = normalizarIdentificador(estoque.nf_entrada);
    const pedido = normalizarIdentificador(estoque.documento_compras);
    if (!nf || !pedido) continue;

    const chave = JSON.stringify([filial, nf, pedido]);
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
  const filiaisEstoque = [...new Set(
    [...estoquePorId.values()]
      .map((item) => String(item.filial_id || '').trim())
      .filter(Boolean)
  )];
  const todosEstoquesTemFilial = [...estoquePorId.values()].every(
    (item) => String(item.filial_id || '').trim() !== ''
  );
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

  const pendentes = await db.listar('solicitacoes', {
    filter: db.f(`status = {:status} && (${expressaoTipos})${expressaoFiliais}`, parametrosTipos),
    fields: 'id,tipo,filial_origem_id,documento_compras,observacoes,created_at',
    sort: 'created_at',
  });

  const pendentesFiltradas = pendentes.filter((solicitacao) => {
    if (String(solicitacao.id) === excluirSolicitacaoId) return false;
    if (!dataReferencia) return true;

    const dataSolicitacao = converterData(solicitacao.created_at);
    if (dataSolicitacao < dataReferencia) return true;
    if (dataSolicitacao > dataReferencia) return false;

    // Desempate determinístico caso duas PS tenham sido criadas no mesmo instante.
    return String(solicitacao.id) < excluirSolicitacaoId;
  });

  if (pendentesFiltradas.length === 0) return reservas;

  const idsSolicitacoes = pendentesFiltradas.map((item) => item.id);
  const idsCrossdockings = pendentesFiltradas
    .filter((item) => item.tipo === 'Crossdocking')
    .map((item) => item.id);

  const [itensPendentes, notasFiscais] = await Promise.all([
    db.listarPorIds('solicitacoes_itens', 'solicitacao_id', idsSolicitacoes, {
      fields: 'id,solicitacao_id,estoque_id,quantidade_solicitada,desenho_sap_manual,nf_entrada,documento_compras',
    }),
    idsCrossdockings.length > 0
      ? db.listarPorIds('notas_fiscais', 'solicitacao_id', idsCrossdockings, {
          fields: 'solicitacao_id,numero_nf',
        })
      : Promise.resolve([]),
  ]);

  const itensPorSolicitacao = new Map();
  for (const item of itensPendentes) {
    const lista = itensPorSolicitacao.get(String(item.solicitacao_id)) || [];
    lista.push(item);
    itensPorSolicitacao.set(String(item.solicitacao_id), lista);
  }

  const nfPorSolicitacao = new Map();
  for (const nf of notasFiscais) {
    if (!nfPorSolicitacao.has(String(nf.solicitacao_id))) {
      nfPorSolicitacao.set(String(nf.solicitacao_id), nf.numero_nf);
    }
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

    const nfEsperada = normalizarIdentificador(
      nfPorSolicitacao.get(String(solicitacao.id)) || (itens[0] && itens[0].nf_entrada)
    );
    const pedidoEsperado = normalizarIdentificador(
      solicitacao.documento_compras ||
      (itens.find((item) => item.documento_compras) || {}).documento_compras
    );

    if (!nfEsperada || !pedidoEsperado) continue;

    const chaveEstoque = JSON.stringify([
      String(solicitacao.filial_origem_id || ''),
      nfEsperada,
      pedidoEsperado,
    ]);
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
async function listarEstoquePaginado(colecao, opcoes = {}, porPagina = 1000, concorrencia = 3) {
  const limite = Math.max(1, Math.min(1000, Number(porPagina) || 1000));
  const paralelismo = Math.max(1, Math.min(3, Number(concorrencia) || 3));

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
  if (existente) return existente;

  const requisicao = (async () => {
    const condicoes = [];
    const parametros = {};

    if (!incluirZerados) condicoes.push('quantidade_disponivel > 0');

    if (filial && filial !== 'TODOS') {
      condicoes.push('filial_id = {:filial}');
      parametros.filial = String(filial);
    }

    const itens = await listarEstoquePaginado('estoque', {
      filter: condicoes.length ? db.f(condicoes.join(' && '), parametros) : '',
      sort: 'part_number',
    }, 1000, 3);

    let mapaReservas = new Map();
    try {
      mapaReservas = await calcularReservasPendentes(itens);
    } catch (erro) {
      // Em caso de falha de consulta, nao mascaramos o erro no log.
      // O frontend ainda recebe os itens, como no comportamento anterior.
      console.error('[Erro ao calcular reservas do estoque]:', erro.message);
    }

    return itens.map((item) => ({
      ...paraFront(item),
      quantidade_reservada: mapaReservas.get(String(item.id)) || 0,
    }));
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
  TIPOS_QUE_RESERVAM,
};
