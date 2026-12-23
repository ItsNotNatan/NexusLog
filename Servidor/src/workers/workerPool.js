// =====================================================================
// ARQUIVO: src/workers/workerPool.js
// DESCRICAO: Pool reutilizavel de Worker Threads para tarefas CPU-bound.
// =====================================================================
'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

class WorkerPool {
  constructor(options = {}) {
    if (!options.workerPath) {
      throw new TypeError('WorkerPool: informe workerPath.');
    }

    const tamanhoInformado = Number(options.size);
    const filaInformada = Number(options.maxQueueSize);

    this.workerPath = path.resolve(options.workerPath);
    this.workerName = options.workerName || 'NexusLog-Worker';
    // O limite maximo evita ocupar todos os nucleos da VM por acidente.
    this.size = Number.isFinite(tamanhoInformado)
      ? Math.max(1, Math.min(3, Math.floor(tamanhoInformado)))
      : 1;
    this.maxQueueSize = Number.isFinite(filaInformada)
      ? Math.max(0, Math.floor(filaInformada))
      : 10;
    this.defaultTaskTimeoutMs = Math.max(1000, Number(options.taskTimeoutMs) || 10 * 60 * 1000);

    this.slots = Array.from({ length: this.size }, (_, index) => ({
      index,
      worker: null,
      ready: false,
      busy: false,
      currentTask: null,
    }));

    this.queue = [];
    this.nextTaskId = 1;
    this.closing = false;
    this.closed = false;
    this.drainOnClose = true;
    this.closePromise = null;
    this.resolveClose = null;
    this.closeTimer = null;

    this.metrics = {
      recebidas: 0,
      concluidas: 0,
      falhas: 0,
      rejeitadasFila: 0,
      reiniciosWorker: 0,
      totalEsperaFilaMs: 0,
      totalExecucaoMs: 0,
      execucoesFinalizadas: 0,
      tarefasIniciadas: 0,
      picoFila: 0,
    };
  }

  executar(payload, options = {}) {
    if (this.closed || this.closing) {
      return Promise.reject(new Error('WorkerPool esta encerrando e nao aceita novas tarefas.'));
    }

    if (this.queue.length >= this.maxQueueSize && !this.slots.some((slot) => slot.ready && !slot.busy)) {
      this.metrics.rejeitadasFila += 1;
      return Promise.reject(new Error('Fila do WorkerPool cheia. Tente novamente mais tarde.'));
    }

    const timeoutInformado = Number(options.timeoutMs);
    const timeoutMs = Number.isFinite(timeoutInformado) && timeoutInformado > 0
      ? timeoutInformado
      : this.defaultTaskTimeoutMs;

    return new Promise((resolve, reject) => {
      const tarefa = {
        id: this.nextTaskId++,
        payload,
        resolve,
        reject,
        timeoutMs,
        criadaEm: Date.now(),
        iniciadaEm: null,
        timer: null,
        finalizada: false,
      };

      this.metrics.recebidas += 1;
      this.queue.push(tarefa);
      this.metrics.picoFila = Math.max(this.metrics.picoFila, this.queue.length);
      this._despachar();
    });
  }

  _criarWorker(slot) {
    if (slot.worker || this.closed) return;

    let worker;
    try {
      worker = new Worker(this.workerPath, {
        name: `${this.workerName}-${slot.index + 1}`,
      });
    } catch (erro) {
      const tarefa = this.queue.shift();
      if (tarefa) this._rejeitarTarefa(tarefa, erro);
      // Se houver outras tarefas aguardando, rejeita-as em ciclos separados
      // para nao deixar a fila pendurada quando o caminho do Worker estiver errado.
      if (this.queue.length > 0) queueMicrotask(() => this._despachar());
      return;
    }

    slot.worker = worker;
    slot.ready = false;

    worker.once('online', () => {
      if (slot.worker !== worker) return;
      slot.ready = true;
      // Threads ociosas nao devem impedir o encerramento normal da API.
      worker.unref();
      this._despachar();
    });

    worker.on('message', (mensagem) => this._aoReceberMensagem(slot, worker, mensagem));
    worker.on('error', (erro) => this._aoFalharWorker(slot, worker, erro));
    worker.on('messageerror', (erro) => this._aoFalharWorker(slot, worker, erro));
    worker.on('exit', (codigo) => this._aoEncerrarWorker(slot, worker, codigo));
  }

  _despachar() {
    if (this.closed || (this.closing && !this.drainOnClose)) return;

    for (const slot of this.slots) {
      if (this.queue.length === 0) break;
      if (slot.busy) continue;

      if (!slot.worker) {
        this._criarWorker(slot);
        continue;
      }
      if (!slot.ready) continue;

      const tarefa = this.queue.shift();
      this._iniciarTarefa(slot, tarefa);
    }

    this._finalizarFechamentoSeOcioso();
  }

  _iniciarTarefa(slot, tarefa) {
    const worker = slot.worker;
    if (!worker || !slot.ready) {
      this.queue.unshift(tarefa);
      return;
    }

    slot.busy = true;
    slot.currentTask = tarefa;
    tarefa.iniciadaEm = Date.now();
    this.metrics.tarefasIniciadas += 1;
    this.metrics.totalEsperaFilaMs += Math.max(0, tarefa.iniciadaEm - tarefa.criadaEm);

    worker.ref();

    tarefa.timer = setTimeout(() => {
      if (slot.worker !== worker || slot.currentTask !== tarefa) return;
      const erro = new Error(`Tempo limite de ${tarefa.timeoutMs} ms excedido no WorkerPool.`);
      this._removerWorker(slot, worker, erro, true);
    }, tarefa.timeoutMs);
    if (typeof tarefa.timer.unref === 'function') tarefa.timer.unref();

    try {
      worker.postMessage({ taskId: tarefa.id, payload: tarefa.payload });
    } catch (erro) {
      this._limparTarefaAtual(slot, tarefa);
      this._registrarDuracaoExecucao(tarefa);
      this._rejeitarTarefa(tarefa, erro);
      worker.unref();
      this._despachar();
    }
  }

  _aoReceberMensagem(slot, worker, mensagem) {
    if (slot.worker !== worker || !slot.currentTask) return;
    const tarefa = slot.currentTask;
    if (!mensagem || mensagem.taskId !== tarefa.id) return;

    this._limparTarefaAtual(slot, tarefa);
    this._registrarDuracaoExecucao(tarefa);

    if (mensagem.sucesso === true) {
      this.metrics.concluidas += 1;
      tarefa.finalizada = true;
      tarefa.resolve(mensagem.resultado);
    } else {
      this.metrics.falhas += 1;
      tarefa.finalizada = true;
      tarefa.reject(this._criarErroDaMensagem(mensagem.erro));
    }

    worker.unref();
    this._despachar();
  }

  _aoFalharWorker(slot, worker, erro) {
    if (slot.worker !== worker) return;
    this._removerWorker(slot, worker, erro instanceof Error ? erro : new Error(String(erro)), true);
  }

  _aoEncerrarWorker(slot, worker, codigo) {
    if (slot.worker !== worker) return;

    const tarefa = slot.currentTask;
    slot.worker = null;
    slot.ready = false;
    slot.busy = false;
    slot.currentTask = null;

    // Um Worker persistente so deve encerrar por falha, timeout ou fechamento
    // deliberado do pool. O fechamento deliberado ja marca this.closed antes
    // de chamar terminate(); portanto, qualquer outro exit conta como reinicio.
    if (!this.closed) this.metrics.reiniciosWorker += 1;

    if (tarefa) {
      this._limparTimer(tarefa);
      this._registrarDuracaoExecucao(tarefa);
      const erro = new Error(
        codigo === 0
          ? 'Worker encerrou sem devolver o resultado da tarefa.'
          : `Worker encerrou com codigo ${codigo}.`
      );
      this._rejeitarTarefa(tarefa, erro);
    }

    if (!this.closed) this._despachar();
  }

  _removerWorker(slot, worker, erro, contarReinicio) {
    if (slot.worker !== worker) return;

    const tarefa = slot.currentTask;
    slot.worker = null;
    slot.ready = false;
    slot.busy = false;
    slot.currentTask = null;

    if (tarefa) {
      this._limparTimer(tarefa);
      this._registrarDuracaoExecucao(tarefa);
      this._rejeitarTarefa(tarefa, erro);
    }
    if (contarReinicio) this.metrics.reiniciosWorker += 1;

    worker.terminate().catch(() => {});
    if (!this.closed) this._despachar();
  }


  _registrarDuracaoExecucao(tarefa) {
    if (!tarefa || !Number.isFinite(tarefa.iniciadaEm)) return;
    this.metrics.execucoesFinalizadas += 1;
    this.metrics.totalExecucaoMs += Math.max(0, Date.now() - tarefa.iniciadaEm);
  }

  _limparTarefaAtual(slot, tarefa) {
    this._limparTimer(tarefa);
    if (slot.currentTask === tarefa) {
      slot.currentTask = null;
      slot.busy = false;
    }
  }

  _limparTimer(tarefa) {
    if (tarefa && tarefa.timer) {
      clearTimeout(tarefa.timer);
      tarefa.timer = null;
    }
  }

  _rejeitarTarefa(tarefa, erro) {
    if (!tarefa || tarefa.finalizada) return;
    this._limparTimer(tarefa);
    tarefa.finalizada = true;
    this.metrics.falhas += 1;
    tarefa.reject(erro instanceof Error ? erro : new Error(String(erro)));
  }

  _criarErroDaMensagem(dadosErro) {
    const erro = new Error(
      dadosErro && dadosErro.mensagem
        ? dadosErro.mensagem
        : 'O Worker retornou uma resposta de erro sem descricao.'
    );
    if (dadosErro && dadosErro.stack) erro.stack = dadosErro.stack;
    return erro;
  }

  obterMetricas() {
    const ocupados = this.slots.filter((slot) => slot.busy).length;
    const online = this.slots.filter((slot) => slot.ready).length;
    const tarefasFinalizadas = this.metrics.execucoesFinalizadas;

    return {
      tamanho: this.size,
      workersOnline: online,
      workersOcupados: ocupados,
      workersOciosos: Math.max(0, online - ocupados),
      tarefasNaFila: this.queue.length,
      tarefasRecebidas: this.metrics.recebidas,
      tarefasIniciadas: this.metrics.tarefasIniciadas,
      tarefasConcluidas: this.metrics.concluidas,
      execucoesFinalizadas: this.metrics.execucoesFinalizadas,
      tarefasComFalha: this.metrics.falhas,
      tarefasRejeitadasFila: this.metrics.rejeitadasFila,
      reiniciosWorker: this.metrics.reiniciosWorker,
      tamanhoMaximoFilaObservado: this.metrics.picoFila,
      tempoMedioEsperaFilaMs: this.metrics.tarefasIniciadas
        ? Number((this.metrics.totalEsperaFilaMs / this.metrics.tarefasIniciadas).toFixed(1))
        : 0,
      tempoMedioExecucaoMs: tarefasFinalizadas
        ? Number((this.metrics.totalExecucaoMs / tarefasFinalizadas).toFixed(1))
        : 0,
      encerrando: this.closing,
      encerrado: this.closed,
    };
  }

  fechar(options = {}) {
    if (this.closePromise) return this.closePromise;

    this.closing = true;
    this.drainOnClose = options.drenar !== false;
    const timeoutMs = Math.max(0, Number(options.timeoutMs) || 15000);

    this.closePromise = new Promise((resolve) => {
      this.resolveClose = resolve;
    });

    if (!this.drainOnClose) {
      this._rejeitarFilaEAtivas('WorkerPool fechado antes da conclusao das tarefas.');
      this._encerrarTodosWorkers();
    } else {
      if (timeoutMs > 0) {
        this.closeTimer = setTimeout(() => {
          this._rejeitarFilaEAtivas('Tempo limite excedido durante o encerramento do WorkerPool.');
          this._encerrarTodosWorkers();
        }, timeoutMs);
        if (typeof this.closeTimer.unref === 'function') this.closeTimer.unref();
      }
      this._despachar();
      this._finalizarFechamentoSeOcioso();
    }

    return this.closePromise;
  }

  _rejeitarFilaEAtivas(mensagem) {
    const erro = new Error(mensagem);
    while (this.queue.length) this._rejeitarTarefa(this.queue.shift(), erro);

    for (const slot of this.slots) {
      if (slot.currentTask) {
        this._rejeitarTarefa(slot.currentTask, erro);
        slot.currentTask = null;
      }
      slot.busy = false;
    }
  }

  _finalizarFechamentoSeOcioso() {
    if (!this.closing || !this.drainOnClose || this.closed) return;
    const ocupado = this.queue.length > 0 || this.slots.some((slot) => slot.busy);
    if (!ocupado) this._encerrarTodosWorkers();
  }

  _encerrarTodosWorkers() {
    if (this.closed) return;
    this.closed = true;
    if (this.closeTimer) clearTimeout(this.closeTimer);

    const workers = [];
    for (const slot of this.slots) {
      const worker = slot.worker;
      slot.worker = null;
      slot.ready = false;
      slot.busy = false;
      slot.currentTask = null;
      if (worker) workers.push(worker.terminate().catch(() => {}));
    }

    Promise.all(workers).finally(() => {
      if (this.resolveClose) this.resolveClose();
    });
  }
}

module.exports = { WorkerPool };
