/// <reference path="../pb_data/types.d.ts" />

// Histórico de entradas/movimentos positivos associado ao próprio registro de estoque.
// O saldo atual pode diminuir; este campo preserva as quantidades que foram adicionadas.
migrate((app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (!estoque) throw new Error('Coleção estoque não encontrada.');

  if (!estoque.fields.getByName('historico_entradas')) {
    estoque.fields.add(new Field({
      name: 'historico_entradas',
      type: 'json',
      maxSize: 2000000,
    }));
    app.save(estoque);
  }
}, (app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (estoque && estoque.fields.getByName('historico_entradas')) {
    estoque.fields.removeByName('historico_entradas');
    app.save(estoque);
  }
});
