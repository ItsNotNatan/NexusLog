// =================================================================
// ARQUIVO: src/routes/solicitacoesRoutes.js
// DESCRIÇÃO: Gestão das rotas da API para solicitações
// =================================================================
const express = require('express');
const router = express.Router();
const ctrl = require('../controllers/solicitacoesController');
const verificarToken = require('../middlewares/authMiddleware');

const autorizarLogistica = (req, res, next) => {
  const cargo = String(req.usuario?.cargo || '').toUpperCase();
  if (!['ADM', 'LIDER', 'OPERADOR'].includes(cargo)) {
    return res.status(403).json({ sucesso: false, erro: 'Acesso permitido somente à equipe de logística.' });
  }
  return next();
};

// ==========================================================
// 🟢 ROTAS PÚBLICAS (CLIENTE PODE USAR SEM LOGIN)
// ==========================================================
router.get('/listar-sap', ctrl.listarParaSAP);
router.get('/listar', ctrl.listar);
router.get('/:id/detalhes', ctrl.obterDetalhes); 

router.post('/material', ctrl.criarMaterial);
router.post('/transferencia', ctrl.criarTransferencia);
router.post('/entrada', ctrl.criarEntrada);
router.post('/crossdocking', ctrl.criarCrossdocking);
router.post('/nota-fiscal', ctrl.criarNotaFiscal);
router.post('/reintegracao', ctrl.criarReintegracao);
router.post('/cancelamento', ctrl.cancelarPL);
router.post('/robotica', ctrl.criarRobotica);
router.post('/general-stock', ctrl.criarGeneralStock);

// ==========================================================
// 🔴 ROTAS PROTEGIDAS (SÓ A LOGÍSTICA PODE USAR)
// ==========================================================
router.post('/reverter', verificarToken, ctrl.reverterItem);
router.post('/:id/anexos', verificarToken, ctrl.adicionarAnexosExtras);
router.patch('/:id/itens', verificarToken, ctrl.atualizarItens);
router.patch('/:id/status', verificarToken, ctrl.atualizarStatus);
router.patch('/:id/local', verificarToken, ctrl.atualizarLocalizacao);
router.patch('/:id/observacoes-logistica', verificarToken, ctrl.atualizarObservacoesLogistica);
router.delete('/anexo/:anexoId', verificarToken, ctrl.removerAnexo);
router.get('/relatorio-embarque/packing-lists', verificarToken, autorizarLogistica, ctrl.listarPackingListsEmbarque);
router.post('/relatorio-embarque/dados', verificarToken, autorizarLogistica, ctrl.obterDadosRelatorioEmbarque);

router.get('/demandas/estoque/:estoqueId', ctrl.listarDemandasPorEstoque);

module.exports = router;
