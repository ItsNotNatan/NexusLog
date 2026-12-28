// =================================================================
// ARQUIVO: server.js
// DESCRICAO: Servidor de producao do NexusLog (Express + PocketBase + Socket.io)
//
// Sobe dois servicos no mesmo processo Node:
//    - API + WebSocket   -> PORT_API   (padrao 3002)
//    - Front (SPA React) -> PORT_FRONT (padrao 8083)
//
// O banco e' o PocketBase (porta 8092), iniciado pelo auto-deploy.
// As portas sao diferentes das do ATMLog (3001 / 8080 / 8082 / 8091),
// que roda na MESMA maquina - por isso nada pode colidir.
// =================================================================
require('dotenv').config();
const express = require('express');
const cors = require('cors');
const compression = require('compression');
const path = require('path');
const fs = require('fs');
const http = require('http');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const backupExcelService = require('./src/services/backupExcelService');

const PORT_API = process.env.PORT_API || 3002;
const PORT_FRONT = process.env.PORT_FRONT || 8083;

// Importacao das Rotas da Aplicacao
const authRoutes = require('./src/routes/authRoutes');
const usuariosRoutes = require('./src/routes/usuariosRoutes');
const estoqueRoutes = require('./src/routes/estoqueRoutes');
const solicitacoesRoutes = require('./src/routes/solicitacoesRoutes');
const filiaisRoutes = require('./src/routes/filiaisRoutes');
const configuracoesRoutes = require('./src/routes/configuracoesRoutes');
const arquivosRoutes = require('./src/routes/arquivosRoutes');

const app = express();

// =================================================================
// 🌐 SERVIDOR HTTP + SOCKET.IO
// =================================================================
const httpServer = http.createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'OPTIONS'],
  },
});

app.set('io', io);

// A conexao global do AuthContext envia o JWT. Sockets publicos e invalidos
// continuam podendo conectar, mas nao entram na contagem de usuarios online.
const socketsPorUsuario = new Map();

io.use((socket, next) => {
  const auth = socket.handshake && socket.handshake.auth;
  const token = auth && auth.token;

  socket.data.usuarioId = null;
  if (!token) return next();

  try {
    const usuario = jwt.verify(token, process.env.JWT_SECRET);
    if (usuario && usuario.id) socket.data.usuarioId = String(usuario.id);
  } catch (error) {
    // Nao bloqueia sockets pre-existentes sem sessao; apenas nao os contabiliza.
  }
  return next();
});

io.on('connection', (socket) => {
  const usuarioId = socket.data.usuarioId;
  if (usuarioId) {
    if (!socketsPorUsuario.has(usuarioId)) socketsPorUsuario.set(usuarioId, new Set());
    socketsPorUsuario.get(usuarioId).add(socket.id);
  }

  console.log(`🟢 [Frontend Conectado ao Radar] ID: ${socket.id}`);
  socket.on('disconnect', () => {
    if (usuarioId && socketsPorUsuario.has(usuarioId)) {
      const sockets = socketsPorUsuario.get(usuarioId);
      sockets.delete(socket.id);
      if (sockets.size === 0) socketsPorUsuario.delete(usuarioId);
    }
    console.log(`🔴 [Frontend Desconectado] ID: ${socket.id}`);
  });
});

// =================================================================
// ⚡ EMISSAO AUTOMATICA DE EVENTOS (O RADAR)
// =================================================================
// Agrupa eventos disparados por varias gravacoes da mesma operacao.
// Isso evita que cada PATCH/POST de um lote force todas as telas a recarregar
// a mesma lista repetidamente. O atraso e curto e configuravel.
const EVENTOS_SOCKET_PENDENTES = new Map();

// Eventos de estoque e solicitacoes costumam ocorrer em sequencia durante
// operacoes em lote. Uma janela maior reduz recargas completas repetidas nas
// telas, sem desligar o Socket.IO nem descartar o evento final.
// Os demais eventos administrativos mantem a janela curta anterior.
const JANELA_EVENTOS_GERAIS_SOCKET_MS = (() => {
  const valor = Number(process.env.SOCKET_EVENT_DEBOUNCE_MS || 400);
  return Number.isFinite(valor) && valor >= 0 ? valor : 400;
})();
const JANELA_EVENTOS_FREQUENTES_SOCKET_MS = (() => {
  const valor = Number(process.env.SOCKET_FREQUENT_EVENT_DEBOUNCE_MS || 1000);
  return Number.isFinite(valor) && valor >= 0 ? valor : 1000;
})();

function obterJanelaEventoSocketMs(evento) {
  if (evento === 'estoque_atualizado' || evento === 'solicitacoes_atualizadas') {
    return JANELA_EVENTOS_FREQUENTES_SOCKET_MS;
  }
  return JANELA_EVENTOS_GERAIS_SOCKET_MS;
}

function emitirEventoSocketAgrupado(evento, payload) {
  const pendente = EVENTOS_SOCKET_PENDENTES.get(evento);

  if (pendente) {
    if (evento === 'solicitacoes_atualizadas') {
      const filialAnterior = pendente.payload?.filialOrigem
        ? String(pendente.payload.filialOrigem)
        : null;
      const filialAtual = payload?.filialOrigem
        ? String(payload.filialOrigem)
        : null;
      const mesmaFilial = filialAnterior && filialAtual && filialAnterior === filialAtual;
      const idAnterior = pendente.payload?.id ? String(pendente.payload.id) : null;
      const idAtual = payload?.id ? String(payload.id) : null;

      // Se houver eventos de filiais diferentes ou filial desconhecida,
      // emite sem filial para que nenhuma tela elegivel perca a atualizacao.
      pendente.payload = {
        id: idAnterior && idAtual && idAnterior === idAtual ? idAnterior : null,
        filialOrigem: mesmaFilial ? filialAnterior : null,
        timestamp: Date.now(),
        eventosAgrupados: (Number(pendente.payload?.eventosAgrupados) || 1) + 1,
      };
    }
    // Mantem a primeira janela de 400 ms: eventos continuos nao adiam
    // indefinidamente a notificacao para as telas conectadas.
    return;
  }

  const novoPendente = {
    payload: evento === 'solicitacoes_atualizadas'
      ? { ...(payload || {}), eventosAgrupados: 1 }
      : payload,
    timer: null,
  };

  novoPendente.timer = setTimeout(() => {
    const atual = EVENTOS_SOCKET_PENDENTES.get(evento);
    if (atual !== novoPendente) return;
    EVENTOS_SOCKET_PENDENTES.delete(evento);
    if (atual.payload === undefined) io.emit(evento);
    else io.emit(evento, atual.payload);
  }, obterJanelaEventoSocketMs(evento));

  EVENTOS_SOCKET_PENDENTES.set(evento, novoPendente);
}

app.use((req, res, next) => {
  if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method)) {
    res.on('finish', () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        const endpoint = req.originalUrl || req.path || '';

        // O upload de anexo nao mexe em nenhuma lista: nao avisa ninguem.
        if (endpoint.includes('/arquivos')) return;

        if (endpoint.includes('/estoque')) {
          console.log('\n📡 [SOCKET.IO] Alteração no Estoque!');
          emitirEventoSocketAgrupado('estoque_atualizado');
        } else if (
          endpoint.includes('/solicitacoes') ||
          endpoint.includes('/entrada') ||
          endpoint.includes('/material')
        ) {
          console.log('\n📡 [SOCKET.IO] Nova Solicitação ou Status alterado!');
          
          // Tenta extrair dados úteis do body para direcionar a emissão (Opcional, não bloqueante)
          const b = req.body || {};
          let idItem = req.params?.id || null;
          let filialEnvolvida = null;
          
          // Se for criacao (req.body.solicitante.filial_origem)
          if (b.solicitante) {
            filialEnvolvida = b.solicitante.filial_origem || b.solicitante.filial_id;
          } 
          // Se for atualizacao de local (req.body.filial)
          else if (b.filial) {
            filialEnvolvida = b.filial;
          }

          // Envia o payload com a filial (se descoberta). O frontend vai filtrar baseado nisto.
          emitirEventoSocketAgrupado('solicitacoes_atualizadas', {
            id: idItem,
            filialOrigem: filialEnvolvida,
            timestamp: Date.now(),
          });
          
        } else if (endpoint.includes('/filiais')) {
          console.log('\n📡 [SOCKET.IO] Filial adicionada/removida!');
          emitirEventoSocketAgrupado('filiais_atualizadas');
        } else if (endpoint.includes('/usuarios')) {
          console.log('\n📡 [SOCKET.IO] Utilizador alterado!');
          emitirEventoSocketAgrupado('usuarios_atualizados');
        } else if (endpoint.includes('/configuracoes')) {
          console.log('\n📡 [SOCKET.IO] Configuração (Target) alterada!');
          emitirEventoSocketAgrupado('configuracoes_atualizadas');
        }
      }
    });
  }
  next();
});

// =================================================================
// 🛡️ COMPRESSÃO, CORS E MIDDLEWARES
// =================================================================
app.use(compression());

app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'PATCH', 'DELETE', 'PUT', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));

// Limite alto: as telas de importacao mandam planilhas inteiras em JSON.
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// =================================================================
// 🔗 ROTAS DA API
// =================================================================
app.use('/api/auth', authRoutes);
app.use('/api/usuarios', usuariosRoutes);
app.use('/api/estoque', estoqueRoutes);
app.use('/api/solicitacoes', solicitacoesRoutes);
app.use('/api/filiais', filiaisRoutes);
app.use('/api/configuracoes', configuracoesRoutes);
app.use('/api/arquivos', arquivosRoutes);

// Monitoramento de metricas temporariamente desativado para reduzir trabalho
// adicional no backend. A rota permanece para responder de forma explicita
// aos monitores locais, sem consultar o PocketBase nem coletar dados.
app.get('/api/monitor/metrics', (req, res) => {
  const endereco = req.socket && req.socket.remoteAddress;
  const acessoLocal = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(endereco);
  if (!acessoLocal) {
    return res.status(403).json({ sucesso: false, erro: 'Endpoint disponivel somente localmente.' });
  }

  return res.status(503).json({
    sucesso: false,
    metricasAtivadas: false,
    mensagem: 'Coleta de metricas temporariamente desativada.',
  });
});

app.get('/api/health', (req, res) =>
  res.json({ ok: true, servico: 'NexusLog API', hora: new Date().toISOString() })
);

app.get('/', (req, res) => {
  res.status(200).json({ sucesso: true, mensagem: '🚀 API NexusLog + PocketBase Online!' });
});

httpServer.listen(PORT_API, '0.0.0.0', () =>
  console.log(`🚀 API + WebSocket rodando na porta ${PORT_API}`)
);

// =================================================================
// 💾 SISTEMA DE BACKUP AUTOMÁTICO EM EXCEL
// =================================================================
const { gerarBackupExcel } = backupExcelService;

const HORAS_INTERVALO = 12;
const TEMPO_EM_MILISSEGUNDOS = HORAS_INTERVALO * 60 * 60 * 1000;

setInterval(() => {
  gerarBackupExcel();
}, TEMPO_EM_MILISSEGUNDOS);

setTimeout(() => {
  gerarBackupExcel();
}, 15000);

// =================================================================
// 🌐 FRONT (SPA React buildado pelo Vite)
// =================================================================
function servirSPA(nome, pastaDist, porta) {
  const spa = express();
  spa.use(cors());

  const indexPath = path.join(pastaDist, 'index.html');

  if (!fs.existsSync(indexPath)) {
    spa.use((req, res) => {
      res.status(503).send(
        `<h2>${nome}: build nao encontrado</h2>` +
        '<p>Rode <code>npm run build</code> na raiz do repositorio. O resultado deve ficar em:</p>' +
        `<pre>${pastaDist}</pre>`
      );
    });
    spa.listen(porta, '0.0.0.0', () =>
      console.log(`⚠️  ${nome} na porta ${porta} (SEM build ainda - rode npm run build)`)
    );
    return;
  }

  spa.use(express.static(pastaDist));
  // Durante um novo build do Vite, o diretorio dist pode ser limpo e recriado.
  // Se uma requisicao chegar nesse intervalo, responde 503 em vez de deixar
  // o ENOENT escapar do fallback e encerrar o processo do servidor.
  spa.use((req, res) => {
    res.sendFile(indexPath, (erro) => {
      if (!erro || res.headersSent) return;

      if (erro.code === 'ENOENT' || erro.status === 404) {
        return res.status(503).send(
          `<h2>${nome}: build em atualizacao</h2>` +
          '<p>O frontend esta sendo recompilado. Atualize a pagina em alguns instantes.</p>'
        );
      }

      console.error(`[${nome}] Falha ao servir index.html:`, erro);
      return res.status(500).send(`${nome}: nao foi possivel carregar o frontend.`);
    });
  });
  spa.listen(porta, '0.0.0.0', () => console.log(`🌐 ${nome} rodando na porta ${porta}`));
}

servirSPA('NexusLog (front)', path.join(__dirname, '..', 'dist'), PORT_FRONT);
