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

    if (error.code === 'CAMPO_PROTEGIDO' && error.statusCode === 403) {
      return res.status(403).json({
        sucesso: false,
        code: error.code,
        erro: error.message,
      });
    }

    res.status(500).json({ sucesso: false, erro: 'Falha ao gravar a alteração na base de dados.' });
  }
};

module.exports = {
  listar,
  atualizar,
};
