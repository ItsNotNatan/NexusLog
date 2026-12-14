# SupplyChainTracker — pacote completo atualizado

Este ZIP contém a estrutura completa do projeto reconstruída a partir da exportação mais recente enviada nesta conversa, com as correções integradas.

## Alterações incluídas

1. **Projeto:** o campo exibido como Projeto prioriza `Cliente` no Follow-up Construtivos; o WBS continua separado como identificador técnico.
2. **Linha e OP:** o processamento distingue uma coluna exclusiva de Linha de uma coluna combinada `Linha / OP`. Quando existe somente `Linha / OP`, o valor é tratado como Operação, sem inventar uma Linha.
3. **Sourcing Plan:** o processamento tenta ler Cliente/Customer, Linha e Operação/OP de colunas próprias e complementa os cartões relacionados pela transmissão quando há ID.
4. **Área do Administrador:** inclui o botão **Apagar Monitoramento**. Ele limpa os dados carregados na Visualização, filtros e seleções, preservando as planilhas/tabelas importadas na Área do Administrador.
5. A ação já existente **Limpar base local** continua separada e apaga as tabelas armazenadas no IndexedDB do Administrador, após confirmação.

## Como instalar

1. Faça uma cópia de segurança da pasta atual do projeto.
2. Extraia o ZIP.
3. Abra a pasta `itsnotnatan-supplychaintracker` no VS Code.
4. Execute `npm install` (caso ainda não tenha as dependências instaladas).
5. Execute `npm run dev`.

O `package.json` foi preservado da exportação enviada.

## Importante sobre os arquivos de origem

- As planilhas Excel não estão dentro deste ZIP. Elas continuam sendo importadas pela Área do Administrador.
- A exportação original não continha a imagem oficial `logo-comau.png`; continha apenas `src/assets/COLOCAR-LOGO-AQUI.txt`. Portanto, a imagem da logo deverá ser mantida/colocada pelo usuário se já existir na pasta do projeto original.
- A planilha Sourcing Plan real também não estava anexada à exportação do código. A lógica de leitura foi ajustada por cabeçalhos, mas a confirmação definitiva dos nomes/posições das colunas depende dessa planilha.

## Verificações realizadas nesta montagem

- Estrutura de diretórios e arquivos restaurada a partir da exportação mais recente.
- `App.jsx`, `BancoDeDados.jsx` e `processamento.js` substituídos pelas versões atualizadas.
- Verificação sintática será descrita no retorno; build completo só será considerado aprovado se `npm run build` for concluído com sucesso.
