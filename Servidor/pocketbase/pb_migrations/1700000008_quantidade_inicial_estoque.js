/// <reference path="../pb_data/types.d.ts" />

// Quantidade inicial imutável do registro de estoque.
// Para os registros já existentes, a implantação usa o saldo atual como valor inicial.
migrate((app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (!estoque) throw new Error('Coleção estoque não encontrada.');

  const campoJaExistia = Boolean(estoque.fields.getByName('quantidade_inicial'));
  if (!campoJaExistia) {
    estoque.fields.add(new Field({
      name: 'quantidade_inicial',
      type: 'number',
      min: 0,
      onlyInt: true,
    }));
    app.save(estoque);

    const tamanhoLote = 500;
    for (let offset = 0; ; offset += tamanhoLote) {
      const registros = app.findRecordsByFilter('estoque', '', '+id', tamanhoLote, offset);
      if (!registros.length) break;

      for (const registro of registros) {
        const saldoAtual = Number(registro.get('quantidade_disponivel') || 0);
        registro.set('quantidade_inicial', Number.isFinite(saldoAtual) && saldoAtual >= 0 ? saldoAtual : 0);
        app.save(registro);
      }

      if (registros.length < tamanhoLote) break;
    }
  }
}, (app) => {
  const estoque = app.findCollectionByNameOrId('estoque');
  if (estoque && estoque.fields.getByName('quantidade_inicial')) {
    estoque.fields.removeByName('quantidade_inicial');
    app.save(estoque);
  }
});
