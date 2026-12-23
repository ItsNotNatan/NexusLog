// =================================================================
// FICHEIRO: src/services/api.js
// DESCRICAO: Comunicacao com o Backend (NexusLog self-hosted)
//
// O sistema roda numa maquina da empresa, e nao mais no Render. O endereco
// do servidor NAO fica fixo no codigo: ele e' deduzido do endereco em que a
// pagina foi aberta. Assim, se o IP da maquina mudar, nada precisa ser
// recompilado - basta abrir o site pelo IP novo.
// =================================================================

// Porta da API no servidor (o front e' servido na 8083, a API na 3002).
const PORTA_API = 3002;

/**
 * Endereco do servidor, SEM o /api no fim.
 * Serve para o WebSocket (Socket.io) e para montar links de anexos.
 */
export function urlDoServidor() {
  // Se alguem definir VITE_API_URL no build, ela manda.
  const configurada = import.meta.env.VITE_API_URL;
  if (configurada) return configurada.replace(/\/api\/?$/, '');

  if (typeof window === 'undefined') return `http://localhost:${PORTA_API}`;

  const { hostname, protocol } = window.location;
  const ehLocal = hostname === 'localhost' || hostname === '127.0.0.1';

  // Em producao: mesmo IP/host da pagina, na porta da API.
  return ehLocal ? `http://localhost:${PORTA_API}` : `${protocol}//${hostname}:${PORTA_API}`;
}

/** Endereco base das rotas da API (com o /api no fim). */
export function urlDaApi() {
  return `${urlDoServidor()}/api`;
}

/**
 * Monta o endereco completo de um anexo.
 * As URLs sao guardadas no banco em formato relativo ("/api/arquivos/..."),
 * justamente para continuarem validas se o IP do servidor mudar.
 */
export function resolverUrlArquivo(url) {
  if (!url) return url;
  if (/^https?:\/\//i.test(url)) return url; // anexo antigo, com endereco completo
  return `${urlDoServidor()}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * Envia arquivos para o servidor e devolve a lista pronta para gravar
 * como anexo: [{ nome_arquivo, url_arquivo }].
 * Substitui o upload que era feito direto no Supabase Storage.
 */
export async function enviarArquivos(arquivos) {
  const lista = Array.from(arquivos || []);
  if (lista.length === 0) return [];

  const formulario = new FormData();
  for (const arquivo of lista) formulario.append('arquivos', arquivo);

  const token = localStorage.getItem('@NexusLog:token');

  const resposta = await fetch(`${urlDaApi()}/arquivos/upload`, {
    method: 'POST',
    // Sem Content-Type: o navegador precisa definir o boundary do multipart.
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    body: formulario,
  });

  const textoBruto = await resposta.text();
  let dados = {};
  if (textoBruto) {
    try {
      dados = JSON.parse(textoBruto);
    } catch {
      throw new Error('O servidor nao respondeu como esperado ao guardar o anexo.');
    }
  }

  if (!resposta.ok || !dados.sucesso) {
    throw new Error(dados.erro || 'Falha ao guardar o anexo no servidor.');
  }

  return dados.dados || [];
}

// Compartilha apenas leituras GET/HEAD identicas que estejam em andamento.
// Nao guarda respostas depois que a requisicao termina.
const requisicoesLeituraEmAndamento = new Map();

function clonarRespostaCompartilhada(dados) {
  if (dados === null || typeof dados !== 'object') return dados;

  if (typeof structuredClone === 'function') {
    return structuredClone(dados);
  }

  // As respostas da API sao JSON; o fallback mantem compatibilidade com
  // navegadores sem structuredClone.
  return JSON.parse(JSON.stringify(dados));
}

function criarChaveLeitura(url, headers, options) {
  const cabecalhos = Object.entries(headers)
    .map(([nome, valor]) => [String(nome).toLowerCase(), String(valor)])
    .sort((a, b) => a[0].localeCompare(b[0]));

  // Opcoes que podem alterar a semantica do fetch tambem fazem parte da chave.
  const opcoesFetch = ['cache', 'credentials', 'mode', 'redirect', 'referrerPolicy', 'integrity', 'keepalive']
    .map((nome) => [nome, options[nome] == null ? null : options[nome]]);

  return JSON.stringify([url, cabecalhos, opcoesFetch]);
}

/**
 * Funcao principal para fazer pedidos ao servidor (Backend).
 * GET/HEAD identicos compartilham somente a requisicao em andamento.
 */
export async function apiFetch(endpoint, options = {}) {
  const token = localStorage.getItem('@NexusLog:token');
  const headers = {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...options.headers,
  };

  const rotaFormatada = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const urlCompleta = `${urlDaApi()}${rotaFormatada}`;
  const metodo = String(options.method || 'GET').toUpperCase();

  // Requisicoes cancelaveis nao sao compartilhadas: o cancelamento de um
  // componente nao pode interromper a leitura de outro componente.
  const opcoesConhecidas = new Set([
    'method', 'headers', 'signal', 'body',
    'cache', 'credentials', 'mode', 'redirect', 'referrerPolicy', 'integrity', 'keepalive',
  ]);
  const possuiOpcaoDesconhecida = Object.keys(options).some((nome) => !opcoesConhecidas.has(nome));
  const podeCompartilhar =
    (metodo === 'GET' || metodo === 'HEAD') &&
    options.body == null &&
    !options.signal &&
    options.cache !== 'no-store' &&
    !possuiOpcaoDesconhecida;

  const executar = async () => {
    try {
      const resposta = await fetch(urlCompleta, { ...options, headers });
      const textoBruto = await resposta.text();
      let dados = {};

      if (textoBruto) {
        try {
          dados = JSON.parse(textoBruto);
        } catch {
          console.error('❌ O Servidor nao devolveu JSON. Devolveu isto:', textoBruto);
          throw new Error(
            `O servidor devolveu uma resposta inesperada (Status ${resposta.status}). ` +
            'Verifique se o NexusLog esta a correr na maquina servidora.'
          );
        }
      }

      if (!resposta.ok) {
        throw new Error(dados.erro || dados.mensagem || `Erro reportado pelo servidor (Status ${resposta.status})`);
      }

      return dados;
    } catch (error) {
      if (error.name === 'TypeError' && error.message.toLowerCase().includes('fetch')) {
        console.error(`❌ [ERRO DE REDE] Falha ao ligar a: ${urlCompleta}`);
        throw new Error(
          'Nao foi possivel falar com o servidor do NexusLog. ' +
          'Confirme que a maquina servidora esta ligada e que voce esta na rede da empresa.'
        );
      }

      throw error;
    }
  };

  if (!podeCompartilhar) return executar();

  const chave = criarChaveLeitura(urlCompleta, headers, options);
  const existente = requisicoesLeituraEmAndamento.get(chave);
  if (existente) {
    return clonarRespostaCompartilhada(await existente);
  }

  const requisicao = executar();
  requisicoesLeituraEmAndamento.set(chave, requisicao);

  try {
    return await requisicao;
  } finally {
    if (requisicoesLeituraEmAndamento.get(chave) === requisicao) {
      requisicoesLeituraEmAndamento.delete(chave);
    }
  }
}
