/// <reference path="../pb_data/types.d.ts" />

// Quantidade inicial imutavel do registro de estoque.
// O campo aceita valores decimais para preservar exatamente o saldo legado,
// mesmo que as entradas atuais da aplicacao sejam validadas como inteiros.
// A migration e idempotente: se uma tentativa anterior criou o campo e falhou
// durante o preenchimento, a proxima execucao ajusta o campo e refaz o backfill.
migrate((app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (!estoque) throw new Error('Colecao estoque nao encontrada.');

  let campoInicial = estoque.fields.getByName('quantidade_inicial');

  if (!campoInicial) {
    campoInicial = new Field({
      name: 'quantidade_inicial',
      type: 'number',
      min: 0,
      onlyInt: false,
    });
    estoque.fields.add(campoInicial);
  } else {
    // Corrige tambem uma eventual criacao parcial da migration anterior.
    campoInicial.onlyInt = false;
    campoInicial.min = 0;
  }

  app.save(estoque);

  const tamanhoLote = 500;
  for (let offset = 0; ; offset += tamanhoLote) {
    const registros = app.findRecordsByFilter('estoque', '', '+id', tamanhoLote, offset);
    if (!registros.length) break;

    for (const registro of registros) {
      const saldoAtual = Number(registro.get('quantidade_disponivel') ?? 0);
      const quantidadeInicial = Number.isFinite(saldoAtual) && saldoAtual >= 0
        ? saldoAtual
        : 0;

      // Na instalacao, o saldo existente e a quantidade inicial congelada.
      registro.set('quantidade_inicial', quantidadeInicial);
      app.save(registro);
    }

    if (registros.length < tamanhoLote) break;
  }
}, (app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (estoque && estoque.fields.getByName('quantidade_inicial')) {
    estoque.fields.removeByName('quantidade_inicial');
    app.save(estoque);
  }
});
