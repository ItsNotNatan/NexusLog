// Valida o cargo atual diretamente no PocketBase. Nao confia no cargo do JWT,
// pois um token antigo pode continuar valido depois de uma alteracao de perfil.
const db = require('../db');

async function autorizarAdmin(req, res, next) {
  const usuarioId = req.usuario && req.usuario.id;
  if (!usuarioId) {
    return res.status(401).json({ sucesso: false, erro: 'Sessão inválida. Faça login novamente.' });
  }

  try {
    const usuarioAtual = await db.porId('usuarios', usuarioId);
    if (!usuarioAtual) {
      return res.status(401).json({ sucesso: false, erro: 'Usuário não encontrado. Faça login novamente.' });
    }

    if (String(usuarioAtual.cargo || '').trim().toUpperCase() !== 'ADM') {
      return res.status(403).json({ sucesso: false, erro: 'Acesso negado. Somente administradores (ADM) podem executar esta operação.' });
    }

    req.usuarioAtual = usuarioAtual;
    return next();
  } catch (error) {
    console.error('[Falha ao validar cargo ADM]:', error);
    return res.status(503).json({ sucesso: false, erro: 'Não foi possível validar sua permissão agora. A operação foi bloqueada.' });
  }
}

module.exports = autorizarAdmin;
