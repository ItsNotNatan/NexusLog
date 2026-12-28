// src/controllers/estoqueController.js
const service = require('../services/estoqueService');

const listar = async (req, res) => {
  try {
    const filial = req.query.filial || '';
    const incluirZerados = req.query.rastreabilidade === 'true';
    const dados = await service.listarEstoqueGeral(filial, incluirZerados);
    res.status(200).json({ sucesso: true, dados });
  } catch (error) {
    console.error('[Erro ao listar estoque]:', error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao buscar dados do estoque físico.' });
  }
};

const listarHistoricoEntradas = async (req, res) => {
  try {
    const dados = await service.listarHistoricoEntradasEstoque(req.params.id);
    if (!dados) {
      return res.status(404).json({ sucesso: false, erro: 'Item de estoque não encontrado.' });
    }
    res.status(200).json({ sucesso: true, dados });
  } catch (error) {
    console.error(`[Erro ao consultar histórico de entradas do estoque ${req.params.id}]:`, error);
    res.status(503).json({ sucesso: false, erro: 'Não foi possível consultar o histórico de entradas deste item.' });
  }
};

// Atualiza um campo do item de estoque (edição inline).
const atualizar = async (req, res) => {
  const { id } = req.params;
  const dados = req.body || {};

  try {
    await service.atualizarItemEstoque(id, dados);
    res.status(200).json({ sucesso: true, mensagem: 'Item atualizado com sucesso!' });
  } catch (error) {
    console.error(`[Erro ao atualizar item do estoque ${id}]:`, error);

    if (error.code === 'QUANTIDADE_INVALIDA' && error.statusCode === 400) {
      return res.status(400).json({
        sucesso: false,
        code: error.code,
        erro: error.message,
      });
    }

    res.status(500).json({ sucesso: false, erro: 'Falha ao gravar a alteração na base de dados.' });
  }
};


const excluir = async (req, res) => {
  try {
    const resultado = await service.excluirItemEstoque(req.params.id, req.usuarioAtual);
    res.status(200).json({
      sucesso: true,
      mensagem: resultado.auditoriaPendente
        ? 'Item inativado. O fechamento da auditoria ficou pendente de verificação.'
        : 'Item inativado e registrado no histórico.',
      auditoriaPendente: Boolean(resultado.auditoriaPendente),
    });
  } catch (error) {
    const status = Number(error.statusCode) || 500;
    if (status >= 500) console.error(`[Erro ao excluir logicamente item ${req.params.id}]:`, error);
    res.status(status).json({
      sucesso: false,
      code: error.code || 'ERRO_EXCLUSAO_ESTOQUE',
      erro: status === 500
        ? 'Falha ao excluir o item do estoque. Nenhuma exclusão foi confirmada.'
        : error.message,
    });
  }
};

const listarHistoricoExclusoes = async (req, res) => {
  try {
    const dados = await service.listarHistoricoExclusoesEstoque();
    res.status(200).json({ sucesso: true, dados });
  } catch (error) {
    console.error('[Erro ao listar histórico de exclusões do estoque]:', error);
    res.status(503).json({ sucesso: false, erro: 'Não foi possível consultar o histórico de exclusões.' });
  }
};

module.exports = {
  listar,
  listarHistoricoEntradas,
  atualizar,
  excluir,
  listarHistoricoExclusoes,
};


