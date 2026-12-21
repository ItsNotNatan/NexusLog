// src/controllers/estoqueController.js
const { performance } = require('perf_hooks');
const service = require('../services/estoqueService');

function responder(res, statusCode, payload) {
  const inicioResposta = performance.now();
  res.once('finish', () => {
    service.registrarTempoRespostaEstoque(performance.now() - inicioResposta);
  });

  const inicioJson = performance.now();
  res.status(statusCode).json(payload);
  // Mede apenas a serializacao/sincronizacao inicial do Express. O evento
  // finish acima mede o tempo ate a resposta terminar de sair pelo socket.
  service.registrarTempoJsonEstoque(performance.now() - inicioJson, statusCode);
}

const listar = async (req, res) => {
  try {
    // Aceita os dois nomes usados pelas telas existentes.
    const filial = req.query.filial || req.query.filial_id || '';
    const incluirZerados = req.query.rastreabilidade === 'true';
    const dados = await service.listarEstoqueGeral(filial, incluirZerados);
    responder(res, 200, { sucesso: true, dados });
  } catch (error) {
    console.error('[Erro ao listar estoque]:', error);
    responder(res, 500, { sucesso: false, erro: 'Falha ao buscar dados do estoque físico.' });
  }
};

// Lida com a edição inline.
const atualizar = async (req, res) => {
  const { id } = req.params;
  const dados = req.body;

  try {
    await service.atualizarItemEstoque(id, dados);
    res.status(200).json({ sucesso: true, mensagem: 'Item atualizado com sucesso!' });
  } catch (error) {
    console.error(`[Erro ao atualizar item do estoque ${id}]:`, error);
    res.status(500).json({ sucesso: false, erro: 'Falha ao gravar a alteração na base de dados.' });
  }
};

module.exports = {
  listar,
  atualizar,
};
