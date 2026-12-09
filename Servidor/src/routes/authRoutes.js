
const express = require('express');
const router = express.Router();
const jwt = require('jsonwebtoken');

const PB = require('pocketbase/cjs');
const PocketBase = PB.default || PB;

const { PB_URL } = require('../config/pocketbase');

// Cria uma instância independente para cada operação de autenticação.
// Ela nunca altera o token administrativo utilizado pelo restante do backend.
function criarClienteAutenticacao() {
  const cliente = new PocketBase(PB_URL);
  cliente.autoCancellation(false);
  return cliente;
}

// LOGIN
router.post('/login', async (req, res) => {
  const { email, senha } = req.body;

  try {
    const pbUsuario = criarClienteAutenticacao();

    const authData = await pbUsuario
      .collection('usuarios')
      .authWithPassword(email, senha);

    const usuario = authData.record;

    const token = jwt.sign(
      {
        id: usuario.id,
        email: usuario.email,
        cargo: usuario.cargo
      },
      process.env.JWT_SECRET,
      { expiresIn: '8h' }
    );

    return res.status(200).json({
      sucesso: true,
      token,
      usuario: {
        id: usuario.id,
        nome: usuario.nome_completo,
        email: usuario.email,
        cargo: usuario.cargo,
        filial: usuario.filial_padrao_id,
        filiais_acesso: usuario.filiais_acesso || []
      }
    });

  } catch (error) {
    console.error('[Erro no login]:', error.message);

    return res.status(401).json({
      sucesso: false,
      erro: 'E-mail ou senha incorretos.'
    });
  }
});

// RECUPERAR SENHA
router.post('/recuperar-senha', async (req, res) => {
  try {
    const pbUsuario = criarClienteAutenticacao();

    await pbUsuario
      .collection('usuarios')
      .requestPasswordReset(req.body.email);

    return res.status(200).json({ sucesso: true });

  } catch (error) {
    return res.status(200).json({ sucesso: true });
  }
});

// REDEFINIR SENHA
router.post('/redefinir-senha', async (req, res) => {
  try {
    const pbUsuario = criarClienteAutenticacao();

    await pbUsuario
      .collection('usuarios')
      .confirmPasswordReset(
        req.body.token,
        req.body.novaSenha,
        req.body.novaSenha
      );

    return res.status(200).json({ sucesso: true });

  } catch (error) {
    console.error('[Erro ao redefinir senha]:', error.message);

    return res.status(400).json({
      sucesso: false,
      erro: 'Link expirado ou senha inválida.'
    });
  }
});

module.exports = router;
