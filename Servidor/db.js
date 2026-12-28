// =================================================================
// ARQUIVO: src/db.js
// DESCRICAO: Atalhos em cima do PocketBase para o resto do backend.
//
// O sistema nasceu no Supabase (PostgREST). Este arquivo concentra as
// diferencas de comportamento entre os dois bancos, para os services
// ficarem legiveis e nao repetirem o mesmo cuidado em cada consulta:
//
//   - Supabase devolvia NULL em coluna vazia; o PocketBase devolve "".
//     Datas vazias viravam "Invalid Date" no front - por isso dt().
//   - Datas do PocketBase vem como "2026-08-31 12:00:00.000Z" (com espaco
//     no lugar do "T"), que nem todo navegador aceita - dt() normaliza.
//   - .single() do Supabase devolvia erro PGRST116 quando nao achava nada;
//     aqui um() simplesmente devolve null.
//   - Valor vindo do usuario NUNCA entra no filtro por concatenacao:
//     usamos pb.filter() com parametros (o equivalente ao prepared statement).
// =================================================================
const { pb, withAuth } = require('./config/pocketbase');
const { performance } = require('perf_hooks');

// Leituras exatamente iguais que chegam enquanto a primeira esta em
// andamento compartilham a mesma consulta.
const leiturasEmAndamento = new Map();

// Cache curto somente para listagens recorrentes de solicitacoes e seus dados
// relacionados. Estoque fica fora para preservar a leitura sempre atual do saldo.
// O TTL pode ser ajustado por ambiente; 0 desativa o cache.
const TTL_CACHE_LEITURAS_MS = (() => {
  const valor = Number(process.env.DB_READ_CACHE_TTL_MS ?? 2000);
  return Number.isFinite(valor) && valor >= 0 ? valor : 2000;
})();
const COLECOES_CACHE_LISTAR = new Set([
  'solicitacoes_itens',
  'anexos',
  'packing_lists',
  'notas_fiscais',
]);
const COLECOES_CACHE_PAGINA = new Set(['solicitacoes']);
// Cache curto e separado para a leitura paginada do estoque. O resultado bruto
// pode ser reutilizado por poucos segundos; qualquer escrita na colecao estoque
// incrementa sua geracao e invalida imediatamente todas as entradas.
// Defina DB_STOCK_READ_CACHE_TTL_MS=0 para desativar.
const TTL_CACHE_ESTOQUE_PAGINADO_MS = (() => {
  const valor = Number(process.env.DB_STOCK_READ_CACHE_TTL_MS ?? 2000);
  return Number.isFinite(valor) && valor >= 0 ? valor : 2000;
})();
const cacheLeituras = new Map();
const geracoesCacheColecao = new Map();
// A listagem de estoque pode conter dezenas de milhares de registros.
// Mantemos no maximo duas combinacoes em cache para limitar o uso de RAM.
const LIMITE_ENTRADAS_CACHE_ESTOQUE = 2;
const LIMITE_ENTRADAS_CACHE = 500;

// Limita globalmente leituras relacionadas e paginas de listagens grandes.
// O mesmo semaforo tambem sera usado pela paginacao de estoque, evitando que
// paginas de varias telas fiquem fora do limite quando usuarios concorrem.
// Padrao 12; pode ser ajustado via DB_RELATED_READ_CONCURRENCY.
const LIMITE_CONSULTAS_RELACIONADAS = (() => {
  const valor = Number(process.env.DB_RELATED_READ_CONCURRENCY ?? 12);
  return Number.isFinite(valor) && valor >= 1
    ? Math.min(24, Math.max(1, Math.floor(valor)))
    : 12;
})();
const filaConsultasRelacionadas = [];
let consultasRelacionadasAtivas = 0;

async function executarConsultaAutenticada(tarefa) {
  return withAuth(tarefa);
}

// Serializacao deterministica para identificar chamadas equivalentes.
function serializarChaveConsulta(valor, vistos = new WeakSet()) {
  if (valor === null) return 'null';
  const tipo = typeof valor;
  if (tipo === 'string') return JSON.stringify(valor);
  if (tipo === 'number' || tipo === 'boolean') return String(valor);
  if (tipo === 'undefined') return 'undefined';
  if (tipo === 'function' || tipo === 'symbol' || tipo === 'bigint') return null;
  if (valor instanceof Date) return JSON.stringify(valor.toISOString());
  if (Array.isArray(valor)) {
    const partes = valor.map((item) => serializarChaveConsulta(item, vistos));
    return partes.some((item) => item === null) ? null : `[${partes.join(',')}]`;
  }
  if (tipo === 'object') {
    if (vistos.has(valor)) return null;
    vistos.add(valor);
    const chaves = Object.keys(valor).sort();
    const partes = [];
    for (const chave of chaves) {
      const parte = serializarChaveConsulta(valor[chave], vistos);
      if (parte === null) return null;
      partes.push(`${JSON.stringify(chave)}:${parte}`);
    }
    vistos.delete(valor);
    return `{${partes.join(',')}}`;
  }
  return null;
}

// Copia apenas o invólucro e os registros de primeiro nivel, preservando o
// prototipo do RecordModel do PocketBase. Evita que duas telas alterem o mesmo
// array/objeto ao receberem uma leitura compartilhada.
function copiarRegistroLeitura(registro) {
  if (!registro || typeof registro !== 'object') return registro;
  const copia = Object.assign(Object.create(Object.getPrototypeOf(registro)), registro);
  for (const chave of Object.keys(copia)) {
    const valor = copia[chave];
    if (Array.isArray(valor)) copia[chave] = valor.slice();
    else if (valor && typeof valor === 'object' && Object.getPrototypeOf(valor) === Object.prototype) {
      copia[chave] = { ...valor };
    }
  }
  return copia;
}

function copiarResultadoLeitura(resultado) {
  if (Array.isArray(resultado)) return resultado.map(copiarRegistroLeitura);
  if (resultado && typeof resultado === 'object' && Array.isArray(resultado.items)) {
    const copia = copiarRegistroLeitura(resultado);
    copia.items = resultado.items.map(copiarRegistroLeitura);
    return copia;
  }
  return copiarRegistroLeitura(resultado);
}

function obterGeracaoCache(colecao) {
  return geracoesCacheColecao.get(colecao) || 0;
}

function obterTTLCachePara(chave, colecao) {
  if (chave.startsWith('listar:') && COLECOES_CACHE_LISTAR.has(colecao)) {
    return TTL_CACHE_LEITURAS_MS;
  }
  if (chave.startsWith('pagina:') && COLECOES_CACHE_PAGINA.has(colecao)) {
    return TTL_CACHE_LEITURAS_MS;
  }
  if (chave.startsWith('paginado:') && colecao === 'estoque') {
    return TTL_CACHE_ESTOQUE_PAGINADO_MS;
  }
  return 0;
}

function limparCacheExpirado(agora = performance.now()) {
  for (const [chave, entrada] of cacheLeituras) {
    if (entrada.expiraEm <= agora || entrada.geracao !== obterGeracaoCache(entrada.colecao)) {
      cacheLeituras.delete(chave);
    }
  }
}

// Toda escrita na colecao invalida suas respostas armazenadas e incrementa a
// geracao. Assim, uma consulta antiga que termine depois da escrita nao pode
// repovoar o cache com dados anteriores a alteracao.
function invalidarCacheColecao(colecao) {
  geracoesCacheColecao.set(colecao, obterGeracaoCache(colecao) + 1);
  for (const [chave, entrada] of cacheLeituras) {
    if (entrada.colecao === colecao) cacheLeituras.delete(chave);
  }
}

// Semaforo global para impedir rajadas de consultas relacionadas quando
// varias paginas/telas (ou usuarios) carregam solicitacoes simultaneamente.
// O slot e transferido diretamente ao proximo item da fila, preservando FIFO.
async function executarLeituraRelacionadaLimitada(tarefa) {
  if (consultasRelacionadasAtivas >= LIMITE_CONSULTAS_RELACIONADAS) {
    await new Promise((resolve) => {
      filaConsultasRelacionadas.push(resolve);
    });
  } else {
    consultasRelacionadasAtivas += 1;
  }


  try {
    return await tarefa();
  } finally {
    const proximo = filaConsultasRelacionadas.shift();
    if (proximo) {
      // O slot continua ocupado e passa diretamente para a proxima consulta.
      proximo();
    } else {
      consultasRelacionadasAtivas -= 1;
    }
  }
}

function deveLimitarConcorrenciaLeitura(chave, colecao) {
  return (
    (chave.startsWith('listar:') && COLECOES_CACHE_LISTAR.has(colecao)) ||
    (chave.startsWith('pagina:') && COLECOES_CACHE_PAGINA.has(colecao))
  );
}

async function executarLeituraCompartilhada(chave, colecao, tarefa) {
  const ttlCacheMs = obterTTLCachePara(chave, colecao);
  const usarCache = ttlCacheMs > 0;
  const cacheEstoque = chave.startsWith('paginado:') && colecao === 'estoque';
  const geracaoInicial = usarCache ? obterGeracaoCache(colecao) : null;
  // Leituras iniciadas depois de uma escrita nao podem compartilhar uma
  // Promise que comecou antes dela.
  const chaveEmAndamento = usarCache ? `${chave}:geracao:${geracaoInicial}` : chave;

  if (usarCache) {
    const entrada = cacheLeituras.get(chave);
    if (entrada && entrada.expiraEm > performance.now() && entrada.geracao === geracaoInicial) {
      return copiarResultadoLeitura(entrada.resultado);
    }
    if (entrada) {
      cacheLeituras.delete(chave);
    }
  }

  const existente = leiturasEmAndamento.get(chaveEmAndamento);
  if (existente) {
    return copiarResultadoLeitura(await existente);
  }

  const promessa = Promise.resolve().then(() =>
    deveLimitarConcorrenciaLeitura(chave, colecao)
      ? executarLeituraRelacionadaLimitada(tarefa)
      : tarefa()
  );
  leiturasEmAndamento.set(chaveEmAndamento, promessa);
  try {
    const resultado = await promessa;

    // So guarda se nenhuma escrita ocorreu enquanto a consulta estava ativa.
    if (usarCache && obterGeracaoCache(colecao) === geracaoInicial) {
      limparCacheExpirado();

      // Cada entrada de estoque pode ser grande. Antes de guardar uma nova
      // combinacao, removemos a mais antiga se o limite dedicado for atingido.
      if (cacheEstoque) {
        const chavesEstoque = [...cacheLeituras.keys()]
          .filter((item) => item.startsWith('paginado:estoque:'));
        while (chavesEstoque.length >= LIMITE_ENTRADAS_CACHE_ESTOQUE) {
          const chaveMaisAntiga = chavesEstoque.shift();
          if (chaveMaisAntiga !== undefined) cacheLeituras.delete(chaveMaisAntiga);
        }
      }

      if (cacheLeituras.size >= LIMITE_ENTRADAS_CACHE) {
        const primeiraChave = cacheLeituras.keys().next().value;
        if (primeiraChave !== undefined) cacheLeituras.delete(primeiraChave);
      }
      cacheLeituras.set(chave, {
        colecao,
        geracao: geracaoInicial,
        expiraEm: performance.now() + ttlCacheMs,
        resultado: copiarResultadoLeitura(resultado),
      });
    }

    return copiarResultadoLeitura(resultado);
  } finally {
    if (leiturasEmAndamento.get(chaveEmAndamento) === promessa) leiturasEmAndamento.delete(chaveEmAndamento);
  }
}

// ----------------------------------------------------------------- filtros
// Monta um filtro seguro. Ex: f('email = {:email}', { email: 'a@b.com' })
const f = (expressao, parametros) => pb.filter(expressao, parametros);

// ------------------------------------------------------------------- datas
// Normaliza data do PocketBase para ISO. Campo vazio vira null (e nao ""),
// para o front continuar recebendo o mesmo que recebia do Supabase.
function dt(valor) {
  if (!valor) return null;
  const d = new Date(String(valor).replace(' ', 'T'));
  return isNaN(d.getTime()) ? null : d.toISOString();
}

// Data para gravar no PocketBase (aceita Date, string ISO ou vazio).
function paraData(valor) {
  if (!valor) return '';
  const d = valor instanceof Date ? valor : new Date(valor);
  return isNaN(d.getTime()) ? '' : d.toISOString().replace('T', ' ');
}

// Texto vazio do PocketBase vira null, como era no Postgres.
const txt = (valor) => (valor === '' || valor === undefined ? null : valor);

// Itens inativados continuam guardados para auditoria, mas nao podem voltar
// a aparecer em consultas operacionais nem ser selecionados por solicitacoes.
function aplicarFiltroEstoqueAtivo(colecao, opcoes = {}) {
  if (colecao !== 'estoque') return opcoes;

  const filtroAtual = String(opcoes.filter || '').trim();
  const filtroAtivo = 'excluido != true';
  return {
    ...opcoes,
    filter: filtroAtual ? `(${filtroAtual}) && ${filtroAtivo}` : filtroAtivo,
  };
}

// --------------------------------------------------------------- consultas
// Lista tudo que casa com o filtro (o PocketBase pagina sozinho de 500 em 500).
// Leituras idênticas simultaneas compartilham a chamada, sem cache apos a resposta.
async function listar(colecao, opcoes = {}) {
  const opcoesSeguras = aplicarFiltroEstoqueAtivo(colecao, opcoes);
  const parametros = { batch: 500, ...opcoesSeguras };
  const serializado = serializarChaveConsulta(parametros);
  if (serializado === null) {
    return executarConsultaAutenticada(() =>
      pb.collection(colecao).getFullList(parametros)
    );
  }
  const chave = `listar:${colecao}:${serializado}`;
  return executarLeituraCompartilhada(chave, colecao, () =>
    executarConsultaAutenticada(() => pb.collection(colecao).getFullList(parametros))
  );
}

// Lista colecoes grandes por paginas com concorrencia limitada.
// O getFullList do SDK percorre as paginas sequencialmente; para telas que
// precisam do estoque completo isso aumenta muito a latencia. Aqui buscamos
// a primeira pagina para conhecer o total e depois processamos pequenos lotes
// paralelos, preservando filtros, ordenacao e todos os registros.
async function listarPaginadoConcorrente(colecao, opcoes = {}, porPagina = 1000, concorrencia = 3) {
  const opcoesSeguras = aplicarFiltroEstoqueAtivo(colecao, opcoes);
  const limitePagina = Math.max(1, Math.min(1000, Number(porPagina) || 1000));
  const limiteConcorrencia = Math.max(1, Math.min(4, Number(concorrencia) || 3));
  const parametrosChave = serializarChaveConsulta({ opcoes: opcoesSeguras, limitePagina, limiteConcorrencia });

  const executarConsultaPaginada = () => executarConsultaAutenticada(async () => {
    const collection = pb.collection(colecao);

    // O total de paginas e necessario somente na primeira resposta.
    // A partir da segunda, skipTotal evita repetir a consulta de contagem
    // (COUNT) do PocketBase. As paginas continuam buscando todos os registros
    // com os mesmos filtros e ordenacao; apenas os metadados de total das
    // paginas seguintes deixam de ser calculados e retornam -1.
    // A primeira pagina tambem usa o semaforo global compartilhado com as
    // leituras relacionadas. Assim, varias listagens simultaneas nao somam
    // concorrencias independentes acima do limite configurado.
    const primeiraPagina = await executarLeituraRelacionadaLimitada(() =>
      collection.getList(1, limitePagina, {
        ...opcoesSeguras,
        skipTotal: false,
      })
    );
    const totalPaginas = Math.max(1, Number(primeiraPagina.totalPages) || 1);
    const registros = [...(primeiraPagina.items || [])];
    const opcoesPaginasRestantes = { ...opcoesSeguras, skipTotal: true };

    for (let primeira = 2; primeira <= totalPaginas; primeira += limiteConcorrencia) {
      const paginas = [];
      const ultima = Math.min(totalPaginas, primeira + limiteConcorrencia - 1);

      for (let numero = primeira; numero <= ultima; numero += 1) {
        paginas.push(executarLeituraRelacionadaLimitada(() =>
          collection.getList(numero, limitePagina, opcoesPaginasRestantes)
        ));
      }

      const resultados = await Promise.all(paginas);
      for (const resultado of resultados) {
        registros.push(...(resultado.items || []));
      }
    }

    return registros;
  });

  // Apenas a listagem paginada do estoque recebe cache curto. A chave inclui
  // filtros, ordenacao, tamanho de pagina e concorrencia. O cache compartilha
  // tanto tarefas em andamento quanto resultados por ate o TTL configurado;
  // o wrapper de escrita invalida a colecao imediatamente apos criar/editar/remover.
  if (parametrosChave === null) return executarConsultaPaginada();
  const chave = `paginado:${colecao}:${parametrosChave}`;
  return executarLeituraCompartilhada(chave, colecao, executarConsultaPaginada);
}

// Uma pagina só, com o total - equivalente ao .range() + { count: 'exact' }.
async function pagina(colecao, page, porPagina, opcoes = {}) {
  const opcoesSeguras = aplicarFiltroEstoqueAtivo(colecao, opcoes);
  const serializado = serializarChaveConsulta({ page, porPagina, opcoes: opcoesSeguras });
  if (serializado === null) {
    return executarConsultaAutenticada(() =>
      pb.collection(colecao).getList(page, porPagina, opcoesSeguras)
    );
  }
  const chave = `pagina:${colecao}:${serializado}`;
  return executarLeituraCompartilhada(chave, colecao, () =>
    executarConsultaAutenticada(() => pb.collection(colecao).getList(page, porPagina, opcoesSeguras))
  );
}

// Primeiro registro que casa, ou null. Substitui o .single() do Supabase.
async function um(colecao, filtro, opcoes = {}) {
  const filtroBase = String(filtro || '').trim();
  const filtroSeguro = colecao === 'estoque'
    ? (filtroBase ? `(${filtroBase}) && excluido != true` : 'excluido != true')
    : filtro;
  return executarConsultaAutenticada(async () => {
    try {
      return await pb.collection(colecao).getFirstListItem(filtroSeguro, opcoes);
    } catch (e) {
      if (e && e.status === 404) return null;
      throw e;
    }
  });
}

// Busca por id, ou null se nao existir.
async function porId(colecao, id, opcoes = {}) {
  if (!id) return null;
  return executarConsultaAutenticada(async () => {
    try {
      const registro = await pb.collection(colecao).getOne(String(id), opcoes);
      if (colecao === 'estoque' && registro && registro.excluido === true) return null;
      return registro;
    } catch (e) {
      if (e && e.status === 404) return null;
      throw e;
    }
  });
}

// Equivalente ao "WHERE campo IN (...)" do SQL, que o PocketBase nao tem.
// O PocketBase 0.36.7 limita cada filtro a 3500 caracteres. Como filtros
// grandes retornam HTTP 400, montamos lotes dinamicos com margem de seguranca.
async function listarPorIds(colecao, campo, ids, opcoes = {}) {
  const unicos = [...new Set((ids || []).filter(Boolean).map(String))];
  if (unicos.length === 0) return [];

  const LIMITE_FILTRO = 3200; // usa melhor o limite de 3500, mantendo margem de seguranca
  const LIMITE_EXPRESSOES = 100; // PocketBase permite ate 200 expressoes
  const encontrados = [];

  const montarFiltro = (valores) => {
    const parametros = {};
    const expressao = valores
      .map((valor, indice) => {
        parametros[`v${indice}`] = valor;
        return `${campo} = {:v${indice}}`;
      })
      .join(' || ');

    return f(expressao, parametros);
  };

  // Divide pelo tamanho real do filtro ja interpolado/escapado, nao apenas
  // por uma quantidade fixa de IDs. Assim, nenhum lote ultrapassa o limite.
  const blocos = [];
  let blocoAtual = [];

  for (const valor of unicos) {
    const tentativa = [...blocoAtual, valor];
    const filtroTentativa = montarFiltro(tentativa);

    if (
      blocoAtual.length > 0 &&
      (tentativa.length > LIMITE_EXPRESSOES || filtroTentativa.length > LIMITE_FILTRO)
    ) {
      blocos.push(blocoAtual);
      blocoAtual = [valor];

      const filtroUnico = montarFiltro(blocoAtual);
      if (filtroUnico.length > LIMITE_FILTRO) {
        throw new Error(
          `Filtro de ${colecao}.${campo} excede o limite seguro mesmo com um unico ID (${filtroUnico.length} caracteres).`
        );
      }
    } else {
      blocoAtual = tentativa;
    }
  }

  if (blocoAtual.length > 0) blocos.push(blocoAtual);

  // Executa dois lotes por vez. Antes, todos os lotes eram consultados
  // sequencialmente, aumentando a latencia quando uma pagina tinha muitos IDs.
  // O limite de 2 evita abrir uma quantidade excessiva de requisicoes ao PocketBase.
  // Promise.all preserva a ordem dos lotes no resultado, e todos os registros
  // continuam sendo buscados (nao ha reducao de pagina, limite ou dados).
  const CONCORRENCIA_BLOCOS = 2;

  for (let inicio = 0; inicio < blocos.length; inicio += CONCORRENCIA_BLOCOS) {
    const grupo = blocos.slice(inicio, inicio + CONCORRENCIA_BLOCOS);

    const partes = await Promise.all(grupo.map(async (bloco) => {
      const filtro = montarFiltro(bloco);

      if (filtro.length > LIMITE_FILTRO) {
        throw new Error(
          `Filtro de ${colecao}.${campo} excedeu o limite seguro (${filtro.length} caracteres).`
        );
      }

      return listar(colecao, { batch: 1000, ...opcoes, filter: filtro });
    }));

    for (const parte of partes) encontrados.push(...parte);
  }

  return encontrados;
}

// --------------------------------------------------------------- gravacoes
// Limita a concorrencia das gravacoes independentes em lote. Se uma falhar,
// nenhum novo registro e iniciado; as operacoes que ja estavam em andamento
// sao aguardadas antes de propagar o erro. Os resultados mantem a ordem de entrada.
const CONCORRENCIA_GRAVACOES_LOTE = 3;

async function executarComConcorrenciaLimitada(lista, tarefa, concorrencia = CONCORRENCIA_GRAVACOES_LOTE) {
  if (!Array.isArray(lista) || lista.length === 0) return [];

  const resultados = new Array(lista.length);
  const limite = Math.max(1, Math.min(CONCORRENCIA_GRAVACOES_LOTE, Number(concorrencia) || CONCORRENCIA_GRAVACOES_LOTE));
  let proximoIndice = 0;
  let falhou = false;
  let primeiroErro;

  const trabalhador = async () => {
    while (!falhou) {
      const indice = proximoIndice;
      if (indice >= lista.length) return;
      proximoIndice += 1;

      try {
        resultados[indice] = await tarefa(lista[indice], indice);
      } catch (erro) {
        if (!falhou) {
          falhou = true;
          primeiroErro = erro;
        }
        return;
      }
    }
  };

  const quantidadeTrabalhadores = Math.min(limite, lista.length);
  await Promise.all(Array.from({ length: quantidadeTrabalhadores }, () => trabalhador()));

  if (falhou) throw primeiroErro;
  return resultados;
}

async function criar(colecao, dados) {
  const resultado = await executarConsultaAutenticada(() => pb.collection(colecao).create(dados));
  invalidarCacheColecao(colecao);
  return resultado;
}

async function criarVarios(colecao, listaDeDados) {
  return executarComConcorrenciaLimitada(listaDeDados, (dados) => criar(colecao, dados));
}

async function atualizar(colecao, id, dados) {
  const resultado = await executarConsultaAutenticada(() =>
    pb.collection(colecao).update(String(id), dados)
  );
  invalidarCacheColecao(colecao);
  return resultado;
}

async function remover(colecao, id) {
  const resultado = await executarConsultaAutenticada(() => pb.collection(colecao).delete(String(id)));
  invalidarCacheColecao(colecao);
  return resultado;
}

// Apaga tudo que casa com o filtro (o PocketBase nao tem DELETE em lote).
async function removerOnde(colecao, filtro) {
  const registros = await listar(colecao, { filter: filtro, fields: 'id' });
  await executarComConcorrenciaLimitada(registros, (registro) => remover(colecao, registro.id));
  return registros.length;
}

// Atualiza tudo que casa com o filtro (idem: nao ha UPDATE em lote).
async function atualizarOnde(colecao, filtro, dados) {
  const registros = await listar(colecao, { filter: filtro, fields: 'id' });
  await executarComConcorrenciaLimitada(registros, (registro) => atualizar(colecao, registro.id, dados));
  return registros.length;
}

// ------------------------------------------------------------------- fila
// O Postgres resolvia numero_pl com SERIAL. Sem auto-incremento, dois pedidos
// aprovados ao mesmo tempo poderiam ler o mesmo "maior numero" e colidir.
// Esta fila garante que o trecho critico roda um de cada vez neste processo.
let ultimaDaFila = Promise.resolve();
function emFila(tarefa) {
  const resultado = ultimaDaFila.then(tarefa, tarefa);
  // a fila segue viva mesmo se a tarefa falhar
  ultimaDaFila = resultado.catch(() => {});
  return resultado;
}

module.exports = {
  pb, withAuth, f,
  dt, paraData, txt,
  listar, listarPaginadoConcorrente, pagina, um, porId, listarPorIds,
  criar, criarVarios, atualizar, remover, removerOnde, atualizarOnde,
  emFila,
};


