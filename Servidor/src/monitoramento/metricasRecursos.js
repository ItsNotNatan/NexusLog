// ============================================================================
// ARQUIVO: Servidor/src/monitoramento/metricasRecursos.js
// Diagnostico manual de CPU, memoria e Event Loop do processo/VM.
// Nao faz chamadas HTTP, consultas ao banco nem coleta periodica de metricas.
// O histograma do Event Loop usa o sampler leve nativo do perf_hooks; os dados
// so sao lidos/resetados quando o endpoint local de metricas e consultado.
// ============================================================================
'use strict';

const os = require('node:os');
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');

const histogramaEventLoop = monitorEventLoopDelay({ resolution: 20 });
histogramaEventLoop.enable();

let ultimoSnapshot = null;

function arredondar(valor, casas = 1) {
  const numero = Number(valor);
  if (!Number.isFinite(numero)) return null;
  return Number(numero.toFixed(casas));
}

function bytesParaMb(valor) {
  return arredondar(valor / (1024 * 1024), 1);
}

function obterTemposCpu(cpus) {
  let total = 0;
  let idle = 0;
  for (const cpu of cpus || []) {
    const tempos = cpu && cpu.times ? cpu.times : {};
    for (const valor of Object.values(tempos)) total += Number(valor) || 0;
    idle += Number(tempos.idle) || 0;
  }
  return { total, idle };
}

function percentualCpuSistema(agora, anterior) {
  if (!anterior) return null;
  const total = agora.total - anterior.total;
  const idle = agora.idle - anterior.idle;
  if (!(total > 0)) return null;
  return arredondar(Math.max(0, Math.min(100, (1 - idle / total) * 100)), 1);
}

function lerAtrasoEventLoop() {
  const h = histogramaEventLoop;
  const nsParaMs = (valor) => {
    if (!Number.isFinite(valor) || valor < 0) return null;
    return arredondar(valor / 1e6, 2);
  };

  const resultado = {
    mediaMs: nsParaMs(h.mean),
    maximoMs: nsParaMs(h.max),
    p50Ms: nsParaMs(h.percentile(50)),
    p95Ms: nsParaMs(h.percentile(95)),
    p99Ms: nsParaMs(h.percentile(99)),
  };
  h.reset();
  return resultado;
}

/**
 * Captura uma amostra sob demanda. A CPU representa o intervalo desde a
 * consulta manual anterior; na primeira consulta, apenas estabelece a base.
 */
function capturarMetricasRecursos() {
  const agoraMs = Date.now();
  const cpus = os.cpus();
  const cpuSistemaAtual = obterTemposCpu(cpus);
  const cpuProcessoAtual = process.cpuUsage();
  const eventLoopAtual = performance.eventLoopUtilization();
  const memoriaProcesso = process.memoryUsage();
  const memoriaTotal = os.totalmem();
  const memoriaLivre = os.freemem();
  const paralelismo = typeof os.availableParallelism === 'function'
    ? os.availableParallelism()
    : cpus.length;

  let intervaloMs = null;
  let cpuProcesso = null;
  let cpuSistemaPercentual = null;
  let eventLoop = null;

  if (ultimoSnapshot) {
    intervaloMs = Math.max(1, agoraMs - ultimoSnapshot.agoraMs);
    const deltaProcesso = process.cpuUsage(ultimoSnapshot.cpuProcesso);
    const cpuMs = (deltaProcesso.user + deltaProcesso.system) / 1000;
    const eluDelta = performance.eventLoopUtilization(ultimoSnapshot.eventLoop);

    cpuProcesso = {
      usuarioMs: arredondar(deltaProcesso.user / 1000, 1),
      sistemaMs: arredondar(deltaProcesso.system / 1000, 1),
      totalMs: arredondar(cpuMs, 1),
      percentualDeUmNucleo: arredondar((cpuMs / intervaloMs) * 100, 1),
      percentualDaCapacidadeDisponivel: paralelismo > 0
        ? arredondar((cpuMs / (intervaloMs * paralelismo)) * 100, 1)
        : null,
    };

    cpuSistemaPercentual = percentualCpuSistema(cpuSistemaAtual, ultimoSnapshot.cpuSistema);
    eventLoop = {
      utilizacaoPercentual: arredondar(eluDelta.utilization * 100, 1),
      ativoMs: arredondar(eluDelta.active, 1),
      ociosoMs: arredondar(eluDelta.idle, 1),
    };
  }

  ultimoSnapshot = {
    agoraMs,
    cpuProcesso: cpuProcessoAtual,
    cpuSistema: cpuSistemaAtual,
    eventLoop: eventLoopAtual,
  };

  const loadAverage = os.loadavg();
  const sistemaUsoMemoriaPercentual = memoriaTotal > 0
    ? arredondar(((memoriaTotal - memoriaLivre) / memoriaTotal) * 100, 1)
    : null;

  return {
    capturadoEm: new Date(agoraMs).toISOString(),
    tipoColeta: 'manual',
    intervaloDesdeUltimaColetaMs: intervaloMs,
    primeiraAmostra: !cpuProcesso,
    sistema: {
      plataforma: process.platform,
      arquitetura: process.arch,
      paralelismoDisponivel: paralelismo,
      cpusDetectadas: cpus.length,
      cpuTotalPercentual: cpuSistemaPercentual,
      loadAverage1m: process.platform === 'win32' ? null : arredondar(loadAverage[0], 2),
      loadAverage5m: process.platform === 'win32' ? null : arredondar(loadAverage[1], 2),
      memoriaTotalMb: bytesParaMb(memoriaTotal),
      memoriaLivreMb: bytesParaMb(memoriaLivre),
      memoriaEmUsoPercentual: sistemaUsoMemoriaPercentual,
    },
    processoApi: {
      pid: process.pid,
      cpu: cpuProcesso,
      memoria: {
        rssMb: bytesParaMb(memoriaProcesso.rss),
        heapUsadoMb: bytesParaMb(memoriaProcesso.heapUsed),
        heapTotalMb: bytesParaMb(memoriaProcesso.heapTotal),
        externalMb: bytesParaMb(memoriaProcesso.external),
        arrayBuffersMb: bytesParaMb(memoriaProcesso.arrayBuffers || 0),
      },
      uptimeSegundos: arredondar(process.uptime(), 1),
    },
    eventLoop,
    atrasoEventLoop: lerAtrasoEventLoop(),
    observacao: primeiraAmostraTexto(!cpuProcesso),
  };
}

function primeiraAmostraTexto(primeira) {
  return primeira
    ? 'Primeira coleta estabelece a referencia. Consulte novamente para obter percentuais de CPU e utilizacao do Event Loop no intervalo.'
    : 'CPU e utilizacao do Event Loop representam o intervalo desde a coleta manual anterior.';
}

module.exports = { capturarMetricasRecursos };
