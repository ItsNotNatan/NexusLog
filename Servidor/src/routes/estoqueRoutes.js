// src/routes/estoqueRoutes.js
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/estoqueController');
const verificarToken = require('../middlewares/authMiddleware');
const autorizarAdmin = require('../middlewares/autorizarAdmin');

// 🟢 ROTA PÚBLICA: O cliente pode ver o estoque sem login
router.get('/listar', ctrl.listar);

// Consulta sob demanda do histórico de quantidades que entraram neste item.
router.get('/:id/historico-entradas', ctrl.listarHistoricoEntradas);

// 🔴 ROTA PROTEGIDA: Apenas a logística (com token JWT) pode editar o estoque
router.patch('/:id', verificarToken, ctrl.atualizar);

// Exclusão lógica: somente ADM, com cargo conferido novamente no banco.
router.delete('/:id', verificarToken, autorizarAdmin, ctrl.excluir);

// Histórico independente de exclusões, disponível somente para ADM.
router.get('/exclusoes/historico', verificarToken, autorizarAdmin, ctrl.listarHistoricoExclusoes);

module.exports = router;

