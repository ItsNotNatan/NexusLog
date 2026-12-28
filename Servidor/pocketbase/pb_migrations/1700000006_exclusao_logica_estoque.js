/// <reference path="../pb_data/types.d.ts" />

// Exclusao logica do estoque + trilha de auditoria independente.
migrate((app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (!estoque) throw new Error('Coleção estoque não encontrada.');

  const camposEstoque = [
    { name: 'excluido', type: 'bool' },
    { name: 'excluido_em', type: 'date' },
    { name: 'excluido_por_id', type: 'text', max: 50 },
    { name: 'excluido_por_nome', type: 'text', max: 255 },
    { name: 'excluido_por_email', type: 'text', max: 255 },
  ];

  for (const definicao of camposEstoque) {
    if (!estoque.fields.getByName(definicao.name)) {
      estoque.fields.add(new Field(definicao));
    }
  }
  app.save(estoque);

  const existente = (() => {
    try { return app.findCollectionByNameOrId('historico_exclusoes_estoque'); }
    catch (_) { return null; }
  })();
  if (existente) return;

  const historico = new Collection({
    type: 'base',
    name: 'historico_exclusoes_estoque',
    fields: [
      new Field({ type: 'text', name: 'estoque_id', required: true, max: 50 }),
      new Field({ type: 'text', name: 'usuario_id', required: true, max: 50 }),
      new Field({ type: 'text', name: 'usuario_nome', required: true, max: 255 }),
      new Field({ type: 'text', name: 'usuario_email', max: 255 }),
      new Field({ type: 'text', name: 'usuario_cargo', max: 50 }),
      new Field({ type: 'text', name: 'status', required: true, max: 30 }),
      new Field({ type: 'date', name: 'data_exclusao' }),
      new Field({ type: 'json', name: 'dados_item', maxSize: 2000000 }),
      new Field({ type: 'text', name: 'erro', max: 1000 }),
      new Field({ type: 'autodate', name: 'created_at', onCreate: true, onUpdate: false }),
    ],
    indexes: [
      'CREATE INDEX `idx_historico_exclusoes_estoque` ON `historico_exclusoes_estoque` (`estoque_id`)',
      'CREATE INDEX `idx_historico_exclusoes_data` ON `historico_exclusoes_estoque` (`created_at`)',
    ],
  });
  app.save(historico);
}, (app) => {
  try { app.delete(app.findCollectionByNameOrId('historico_exclusoes_estoque')); } catch (_) { }

  const estoque = app.findCollectionByNameOrId('estoque');
  if (estoque) {
    for (const nome of ['excluido', 'excluido_em', 'excluido_por_id', 'excluido_por_nome', 'excluido_por_email']) {
      if (estoque.fields.getByName(nome)) estoque.fields.removeByName(nome);
    }
    app.save(estoque);
  }
});
