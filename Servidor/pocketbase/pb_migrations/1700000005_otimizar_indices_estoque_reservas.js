/// <reference path="../pb_data/types.d.ts" />

// Indices complementares para as consultas mais frequentes do NexusLog.
// Sao aditivos: nao removem nem alteram os indices ja existentes.
const INDICES = [
  {
    colecao: 'estoque',
    nome: 'idx_estoque_filial_partnumber',
    sql: 'CREATE INDEX `idx_estoque_filial_partnumber` ON `estoque` (`filial_id`, `part_number`)',
  },
  {
    colecao: 'solicitacoes',
    nome: 'idx_solicitacoes_reserva_lookup',
    sql: 'CREATE INDEX `idx_solicitacoes_reserva_lookup` ON `solicitacoes` (`filial_origem_id`, `status`, `tipo`, `created_at`)',
  },
];

migrate((app) => {
  for (const definicao of INDICES) {
    const collection = app.findCollectionByNameOrId(definicao.colecao);
    if (!collection) continue;

    const atuais = Array.isArray(collection.indexes) ? collection.indexes : [];
    const jaExiste = atuais.some((indice) => String(indice).includes(definicao.nome));
    if (jaExiste) continue;

    collection.indexes = [...atuais, definicao.sql];
    app.save(collection);
  }
}, (app) => {
  for (const definicao of INDICES) {
    const collection = app.findCollectionByNameOrId(definicao.colecao);
    if (!collection) continue;

    const atuais = Array.isArray(collection.indexes) ? collection.indexes : [];
    const restantes = atuais.filter((indice) => !String(indice).includes(definicao.nome));
    if (restantes.length === atuais.length) continue;

    collection.indexes = restantes;
    app.save(collection);
  }
});
