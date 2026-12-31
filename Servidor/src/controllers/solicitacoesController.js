// =================================================================
// ARQUIVO: src/controllers/solicitacoesController.js
// DESCRIÇÃO: Controlador que processa os pedidos HTTP das solicitações
// =================================================================
const service = require('../services/solicitacoesService');

const listar = async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 10;
    const busca = req.query.busca || '';
    const tipo = req.query.tipo || '';
    const filial = req.query.filial || '';
    const status = req.query.status || '';
    const resumido = req.query.resumido === 'true';
    const cabecalho = req.query.cabecalho === 'true';

    const { dados, total } = await service.listarSolicitacoes(page, limit, busca, tipo, filial, status, resumido, cabecalho);

    res.status(200).json({ sucesso: true, dados, total });
  } catch (error) {
    console.error('[Erro ao listar solicitações]:', error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao buscar solicitações no banco.' });
  }
};

const obterDetalhes = async (req, res) => {
  try {
    const { id } = req.params;
    const dados = await service.obterSolicitacaoDetalhada(id);

    if (!dados) {
      return res.status(404).json({ sucesso: false, erro: 'Solicitação não encontrada.' });
    }

    res.status(200).json({ sucesso: true, dados });
  } catch (error) {
    console.error(`[Erro ao buscar detalhes da solicitação ${req.params.id}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao buscar detalhes da solicitação.' });
  }
};

const listarParaSAP = async (req, res) => {
  try {
    const db = require('../db');

    const filtro = `(status = 'Concluído' || status = 'Em Separação') && (tipo = 'Material' || tipo = 'Crossdocking') && pl != '-' && pl != '—' && pl != ''`;

    const resultado = await db.listar('solicitacoes', {
      filter: filtro,
      sort: '-updated_at',
      limit: 1000
    });

    const ids = resultado.map(r => r.id);
    const itens = ids.length > 0 ? await db.listarPorIds('solicitacoes_itens', 'solicitacao_id', ids) : [];

    const idsEstoque = [...new Set(itens.map(i => i.estoque_id).filter(Boolean))];
    const estoqueCru = idsEstoque.length > 0 ? await db.listarPorIds('estoque', 'id', idsEstoque) : [];

    const mapaEstoque = {};
    for (const e of estoqueCru) mapaEstoque[e.id] = e;

    const mapaItens = {};
    for (const it of itens) {
      const fisico = mapaEstoque[it.estoque_id] || {};

      it.fabricante_enriquecido = it.fabricante || it.fabricante_manual || fisico.fabricante || '-';
      it.valor_unitario_enriquecido = it.valor_unitario_manual || it.valor_unitario || it.poNetPrice || fisico.valor_unitario || 0;

      (mapaItens[it.solicitacao_id] = mapaItens[it.solicitacao_id] || []).push(it);
    }

    const payloadFormatado = resultado.map(sol => ({
      id: sol.id,
      pl: sol.pl,
      ps: sol.ps,
      solicitante: sol.nome_solicitante,
      wbs: sol.wbs_destino,
      filial: sol.filial_origem_id,
      tipo: sol.tipo,
      criacaoPl: db.dt(sol.data_aprovacao_pl || sol.updated_at),
      itens: mapaItens[sol.id] || []
    }));

    res.status(200).json({ sucesso: true, dados: payloadFormatado });
  } catch (error) {
    console.error('[Erro ao listar para SAP]:', error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao buscar solicitações otimizadas no banco.' });
  }
};

// Centraliza a resposta dos endpoints de criação.
// Erros de regra de negócio preparados pelo service (ex.: saldo insuficiente)
// preservam o status HTTP, o código e a mensagem pública. Erros inesperados
// continuam sendo tratados como falhas internas (HTTP 500).
const criarResposta = (res, executarSolicitacao) => {
  return Promise.resolve()
    .then(executarSolicitacao)
    .then(resultado => {
      if (res.headersSent) return;

      console.log(`✅ [SUCESSO] Operação concluída. UUID: ${resultado.id} | PS: ${resultado.ps}\n`);

      return res.status(201).json({
        sucesso: true,
        id: resultado.id,
        ps: resultado.ps
      });
    })
    .catch(error => {
      const statusOriginal = Number(error?.statusCode);

      // Só expõe mensagens preparadas explicitamente pelo service.
      const erroDeRegra =
        Number.isInteger(statusOriginal) &&
        statusOriginal >= 400 &&
        statusOriginal < 500 &&
        Boolean(error?.code) &&
        Boolean(error?.publicMessage);

      if (erroDeRegra) {
        const mensagem = String(error.publicMessage);

        console.warn(`[REGRA DE NEGÓCIO] ${error.code}: ${mensagem}`);

        if (res.headersSent) return;

        return res.status(statusOriginal).json({
          sucesso: false,
          code: error.code,
          mensagem,
          erro: mensagem
        });
      }

      console.error('[FALHA INTERNA] Erro ao processar solicitação:', error);

      if (res.headersSent) return;

      return res.status(500).json({
        sucesso: false,
        code: 'ERRO_INTERNO',
        mensagem: 'Falha ao processar solicitação. Tente novamente.',
        erro: 'Falha ao processar solicitação. Tente novamente.'
      });
    });
};

const criarMaterial = (req, res) =>
  criarResposta(res, () =>
    service.criarMaterial(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const criarTransferencia = (req, res) =>
  criarResposta(res, () =>
    service.criarTransferencia(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const criarEntrada = (req, res) =>
  criarResposta(res, () =>
    service.criarEntrada(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const criarCrossdocking = (req, res) =>
  criarResposta(res, () =>
    service.criarCrossdocking(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const criarNotaFiscal = (req, res) =>
  criarResposta(res, () =>
    service.criarNotaFiscal(req.body.solicitante, req.body.anexos)
  );

const criarReintegracao = (req, res) =>
  criarResposta(res, () =>
    service.criarReintegracao(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const cancelarPL = (req, res) =>
  criarResposta(res, () =>
    service.cancelarPL(req.body.solicitante, req.body.anexos)
  );

const criarRobotica = (req, res) =>
  criarResposta(res, () =>
    service.criarRobotica(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const criarGeneralStock = (req, res) =>
  criarResposta(res, () =>
    service.criarGeneralStock(req.body.solicitante, req.body.itens, req.body.anexos)
  );

const atualizarStatus = async (req, res) => {
  const { id } = req.params;
  const { status, motivo_recusa, pl } = req.body;

  try {
    await service.atualizarStatus(id, status, motivo_recusa, pl);
    res.status(200).json({ sucesso: true, mensagem: `Status updated para ${status}` });
  } catch (error) {
    console.error(`[Erro ao atualizar status da PS ${id}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao atualizar o status na base de dados.' });
  }
};

const adicionarAnexosExtras = async (req, res) => {
  const { id } = req.params;
  const { anexos } = req.body;

  try {
    await service.salvarAnexosExtras(id, anexos);
    res.status(200).json({ sucesso: true, mensagem: 'Novos anexos integrados com sucesso!' });
  } catch (error) {
    console.error(`[Erro ao adicionar anexos na PS ${id}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao salvar novos anexos na base de dados.' });
  }
};

const atualizarObservacoesLogistica = async (req, res) => {
  try {
    await service.atualizarObservacoesLogistica(req.params.id, req.body.observacoes_logistica);
    res.status(200).json({ sucesso: true, mensagem: 'Observações atualizadas!' });
  } catch (error) {
    console.error(`[Erro ao atualizar observacoes logistica ${req.params.id}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao gravar observação.' });
  }
};

const removerAnexo = async (req, res) => {
  const { anexoId } = req.params;
  try {
    await service.deletarAnexo(anexoId);
    res.status(200).json({ sucesso: true, mensagem: 'Anexo removido com sucesso.' });
  } catch (error) {
    console.error(`[Erro ao deletar anexo ${anexoId}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao remover o anexo.' });
  }
};

const reverterItem = async (req, res) => {
  const { id_item, quantidade } = req.body;
  try {
    await service.reverterItemParaEstoque(id_item, quantidade);
    res.status(200).json({ sucesso: true, mensagem: 'Item revertido para o estoque com sucesso!' });
  } catch (error) {
    console.error(`[Erro ao reverter item ${id_item}]:`, error.message);
    res.status(500).json({ sucesso: false, erro: error.message || 'Falha ao devolver o item ao estoque.' });
  }
};

const atualizarLocalizacao = async (req, res) => {
  try {
    const { id } = req.params;
    const { filial, centro, deposito, data_entrega } = req.body;

    await service.atualizarLocalizacao(id, { filial, centro, deposito, data_entrega });
    res.json({ sucesso: true, mensagem: 'Dados atualizados com sucesso!' });
  } catch (error) {
    console.error("Erro ao atualizar dados:", error);
    res.status(500).json({ sucesso: false, erro: error.message });
  }
};

const atualizarItens = async (req, res) => {
  const { id } = req.params;
  const { itens } = req.body;

  try {
    if (!itens || !Array.isArray(itens)) {
      return res.status(400).json({ sucesso: false, erro: 'Formato inválido.' });
    }

    await service.atualizarItensDaSolicitacao(id, itens);
    res.status(200).json({ sucesso: true, mensagem: 'Itens atualizados com sucesso.' });
  } catch (error) {
    console.error(`[Erro ao atualizar itens da PS ${id}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao gravar os itens na base de dados.' });
  }
};

const listarDemandasPorEstoque = async (req, res) => {
  const { estoqueId } = req.params;

  try {
    const { demandas, edicoes } = await service.listarDemandasPorEstoque(estoqueId);

    const dadosFormatados = demandas.map(item => ({
      idOriginal: item.solicitacoes.id,
      id: item.solicitacoes.ps,
      solicitante: item.solicitacoes.nome_solicitante,
      wbs: item.solicitacoes.wbs_destino || '-',
      status: item.solicitacoes.status,
      pl: item.solicitacoes.pl || '-',
      criacaoPl: new Date(item.solicitacoes.created_at).toLocaleDateString('pt-BR'),
      dataEntrega: item.solicitacoes.data_entrega ? new Date(item.solicitacoes.data_entrega).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) : 'não definido',
      tipo: item.solicitacoes.tipo,
      qtdMovimentada: item.quantidade_solicitada || 0,
      unidadeMedida: item.unidade_medida_manual || 'Un',
      contagem: `${item.quantidade_solicitada} unid.`,
      contagemStatus: item.solicitacoes.status === 'Concluído' ? 'verde' : (item.solicitacoes.status === 'Cancelado' || item.solicitacoes.status === 'Recusado' ? 'vermelho' : 'amarelo'),
      timestamp: new Date(item.solicitacoes.created_at).getTime()
    }));

    const formataValor = (val) => (!val || val === 'null') ? '(Vazio)' : val;

    const dicionarioCampos = {
      quantidade_disponivel: 'SALDO', alocacao: 'ALOCAÇÃO', desenho_sap: 'SAP', part_number: 'PN',
      descricao: 'DESCRIÇÃO', fornecedor: 'FORNECEDOR', referencia: 'REFERÊNCIA', nf_entrada: 'NF',
      unidade_medida: 'UN.', valor_unitario: 'VALOR', wbs: 'WBS', centro: 'CENTRO', deposito: 'DEPÓSITO'
    };

    edicoes.forEach(ed => {
      const nomeCampo = dicionarioCampos[ed.campo_alterado] || ed.campo_alterado.toUpperCase();
      dadosFormatados.push({
        idOriginal: ed.id,
        id: `ED-${ed.id.substring(0, 5).toUpperCase()}`,
        solicitante: ed.usuario,
        wbs: '-',
        status: 'Concluído',
        pl: '-',
        criacaoPl: new Date(ed.created_at).toLocaleDateString('pt-BR'),
        dataEntrega: '-',
        tipo: 'Edição Manual',
        qtdMovimentada: 0,
        unidadeMedida: '-',
        contagem: `[${nomeCampo}] De: ${formataValor(ed.valor_antigo)} ➔ Para: ${formataValor(ed.valor_novo)}`,
        contagemStatus: 'amarelo',
        timestamp: new Date(ed.created_at).getTime()
      });
    });

    dadosFormatados.sort((a, b) => b.timestamp - a.timestamp);

    res.status(200).json({ sucesso: true, dados: dadosFormatados });
  } catch (error) {
    console.error(`[Erro ao buscar demandas do estoque ${estoqueId}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao buscar demandas.' });
  }
};


const listarPackingListsEmbarque = async (req, res) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(10, parseInt(req.query.limit, 10) || 50));
    const busca = String(req.query.busca || '').trim();
    const resultado = await service.listarPackingListsAprovadasParaEmbarque(page, limit, busca);
    res.status(200).json({ sucesso: true, ...resultado });
  } catch (error) {
    console.error('[Erro ao listar PLs para Relatório de Embarque]:', error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao buscar os PLs aprovados.' });
  }
};

const obterDadosRelatorioEmbarque = async (req, res) => {
  try {
    const dados = await service.obterDadosRelatorioEmbarque(req.body?.ids);
    res.status(200).json({ sucesso: true, dados });
  } catch (error) {
    const status = Number(error?.statusCode);
    const statusHttp = Number.isInteger(status) && status >= 400 && status < 500 ? status : 500;
    console.error('[Erro ao preparar dados do Relatório de Embarque]:', error);
    res.status(statusHttp).json({
      sucesso: false,
      erro: statusHttp < 500
        ? (error.publicMessage || error.message)
        : 'Falha ao preparar os dados do relatório de embarque.',
    });
  }
};

module.exports = {
  listar,
  obterDetalhes,
  listarParaSAP,
  criarMaterial,
  criarTransferencia,
  criarEntrada,
  atualizarLocalizacao,
  criarCrossdocking,
  criarNotaFiscal,
  criarReintegracao,
  cancelarPL,
  atualizarStatus,
  atualizarObservacoesLogistica,
  removerAnexo,
  reverterItem,
  adicionarAnexosExtras,
  atualizarItens,
  listarDemandasPorEstoque,
  criarRobotica,
  criarGeneralStock,
  listarPackingListsEmbarque,
  obterDadosRelatorioEmbarque
};
