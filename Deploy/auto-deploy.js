/* =====================================================================
   NEXUSLOG - AUTO-DEPLOY (vigia)
   - pb_data fica FORA do repositorio (nao e' apagado pelo git reset)
   - Backups automaticos + restauracao de backup + tecla de PAUSE
   - Sobe PocketBase + Servidor (que serve a API e o front)
   - Vigia o GitHub; commit novo -> fetch+reset -> rebuild do que mudou

   Estrutura esperada (o INICIAR-NEXUSLOG.bat roda ESTE arquivo):
     <pasta do deploy>\
       INICIAR-NEXUSLOG.bat
       auto-deploy.js
       NexusLog-Sistema\
       pb_data\
       Backups\

   Teclas: [R] reiniciar  [U] atualizar  [P] pausar/retomar  [B] backup  [Q] sair

   Portas: API 3002 | Front 8083 | PocketBase 8092
   ===================================================================== */
const { spawn, spawnSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const http = require('http');
const net = require('net');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const BOOT = __dirname;
const ROOT = path.join(BOOT, 'NexusLog-Sistema');
const SERVIDOR = path.join(ROOT, 'Servidor');
const FRONT = ROOT;
const PBDIR = path.join(SERVIDOR, 'pocketbase');
const PBEXE = path.join(PBDIR, 'pocketbase.exe');
const PB_MIGRATIONS = path.join(PBDIR, 'pb_migrations');

const PB_DATA = path.join(BOOT, 'pb_data');
const BACKUPS = path.join(BOOT, 'Backups');

const PB_VERSION = '0.36.7';
const PB_PORT = 8092;
const PORT_API = 3002;
const PORT_FRONT = 8083;
const PORTS = [PORT_API, PORT_FRONT, PB_PORT];
const POLL_MS = 30000;
const BACKUP_MS = 6 * 60 * 60 * 1000;
const BACKUP_KEEP = 12;


// ----------------- interface local (Named Pipe) e historico de logs -----------------
// A Central de Controle usa este canal local. Nenhuma porta TCP adicional e aberta.
const PIPE_NAME = 'StockLogAutoDeploy';
const PIPE_PATH = process.platform === 'win32'
  ? `\\\\.\\pipe\\${PIPE_NAME}`
  : path.join(require('os').tmpdir(), `${PIPE_NAME}.sock`);
const LOG_DIR = path.join(BOOT, 'Logs');
fs.mkdirSync(LOG_DIR, { recursive: true });
const LOG_FILE = path.join(LOG_DIR, `autodeploy_${new Date().toISOString().replace(/[:.]/g, '-')}.log`);
const LOG_HISTORY_LIMIT = 3000;
let logSequence = 0;
const logHistory = [];
let pipeServer = null;
let pausado = false;
let sistemaParado = false;
let paradaEmAndamento = false;
let encerrando = false;
let pausaEmAndamento = false;
let sistemaIniciando = false;
let atualizando = false;

const ansiPattern = /\x1b\[[0-9;]*m/g;
function registrarLinhaLog(linha, nivelPadrao = 'INFO') {
  const limpa = String(linha).replace(ansiPattern, '').trimEnd();
  if (!limpa.trim()) return;
  const nivel = /\[ERRO\]|\[ERROR\]/i.test(limpa) ? 'ERROR'
    : /\[WARN\]|\[!\]|falha|offline|demorou/i.test(limpa) ? 'WARN'
    : /backup/i.test(limpa) ? 'BACKUP'
    : /\[OK\]/i.test(limpa) ? 'OK'
    : nivelPadrao;
  const entrada = { seq: ++logSequence, time: new Date().toISOString(), level: nivel, text: limpa };
  logHistory.push(entrada);
  if (logHistory.length > LOG_HISTORY_LIMIT) logHistory.splice(0, logHistory.length - LOG_HISTORY_LIMIT);
  try { fs.appendFileSync(LOG_FILE, `[${entrada.time}] [${nivel}] ${limpa}\r\n`, 'utf8'); } catch (error) {}
}

function capturarSaida(stream, nivelPadrao) {
  const escritaOriginal = stream.write.bind(stream);
  let pendente = '';
  stream.write = function (chunk, encoding, callback) {
    try {
      const texto = Buffer.isBuffer(chunk)
        ? chunk.toString(typeof encoding === 'string' ? encoding : 'utf8')
        : String(chunk);
      pendente += texto;
      const linhas = pendente.split(/\r?\n/);
      pendente = linhas.pop() || '';
      linhas.forEach((linha) => registrarLinhaLog(linha, nivelPadrao));
    } catch (error) {}
    return escritaOriginal(chunk, encoding, callback);
  };
}

capturarSaida(process.stdout, 'INFO');
capturarSaida(process.stderr, 'ERROR');

const ts = () => new Date().toLocaleTimeString('pt-BR');
const log = (m) => console.log(`\x1b[36m[${ts()}]\x1b[0m ${m}`);
const ok = (m) => console.log(`\x1b[32m[${ts()}] [OK]\x1b[0m ${m}`);
const warn = (m) => console.log(`\x1b[33m[${ts()}] [!]\x1b[0m ${m}`);
const err = (m) => console.log(`\x1b[31m[${ts()}] [ERRO]\x1b[0m ${m}`);
const hr = () => console.log('\x1b[90m' + '='.repeat(66) + '\x1b[0m');

function shShell(cmd, args, cwd) {
  const resultado = spawnSync(cmd, args, {
    cwd: cwd || ROOT,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    shell: true,
    windowsHide: true,
    maxBuffer: 32 * 1024 * 1024,
  });
  const nome = path.basename(String(cmd));
  String(resultado.stdout || '').split(/\r?\n/).filter(Boolean).forEach((linha) => console.log(`[${nome}] ${linha}`));
  String(resultado.stderr || '').split(/\r?\n/).filter(Boolean).forEach((linha) => console.log(`[${nome}][WARN] ${linha}`));
  if (resultado.error) err(`${nome}: ${resultado.error.message}`);
  return resultado.status === 0;
}

function gitOut(args) {
  return (spawnSync('git', args, { cwd: ROOT, shell: true, encoding: 'utf8' }).stdout || '').trim();
}

function killPort(port) {
  const out = (spawnSync('cmd', ['/c', `netstat -aon | findstr :${port} | findstr LISTENING`], { encoding: 'utf8' }).stdout || '');
  const pids = new Set();
  out.split(/\r?\n/).forEach((l) => {
    const p = l.trim().split(/\s+/).pop();
    if (/^\d+$/.test(p)) pids.add(p);
  });
  pids.forEach((p) => {
    try {
      spawnSync('taskkill', ['/f', '/pid', p], { shell: true, stdio: 'ignore' });
    } catch (e) {}
  });
}

function killExisting() {
  PORTS.forEach(killPort);
}

function syncRepo() {
  shShell('git', ['fetch', 'origin'], ROOT);
  shShell('git', ['reset', '--hard', 'origin/main'], ROOT);
}

const procs = {};

function stopProc(name) {
  const p = procs[name];
  if (p && p.pid) {
    try {
      spawnSync('taskkill', ['/pid', String(p.pid), '/f', '/t'], { shell: true, stdio: 'ignore' });
    } catch (e) {}
  }
  delete procs[name];
}

function startProc(name, exe, args, cwd, color) {
  stopProc(name);
  const p = spawn(exe, args, { cwd: cwd || ROOT });
  const tag = `\x1b[${color || 35}m[${name}]\x1b[0m`;
  p.stdout.on('data', (d) => String(d).split(/\r?\n/).forEach(l => l && console.log(`${tag} ${l}`)));
  p.stderr.on('data', (d) => String(d).split(/\r?\n/).forEach(l => l && console.log(`${tag} ${l}`)));
  p.on('exit', (code) => warn(`${name} encerrou (code ${code})`));
  procs[name] = p;
}

function readEnv() {
  const f = path.join(SERVIDOR, '.env');
  const out = {};
  if (fs.existsSync(f)) {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const i = line.indexOf('=');
      if (i > 0 && !line.trim().startsWith('#')) {
        out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
      }
    }
  }
  return out;
}

function setEnvVar(file, key, val) {
  let lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  let found = false;
  lines = lines.map((l) => {
    if (l.startsWith(key + '=')) {
      found = true;
      return key + '=' + val;
    }
    return l;
  });
  if (!found) lines.push(key + '=' + val);
  fs.writeFileSync(file, lines.join('\r\n'));
}

function ensureSecrets(file) {
  const env = readEnv();
  const fraco = (v) => !v || v.includes('defina') || v.includes('teste') || v.includes('TROQUE');
  if (fraco(env.JWT_SECRET)) {
    setEnvVar(file, 'JWT_SECRET', require('crypto').randomBytes(48).toString('hex'));
  }
}

function promptCredsIfNeeded(done) {
  const file = path.join(SERVIDOR, '.env');
  if (!fs.existsSync(file)) fs.copyFileSync(path.join(SERVIDOR, '.env.example'), file);
  ensureSecrets(file);
  const env = readEnv();

  if (env.PB_ADMIN_EMAIL && env.PB_ADMIN_PASSWORD && env.PB_ADMIN_PASSWORD.length >= 8 && !env.PB_ADMIN_PASSWORD.includes('TROQUE')) {
    ok(`.env ja configurado (admin do banco: ${env.PB_ADMIN_EMAIL})`);
    return done();
  }

  hr();
  console.log('\x1b[1m  CONFIGURACAO INICIAL - Conta de ADMINISTRADOR do banco (PocketBase)\x1b[0m');
  console.log('  (fica salvo so nesta maquina em Servidor\\.env - NAO vai pro GitHub)');
  hr();

  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });

  const perguntar = () => rl.question('  E-mail do admin: ', (email) => {
    rl.question('  Senha (minimo 8 caracteres): ', (senha) => {
      email = (email || '').trim();
      senha = (senha || '').trim();

      if (!email || senha.length < 8) {
        console.log('  \x1b[33m[!] E-mail vazio ou senha < 8. Tente de novo.\x1b[0m');
        return perguntar();
      }

      setEnvVar(file, 'PB_ADMIN_EMAIL', email);
      setEnvVar(file, 'PB_ADMIN_PASSWORD', senha);
      rl.close();
      ok('Credenciais salvas no .env (so nesta maquina).');
      done();
    });
  });

  perguntar();
}

// ----------------- BACKUP / RESTORE -----------------

function stamp() {
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
function bancoTemDados(dir) { return fs.existsSync(path.join(dir || PB_DATA, 'data.db')); }
function listarBackups() {
  if (!fs.existsSync(BACKUPS)) return [];
  return fs.readdirSync(BACKUPS)
    .filter((nome) => {
      if (!/^pb_backup_/i.test(nome)) return false;
      const caminho = path.join(BACKUPS, nome);
      try {
        const stat = fs.statSync(caminho);
        return stat.isDirectory() || (stat.isFile() && nome.toLowerCase().endsWith('.zip'));
      } catch (e) {
        return false;
      }
    })
    .sort(); // nomes com timestamp -> ordem cronologica
}
function copiarPasta(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const nome of fs.readdirSync(src)) {
    const s = path.join(src, nome), d = path.join(dst, nome);
    if (fs.statSync(s).isDirectory()) copiarPasta(s, d);
    else fs.copyFileSync(s, d);
  }
}
function rotacionarBackups() {
  const backups = listarBackups();
  while (backups.length > BACKUP_KEEP) {
    const antigo = backups.shift();
    try { fs.rmSync(path.join(BACKUPS, antigo), { recursive: true, force: true }); }
    catch (e) { warn(`Nao foi possivel remover o backup antigo ${antigo}: ${e.message}`); }
  }
}

const aguardar = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let backupEmAndamento = null;

function pocketBaseUrl() {
  const env = readEnv();
  return (env.PB_URL || `http://127.0.0.1:${PB_PORT}`).replace(/\/+$/, '');
}

async function chamarPocketBase(endpoint, token, options = {}) {
  const headers = { ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;

  const resposta = await fetch(`${pocketBaseUrl()}${endpoint}`, { ...options, headers });
  if (!resposta.ok) {
    const texto = await resposta.text().catch(() => '');
    let detalhe = texto;
    try {
      const json = JSON.parse(texto);
      detalhe = json.message || json.error || texto;
    } catch (e) {}
    throw new Error(`PocketBase respondeu ${resposta.status}${detalhe ? `: ${detalhe}` : ''}`);
  }
  return resposta;
}

async function autenticarSuperusuario() {
  const env = readEnv();
  const email = env.PB_ADMIN_EMAIL || 'admin@nexuslog.local';
  const senha = env.PB_ADMIN_PASSWORD || 'ChangeMe_NexusLog_2026';

  const resposta = await chamarPocketBase('/api/collections/_superusers/auth-with-password', null, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identity: email, password: senha }),
  });
  const dados = await resposta.json();
  if (!dados.token) throw new Error('O PocketBase nao retornou o token do superusuario.');
  return dados.token;
}

function formatarTamanho(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'tamanho desconhecido';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Cria o snapshot ZIP pelo mecanismo nativo do PocketBase.
// O ZIP inclui data.db e os arquivos enviados pelos usuarios, mas nao inclui
// a pasta interna de backups do proprio PocketBase.
async function fazerBackup(motivo) {
  if (backupEmAndamento) {
    warn('Ja existe um backup em andamento. Aguardando a mesma operacao.');
    return backupEmAndamento;
  }
  if (!bancoTemDados(PB_DATA)) {
    warn('Backup ignorado: o banco ainda nao possui data.db.');
    return false;
  }

  backupEmAndamento = executarBackupZip(motivo);
  try {
    return await backupEmAndamento;
  } finally {
    backupEmAndamento = null;
  }
}

async function executarBackupZip(motivo) {
  let arquivoTemporario = null;
  let tokenAdmin = null;
  let backupCriadoNoPocketBase = false;
  const nome = `pb_backup_${stamp()}.zip`;

  try {
    fs.mkdirSync(BACKUPS, { recursive: true });
    tokenAdmin = await autenticarSuperusuario();

    // O PocketBase executa a copia dentro de uma transacao consistente.
    await chamarPocketBase('/api/backups', tokenAdmin, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: nome }),
    });
    backupCriadoNoPocketBase = true;

    // A API pode responder antes de o ZIP aparecer na listagem. Aguarda a conclusao.
    let backupDisponivel = false;
    for (let tentativa = 0; tentativa < 240; tentativa++) {
      const respostaLista = await chamarPocketBase('/api/backups', tokenAdmin);
      const lista = await respostaLista.json();
      if (Array.isArray(lista) && lista.some((item) => item.key === nome)) {
        backupDisponivel = true;
        break;
      }
      await aguardar(1000);
    }
    if (!backupDisponivel) throw new Error('O ZIP nao apareceu na listagem de backups do PocketBase dentro do tempo esperado.');

    const respostaTokenArquivo = await chamarPocketBase('/api/files/token', tokenAdmin, { method: 'POST' });
    const dadosTokenArquivo = await respostaTokenArquivo.json();
    if (!dadosTokenArquivo.token) throw new Error('O PocketBase nao gerou o token temporario para baixar o ZIP.');

    const urlDownload = `${pocketBaseUrl()}/api/backups/${encodeURIComponent(nome)}?token=${encodeURIComponent(dadosTokenArquivo.token)}`;
    const respostaDownload = await fetch(urlDownload, { headers: { Authorization: `Bearer ${tokenAdmin}` } });
    if (!respostaDownload.ok || !respostaDownload.body) {
      const detalhe = await respostaDownload.text().catch(() => '');
      throw new Error(`Falha ao baixar o ZIP do PocketBase (${respostaDownload.status})${detalhe ? `: ${detalhe}` : ''}`);
    }

    arquivoTemporario = path.join(BACKUPS, `${nome}.tmp`);
    const arquivoFinal = path.join(BACKUPS, nome);
    await pipeline(Readable.fromWeb(respostaDownload.body), fs.createWriteStream(arquivoTemporario));

    const stat = fs.statSync(arquivoTemporario);
    if (stat.size < 4) throw new Error('O arquivo ZIP recebido esta vazio ou incompleto.');

    // Verifica a assinatura PK do formato ZIP antes de considerar o backup valido.
    const fd = fs.openSync(arquivoTemporario, 'r');
    const assinatura = Buffer.alloc(2);
    fs.readSync(fd, assinatura, 0, 2, 0);
    fs.closeSync(fd);
    if (assinatura[0] !== 0x50 || assinatura[1] !== 0x4b) {
      throw new Error('O arquivo baixado nao possui uma assinatura ZIP valida.');
    }

    fs.renameSync(arquivoTemporario, arquivoFinal);
    arquivoTemporario = null;

    // O arquivo externo ja esta validado. Remove a copia temporaria interna
    // para nao ocupar espaco duplicado dentro de pb_data/backups.
    try {
      await chamarPocketBase(`/api/backups/${encodeURIComponent(nome)}`, tokenAdmin, { method: 'DELETE' });
      backupCriadoNoPocketBase = false;
    } catch (e) {
      warn(`ZIP salvo externamente, mas nao foi possivel remover a copia interna do PocketBase: ${e.message}`);
    }

    rotacionarBackups();
    ok(`Backup ZIP salvo em Backups\\${nome} (${formatarTamanho(stat.size)})${motivo ? `  (${motivo})` : ''}`);
    return true;
  } catch (e) {
    warn('Falha ao fazer backup ZIP: ' + e.message);
    if (backupCriadoNoPocketBase && tokenAdmin) {
      try {
        await chamarPocketBase(`/api/backups/${encodeURIComponent(nome)}`, tokenAdmin, { method: 'DELETE' });
      } catch (erroLimpeza) {
        warn(`Tambem nao foi possivel limpar o backup temporario do PocketBase: ${erroLimpeza.message}`);
      }
    }
    return false;
  } finally {
    if (arquivoTemporario && fs.existsSync(arquivoTemporario)) {
      try { fs.rmSync(arquivoTemporario, { force: true }); } catch (e) {}
    }
  }
}

function restaurarPara(origem) {
  fs.mkdirSync(PB_DATA, { recursive: true });
  const statOrigem = fs.statSync(origem);

  if (statOrigem.isFile() && origem.toLowerCase().endsWith('.zip')) {
    // PocketBase gera um ZIP da propria pasta pb_data. Expand-Archive e nativo
    // do Windows e evita adicionar uma dependencia externa ao deploy.
    const escaparPowerShell = (valor) => String(valor).replace(/'/g, "''");
    const comando = `$ErrorActionPreference = 'Stop'; Expand-Archive -LiteralPath '${escaparPowerShell(origem)}' -DestinationPath '${escaparPowerShell(PB_DATA)}' -Force`;
    const resultado = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', comando], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (resultado.status !== 0) {
      throw new Error((resultado.stderr || resultado.stdout || 'Falha ao extrair o arquivo ZIP.').trim());
    }

    // Compatibilidade defensiva caso o ZIP contenha uma pasta pb_data na raiz.
    if (!bancoTemDados(PB_DATA)) {
      const pastaAninhada = fs.readdirSync(PB_DATA).find((nome) => {
        const caminho = path.join(PB_DATA, nome);
        return fs.existsSync(caminho) && fs.statSync(caminho).isDirectory() && bancoTemDados(caminho);
      });
      if (pastaAninhada) {
        const caminhoAninhado = path.join(PB_DATA, pastaAninhada);
        copiarPasta(caminhoAninhado, PB_DATA);
        fs.rmSync(caminhoAninhado, { recursive: true, force: true });
      }
    }

    if (!bancoTemDados(PB_DATA)) {
      throw new Error('O ZIP foi extraido, mas data.db nao foi encontrado na estrutura restaurada.');
    }
    return;
  }

  // Compatibilidade com os backups antigos, que eram pastas sem compactacao.
  for (const nome of fs.readdirSync(origem)) {
    const s = path.join(origem, nome), d = path.join(PB_DATA, nome);
    if (fs.statSync(s).isDirectory()) { fs.rmSync(d, { recursive: true, force: true }); copiarPasta(s, d); }
    else fs.copyFileSync(s, d);
  }
}

// Se o banco estiver vazio, oferece restaurar um backup antigo (pasta) ou ZIP.
function restaurarSeNecessario(done) {
  if (bancoTemDados(PB_DATA)) return done(); // ja tem dados -> nao mexe e nao pergunta

  const backups = listarBackups();
  if (backups.length === 0) return done(); // nada pra restaurar -> o seed cria o basico

  hr();
  console.log('\x1b[1m  O banco esta VAZIO, mas existem backups guardados.\x1b[0m');
  console.log('  Escolha o que fazer:');
  console.log('    0) Comecar com um banco novo (o seed cria filiais e utilizadores de teste)');
  backups.slice(-9).forEach((n, i) => console.log(`    ${i + 1}) Restaurar ${n}`));
  hr();

  const opcoes = backups.slice(-9);
  const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
  rl.question('  Opcao [0]: ', (resp) => {
    rl.close();
    const escolha = parseInt((resp || '0').trim(), 10);
    if (escolha >= 1 && escolha <= opcoes.length) {
      const escolhido = path.join(BACKUPS, opcoes[escolha - 1]);
      log(`Restaurando ${opcoes[escolha - 1]}...`);
      try {
        restaurarPara(escolhido);
        ok('Backup restaurado.');
      } catch (e) {
        err('Falha ao restaurar: ' + e.message);
      }
    } else {
      log('Comecando com um banco novo.');
    }
    done();
  });
}

// ----------------- preparacao -----------------

function ensurePocketBase() {
  if (fs.existsSync(PBEXE)) {
    ok('PocketBase encontrado');
    return true;
  }

  log(`Baixando PocketBase v${PB_VERSION}...`);
  if (!fs.existsSync(PBDIR)) fs.mkdirSync(PBDIR, { recursive: true });

  const url = `https://github.com/pocketbase/pocketbase/releases/download/v${PB_VERSION}/pocketbase_${PB_VERSION}_windows_amd64.zip`;
  const zip = path.join(require('os').tmpdir(), 'pbnexus.zip');
  const ps = `[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri '${url}' -OutFile '${zip}'; Expand-Archive -Path '${zip}' -DestinationPath '${PBDIR}' -Force`;

  spawnSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'inherit' });

  if (fs.existsSync(PBEXE)) {
    ok('PocketBase baixado');
    return true;
  }

  err('Falha ao baixar o PocketBase (verifique a internet).');
  return false;
}

function npmInstallIfNeeded(dir, nome) {
  if (!fs.existsSync(path.join(dir, 'node_modules'))) {
    log(`Instalando dependencias do ${nome} (npm install)...`);
    if (!shShell('npm', ['install', '--no-audit', '--no-fund'], dir)) {
      err(`npm install do ${nome} falhou`);
      return false;
    }
  }
  ok(`dependencias do ${nome} prontas`);
  return true;
}

function buildFront() {
  log('Buildando o front (npm run build)...');
  if (!shShell('npm', ['run', 'build'], FRONT)) {
    err('build do front falhou');
    return false;
  }
  ok('front buildado');
  return true;
}

function ensureSuperuser() {
  const env = readEnv();
  const email = env.PB_ADMIN_EMAIL || 'admin@nexuslog.local';
  const pass = env.PB_ADMIN_PASSWORD || 'ChangeMe_NexusLog_2026';

  let r = spawnSync(PBEXE, ['superuser', 'upsert', email, pass, `--dir=${PB_DATA}`], {
    cwd: PBDIR,
    encoding: 'utf8'
  });

  if (r.status !== 0) {
    spawnSync(PBEXE, ['superuser', 'create', email, pass, `--dir=${PB_DATA}`], {
      cwd: PBDIR,
      encoding: 'utf8'
    });
  }

  ok(`superuser do banco: ${email}`);
}

function validarAutenticacaoPocketBase(cb) {
  const env = readEnv();
  const identidade = env.PB_ADMIN_EMAIL || 'admin@nexuslog.local';
  const senha = env.PB_ADMIN_PASSWORD || 'ChangeMe_NexusLog_2026';
  const corpo = JSON.stringify({ identity: identidade, password: senha });
  let finalizado = false;

  const requisicao = http.request({
    hostname: '127.0.0.1',
    port: PB_PORT,
    path: '/api/collections/_superusers/auth-with-password',
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(corpo),
    },
  }, (resposta) => {
    let dados = '';
    resposta.setEncoding('utf8');
    resposta.on('data', (parte) => { if (dados.length < 65536) dados += parte; });
    resposta.on('end', () => {
      if (finalizado) return;
      finalizado = true;
      try {
        const json = JSON.parse(dados || '{}');
        cb(resposta.statusCode >= 200 && resposta.statusCode < 300 && !!json.token);
      } catch (error) {
        cb(false);
      }
    });
  });

  requisicao.setTimeout(3000, () => requisicao.destroy(new Error('Timeout na autenticacao do PocketBase')));
  requisicao.on('error', () => {
    if (finalizado) return;
    finalizado = true;
    cb(false);
  });
  requisicao.end(corpo);
}

const PB_START_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutos para computadores/bancos mais lentos

function waitForPB(cb, timeoutMs = PB_START_TIMEOUT_MS) {
  const inicio = Date.now();
  let finalizado = false;

  const concluir = (resultado) => {
    if (finalizado) return;
    finalizado = true;
    cb(resultado);
  };

  const tentarNovamente = () => {
    if (finalizado) return;
    const restante = timeoutMs - (Date.now() - inicio);
    if (restante <= 0) return concluir(false);
    setTimeout(tentar, Math.min(1000, restante));
  };

  const tentar = () => {
    if (finalizado) return;
    if (Date.now() - inicio >= timeoutMs) return concluir(false);

    let tentativaFinalizada = false;
    const falhou = () => {
      if (tentativaFinalizada || finalizado) return;
      tentativaFinalizada = true;
      tentarNovamente();
    };

    const requisicao = http.get(`http://127.0.0.1:${PB_PORT}/api/health`, (resposta) => {
      resposta.resume();
      if (resposta.statusCode < 200 || resposta.statusCode >= 300) return falhou();

      // /api/health pode responder antes de a autenticacao do superusuario
      // estar pronta. So liberamos o servidor quando o PocketBase autenticar.
      validarAutenticacaoPocketBase((autenticado) => {
        if (tentativaFinalizada || finalizado) return;
        if (!autenticado) return falhou();
        tentativaFinalizada = true;
        concluir(true);
      });
    });

    requisicao.setTimeout(2500, () => requisicao.destroy(new Error('Timeout aguardando o PocketBase')));
    requisicao.on('error', falhou);
  };

  tentar();
}

// Verifica uma instancia ja existente sem reinicia-la. Isso evita derrubar
// um PocketBase que terminou de subir depois de um timeout anterior.
function verificarPocketBaseAgora(cb) {
  let finalizado = false;
  const concluir = (resultado) => {
    if (finalizado) return;
    finalizado = true;
    cb(resultado);
  };

  const requisicao = http.get(`http://127.0.0.1:${PB_PORT}/api/health`, (resposta) => {
    resposta.resume();
    if (resposta.statusCode < 200 || resposta.statusCode >= 300) return concluir(false);
    validarAutenticacaoPocketBase(concluir);
  });

  requisicao.setTimeout(2500, () => requisicao.destroy(new Error('Timeout verificando PocketBase')));
  requisicao.on('error', () => concluir(false));
}

function runSeed(cb) {
  log('Populando o banco (seed idempotente - so cria o que falta)...');

  const p = spawn(process.execPath, [path.join(SERVIDOR, 'seed.js')], { cwd: SERVIDOR });
  p.stdout.on('data', d => process.stdout.write(`  \x1b[34m[seed]\x1b[0m ${d}`));
  p.stderr.on('data', d => process.stdout.write(`  \x1b[34m[seed]\x1b[0m ${d}`));
  p.on('exit', () => cb());
}

function startServidor() {
  startProc('servidor', process.execPath, [path.join(SERVIDOR, 'server.js')], SERVIDOR, 32);
}

function startPocketBase() {
  startProc('pocketbase', PBEXE, ['serve', `--http=0.0.0.0:${PB_PORT}`, `--dir=${PB_DATA}`, `--migrationsDir=${PB_MIGRATIONS}`], PBDIR, 33);
}

function localIP() {
  const nets = require('os').networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const n of nets[name]) {
      if (n.family === 'IPv4' && !n.internal) return n.address;
    }
  }
  return 'localhost';
}

function bannerPronto() {
  const ip = localIP();
  hr();
  console.log('\x1b[1m\x1b[32m   NEXUSLOG NO AR\x1b[0m');
  console.log(`   Sistema     : http://${ip}:${PORT_FRONT}`);
  console.log(`   API         : http://${ip}:${PORT_API}/api/health`);
  console.log(`   PocketBase  : http://${ip}:${PB_PORT}/_/`);
  console.log(`   Banco       : ${PB_DATA}`);
  console.log(`   Backups     : ${BACKUPS}`);
  console.log('');
  console.log('   Login inicial: adm@comau.com / 123');
  hr();
  log(`Vigiando o GitHub a cada ${POLL_MS / 1000}s | Backup automatico a cada ${BACKUP_MS / 3600000}h`);
  mostrarControles();
}

// ----------------- controles de teclado -----------------

function mostrarControles() {
  console.log('\x1b[1m\x1b[33m  >>> [R]=reiniciar  [U]=atualizar  [P]=pausar/retomar  [B]=backup agora  [Q]=parar e sair  [H]=ajuda <<<\x1b[0m');
  console.log('\x1b[90m      (use Q para parar - no Windows o Ctrl+C nem sempre encerra os processos)\x1b[0m');
}

async function pararSistemaPelaCentral(motivo = 'parada pela Central de Controle') {
  if (sistemaParado) return true;
  if (paradaEmAndamento) return false;
  paradaEmAndamento = true;
  log('Fazendo backup antes de parar os servicos...');
  await fazerBackup(motivo);
  stopProc('servidor');
  stopProc('pocketbase');
  killExisting();
  pausado = false;
  sistemaIniciando = false;
  sistemaParado = true;
  paradaEmAndamento = false;
  ok('Servicos parados. O Auto-Deploy continua ativo para permitir reiniciar.');
  return true;
}

async function pararTudo() {
  if (encerrando) return;
  encerrando = true;
  console.log('');
  log('Fazendo backup final e encerrando o gerenciador...');
  await pararSistemaPelaCentral('ao sair');
  ok('Tudo encerrado. Ate logo!');
  if (pipeServer) {
    try { pipeServer.close(); } catch (error) {}
  }
  process.exit(0);
}

function reiniciar() {
  if (pausado) {
    warn('Sistema pausado - use Retomar antes de reiniciar.');
    return false;
  }
  if (sistemaIniciando || pausaEmAndamento || paradaEmAndamento || encerrando) {
    warn('Ja existe uma operacao em andamento.');
    return false;
  }

  sistemaIniciando = true;
  log('Reiniciando os servidores...');
  stopProc('servidor');
  killPort(PORT_API);
  killPort(PORT_FRONT);

  const iniciarServidorQuandoBancoEstiverPronto = () => {
    ok('PocketBase respondeu e autenticou.');
    startServidor();
    sistemaParado = false;
    sistemaIniciando = false;
    setTimeout(() => {
      ok('Reinicio solicitado concluido.');
      mostrarControles();
    }, 1500);
  };

  verificarPocketBaseAgora((jaPronto) => {
    if (jaPronto) {
      ok('PocketBase ja estava ativo; mantendo a instancia atual.');
      return iniciarServidorQuandoBancoEstiverPronto();
    }

    // So reinicia o banco quando a verificacao confirmar que ele nao esta pronto.
    stopProc('pocketbase');
    killPort(PB_PORT);
    startPocketBase();
    waitForPB((up) => {
      if (!up) {
        warn('PocketBase nao respondeu dentro de 300 segundos. Servidor mantido desligado para evitar erros de conexao e login.');
        stopProc('servidor');
        sistemaParado = true;
        sistemaIniciando = false;
        mostrarControles();
        return;
      }
      iniciarServidorQuandoBancoEstiverPronto();
    });
  });
  return true;
}

// ----------------- PAUSE -----------------

async function pausarOuRetomar() {
  if (pausaEmAndamento || paradaEmAndamento || encerrando || sistemaIniciando) return;
  pausaEmAndamento = true;

  if (!pausado) {
    log('PAUSANDO o NexusLog (PocketBase + Servidor)...');
    await fazerBackup('antes de pausar');
    stopProc('servidor');
    stopProc('pocketbase');
    killExisting();
    pausado = true;
    sistemaParado = false;
    sistemaIniciando = false;
    pausaEmAndamento = false;
    console.log('\x1b[1m\x1b[33m  >>> SISTEMA PAUSADO - aperte [P] para retomar  |  [Q] para sair <<<\x1b[0m');
  } else {
    log('Retomando o NexusLog...');
    sistemaIniciando = true;
    startPocketBase();
    waitForPB((up) => {
      if (!up) {
        warn('PocketBase nao respondeu dentro de 300 segundos. Sistema continua pausado; o Servidor nao sera iniciado.');
        sistemaIniciando = false;
        pausaEmAndamento = false;
        pausado = true;
        mostrarControles();
        return;
      }

      ok('PocketBase respondeu.');
      startServidor();
      setTimeout(() => {
        pausado = false;
        sistemaParado = false;
        sistemaIniciando = false;
        pausaEmAndamento = false;
        ok('Sistema retomado.');
        mostrarControles();
      }, 1500);
    });
  }
}

function setupControls() {
  if (!process.stdin.isTTY) return;

  process.stdin.removeAllListeners('data');
  try {
    process.stdin.setRawMode(true);
  } catch (e) {}

  process.stdin.resume();
  process.stdin.setEncoding('utf8');

  process.stdin.on('data', (key) => {
    const k = (key || '').toLowerCase();

    if (k === 'q' || (key && key.charCodeAt(0) === 3)) return void pararTudo();
    if (k === 'p') return void pausarOuRetomar();
    if (k === 'b') {
      log('Fazendo backup manual...');
      return fazerBackup('manual');
    }
    if (k === 'r') return reiniciar();
    if (k === 'u') {
      if (pausado) {
        warn('Sistema pausado.');
        return;
      }
      log('Verificando atualizacao agora...');
      return verificarAtualizacao();
    }
    if (k === 'h') return mostrarControles();
  });
}

// ----------------- ciclo de atualizacao -----------------

async function verificarAtualizacao() {
  if (atualizando || pausado || sistemaParado || sistemaIniciando || paradaEmAndamento || encerrando) return;
  atualizando = true;

  const local = gitOut(['rev-parse', 'HEAD']);
  const remoto = (gitOut(['ls-remote', 'origin', 'HEAD']).split(/\s+/)[0]) || '';
  if (!remoto || remoto === local) {
    log('Nenhuma atualizacao nova encontrada no GitHub.');
    atualizando = false;
    return;
  }
  hr();
  log(`\x1b[1mNovo commit detectado!\x1b[0m  ${local.slice(0, 7)} -> ${remoto.slice(0, 7)}`);
  await fazerBackup('antes de atualizar');

  log('Baixando alteracoes (git fetch + reset --hard)...');
  if (!shShell('git', ['fetch', 'origin'], ROOT)) {
    err('git fetch falhou');
    atualizando = false;
    return;
  }

  if (!shShell('git', ['reset', '--hard', 'origin/main'], ROOT)) {
    err('git reset falhou');
    atualizando = false;
    return;
  }

  const mudou = gitOut(['diff', '--name-only', local, 'HEAD']).split(/\r?\n/).filter(Boolean);
  const tocou = (pref) => mudou.some(f => f.startsWith(pref));

  log('Arquivos alterados:');
  mudou.slice(0, 20).forEach(f => console.log('   ~ ' + f));

  if (tocou('Servidor/package')) {
    shShell('npm', ['install', '--no-audit', '--no-fund'], SERVIDOR);
  }

  const mexeuNoFront = mudou.some(f =>
    f.startsWith('src/') || f.startsWith('public/') ||
    f === 'index.html' || f === 'package.json' || f === 'vite.config.js'
  );

  if (mexeuNoFront) {
    if (mudou.includes('package.json')) {
      shShell('npm', ['install', '--no-audit', '--no-fund'], FRONT);
    }
    buildFront();
  }

  const finalizar = () => {
    if (tocou('Servidor/')) {
      log('Reiniciando o servidor...');
      startServidor();
    }
    ok('Atualizacao aplicada.');
    hr();
    mostrarControles();
    atualizando = false;
  };

  if (tocou('Servidor/pocketbase/pb_migrations')) {
    log('Migrations mudaram - pausando a API antes de reiniciar o PocketBase...');
    stopProc('servidor');
    killPort(PORT_API);
    log('Reiniciando o PocketBase e re-seedando...');
    startPocketBase();
    waitForPB((up) => {
      if (!up) {
        warn('PocketBase nao respondeu dentro de 300 segundos apos a migration. Servidor nao sera reiniciado; tente reiniciar o sistema depois de verificar o banco.');
        atualizando = false;
        return;
      }
      ensureSuperuser();
      runSeed(finalizar);
    });
  } else {
    finalizar();
  }
}



// ----------------- status e comandos da Central de Controle -----------------
function probeHttp(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const inicio = Date.now();
    let finalizado = false;
    const concluir = (resultado) => {
      if (finalizado) return;
      finalizado = true;
      resolve({ ...resultado, ms: Number((Date.now() - inicio).toFixed(1)) });
    };

    const requisicao = http.get(url, (resposta) => {
      let corpo = '';
      resposta.setEncoding('utf8');
      resposta.on('data', (trecho) => { if (corpo.length < 256000) corpo += trecho; });
      resposta.on('end', () => concluir({
        online: resposta.statusCode >= 200 && resposta.statusCode < 500,
        status: resposta.statusCode,
        body: corpo,
      }));
    });
    requisicao.setTimeout(timeoutMs, () => requisicao.destroy(new Error('Timeout')));
    requisicao.on('error', (erro) => concluir({ online: false, status: 0, body: '', error: erro.message }));
  });
}

async function obterStatusLocal() {
  const [pb, api, front] = await Promise.all([
    probeHttp(`http://127.0.0.1:${PB_PORT}/api/health`, 1200),
    probeHttp(`http://127.0.0.1:${PORT_API}/api/health`, 1200),
    probeHttp(`http://127.0.0.1:${PORT_FRONT}/`, 1200),
  ]);

  let metricas = null;
  if (api.online) {
    const respostaMetricas = await probeHttp(`http://127.0.0.1:${PORT_API}/api/monitor/metrics`, 2200);
    if (respostaMetricas.online) {
      try { metricas = JSON.parse(respostaMetricas.body); } catch (error) {}
    }
  }

  const backups = listarBackups();
  let ultimoBackup = null;
  if (backups.length > 0) {
    const nome = backups[backups.length - 1];
    try {
      const stat = fs.statSync(path.join(BACKUPS, nome));
      ultimoBackup = { nome, data: stat.mtime.toISOString() };
    } catch (error) {}
  }

  let state = 'STOPPED';
  if (pausado) state = 'PAUSED';
  else if (sistemaIniciando) state = 'STARTING';
  else if (sistemaParado) state = 'STOPPED';
  else if (pb.online || api.online || front.online) {
    state = (pb.online && api.online && front.online) ? 'ONLINE' : 'PARTIAL';
  } else if (!sistemaParado) state = 'STARTING';

  return {
    manager: 'online',
    state,
    paused: pausado,
    stopped: sistemaParado,
    starting: sistemaIniciando,
    services: {
      pocketbase: pb.online,
      api: api.online,
      front: front.online,
      pocketbaseStatus: pb.status,
      apiStatus: api.status,
      frontStatus: front.status,
    },
    metrics: {
      usersOnline: metricas && Number.isFinite(Number(metricas.usuariosOnline)) ? Number(metricas.usuariosOnline) : null,
      apiRttMs: api.online ? api.ms : null,
      apiProcessingMs: metricas && metricas.latencia ? metricas.latencia.processamentoApiMs : null,
      pocketbaseQueryMs: metricas && metricas.latencia ? metricas.latencia.bancoMs : null,
      metricsAvailable: !!metricas,
      pocketbaseMetricStatus: metricas && metricas.servicos ? metricas.servicos.pocketbase : null,
      error: metricas && metricas.erroBanco ? metricas.erroBanco : null,
    },
    lastBackup: ultimoBackup,
    logFile: LOG_FILE,
    pipe: PIPE_NAME,
  };
}

async function executarComandoCentral(request) {
  const command = String(request.command || '').toLowerCase();
  switch (command) {
    case 'status':
      return { ok: true, status: await obterStatusLocal() };
    case 'logs': {
      const after = Math.max(0, Number(request.after) || 0);
      const oldest = logHistory.length ? logHistory[0].seq : logSequence;
      return {
        ok: true,
        lines: logHistory.filter((linha) => linha.seq > after),
        latestSeq: logSequence,
        truncated: logHistory.length > 0 && after < oldest - 1,
        logFile: LOG_FILE,
      };
    }
    case 'start': {
      if (pausado) {
        pausarOuRetomar();
        return { ok: true, message: 'Retomada solicitada.' };
      }
      if (!sistemaParado) return { ok: true, message: 'O StockLog ja esta iniciado ou em inicializacao.' };
      const sucesso = reiniciar();
      return { ok: sucesso, message: sucesso ? 'Inicializacao solicitada.' : 'Nao foi possivel iniciar agora.' };
    }
    case 'restart': {
      const sucesso = reiniciar();
      return { ok: sucesso, message: sucesso ? 'Reinicio solicitado.' : 'Nao foi possivel reiniciar agora.' };
    }
    case 'stop':
      setTimeout(() => { void pararSistemaPelaCentral('parada pela Central de Controle'); }, 25);
      return { ok: true, message: 'Parada solicitada. Sera feito backup antes de interromper os servicos.' };
    case 'pause':
      if (sistemaParado) return { ok: false, message: 'O sistema esta parado. Use Iniciar Sistema.' };
      setTimeout(() => { void pausarOuRetomar(); }, 25);
      return { ok: true, message: pausado ? 'Retomada solicitada.' : 'Pausa solicitada. O backup sera concluido antes da parada.' };
    case 'backup':
      setTimeout(() => fazerBackup('manual pela Central de Controle'), 25);
      return { ok: true, message: 'Backup solicitado. Acompanhe a conclusao no Monitor de Logs.' };
    case 'update':
      if (pausado || sistemaParado || sistemaIniciando) return { ok: false, message: 'Inicie o StockLog antes de atualizar.' };
      setTimeout(() => verificarAtualizacao(), 25);
      return { ok: true, message: 'Verificacao de atualizacoes iniciada.' };
    case 'diagnostic': {
      const status = await obterStatusLocal();
      log('Diagnostico solicitado pela Central de Controle.');
      log(`Node.js: ${process.version} | Repositorio: ${fs.existsSync(path.join(ROOT, '.git')) ? 'encontrado' : 'ausente'}`);
      log(`PocketBase: ${status.services.pocketbase ? 'online' : 'offline'} | API: ${status.services.api ? 'online' : 'offline'} | Front: ${status.services.front ? 'online' : 'offline'}`);
      log(`Pasta de dados externa: ${PB_DATA} | Existe: ${fs.existsSync(PB_DATA) ? 'sim' : 'nao'}`);
      return { ok: true, message: 'Diagnostico concluido. Consulte o Monitor de Logs.', status };
    }
    case 'shutdown':
      setTimeout(() => { void pararTudo(); }, 100);
      return { ok: true, message: 'Encerramento solicitado. Sera feito backup antes de sair.' };
    default:
      return { ok: false, message: `Comando desconhecido: ${command}` };
  }
}

function iniciarCanalLocal() {
  pipeServer = net.createServer((socket) => {
    socket.setEncoding('utf8');
    let buffer = '';
    let atendido = false;
    const timeout = setTimeout(() => { if (!atendido) socket.destroy(); }, 10000);

    socket.on('data', async (chunk) => {
      if (atendido) return;
      buffer += chunk;
      const quebra = buffer.indexOf('\n');
      if (quebra < 0) return;
      atendido = true;
      clearTimeout(timeout);
      const bruto = buffer.slice(0, quebra).replace(/\r$/, '');
      try {
        const pedido = JSON.parse(bruto);
        const resposta = await executarComandoCentral(pedido);
        if (!socket.destroyed) socket.end(JSON.stringify(resposta) + '\n');
      } catch (error) {
        if (!socket.destroyed) socket.end(JSON.stringify({ ok: false, message: error.message || 'Falha ao processar comando.' }) + '\n');
      }
    });
    socket.on('error', () => {});
  });

  pipeServer.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error('[ERRO] Ja existe um Auto-Deploy usando o canal local. Esta segunda instancia sera encerrada sem tocar nos servicos.');
    } else {
      console.error('[ERRO] Falha no canal local: ' + error.message);
    }
    process.exit(2);
  });

  pipeServer.listen(PIPE_PATH, () => {
    ok(`Canal local da Central de Controle ativo (${PIPE_NAME}).`);
    main();
  });
}

// ----------------- main -----------------

function main() {
  sistemaIniciando = true;
  sistemaParado = false;
  hr();
  console.log('\x1b[1m  NEXUSLOG - AUTO-DEPLOY  (banco a prova de restart)\x1b[0m');
  hr();

  log('Encerrando instancias antigas e liberando as portas do NexusLog...');
  killExisting();

  log('Sincronizando o CODIGO com o GitHub (o banco fica fora, nao e tocado)...');
  syncRepo();

  if (!ensurePocketBase()) process.exit(1);

  promptCredsIfNeeded(() => {
    if (!npmInstallIfNeeded(SERVIDOR, 'Servidor')) process.exit(1);
    npmInstallIfNeeded(FRONT, 'Front');

    restaurarSeNecessario(() => {
      ensureSuperuser();

      if (!fs.existsSync(path.join(FRONT, 'dist', 'index.html'))) buildFront();

      log(`Iniciando PocketBase (porta ${PB_PORT}, dados em ${PB_DATA})...`);
      startPocketBase();

      waitForPB((up) => {
        if (!up) {
          warn('PocketBase nao respondeu dentro de 300 segundos. O Servidor nao sera iniciado para evitar falhas de autenticacao e consultas.');
          sistemaIniciando = false;
          sistemaParado = true;
          setInterval(verificarAtualizacao, POLL_MS);
          setupControls();
          return;
        }

        ok('PocketBase rodando');
        runSeed(() => {
          log(`Iniciando o Servidor (API ${PORT_API} + front ${PORT_FRONT})...`);
          startServidor();
          sistemaIniciando = false;
          sistemaParado = false;

          setTimeout(bannerPronto, 2500);
          setTimeout(() => fazerBackup('inicial'), 90000);
          setInterval(() => { if (!pausado) fazerBackup('automatico'); }, BACKUP_MS);
          setInterval(verificarAtualizacao, POLL_MS);
          setupControls();
        });
      });
    });
  });
}

process.on('SIGINT', () => { void pararTudo(); });
process.on('SIGTERM', () => { void pararTudo(); });
iniciarCanalLocal();
