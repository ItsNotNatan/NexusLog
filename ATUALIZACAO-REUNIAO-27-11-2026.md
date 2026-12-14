# Supply Chain Tracker — atualização da reunião de 27/11/2026

## O que foi atualizado

### Painel e navegação
- Mantida a central de operações, com acesso ao Painel de Monitoramento e à Área do Administrador.
- O painel usa fundo branco e filtros compactos.
- Os indicadores de status mostram ícone e número; a descrição fica no tooltip.
- Removido o contador textual de resultados encontrado abaixo dos filtros.
- Ícones diferentes para Projeto, Linha, Operação e Transmissão.
- A hierarquia inicia expandida e permite recolher/expandir cada nível.
- Cards organizados em três colunas em telas largas, duas em telas intermediárias e uma em telas pequenas.
- Nome completo da transmissão preservado no card.
- Listagem incremental de 50 transmissões por vez para evitar renderizar milhares de cards de uma só vez.
- Filtros de Projeto, Linha e Operação são multisseleção e recalculam as opções considerando os demais filtros e a palavra-chave.
- Botão para limpar todos os filtros.

### Modal e etapas
- Busca global dos materiais mantida no cabeçalho do modal.
- Indicadores das quatro etapas permanecem no cabeçalho enquanto o conteúdo rola.
- Legenda vermelha renomeada para “Não realizado”.
- Legenda amarela usa “Previsto ≤ Hoje + 7 dias”.
- Cinza continua sendo um estado válido, mas não aparece na legenda.
- Removida a mensagem genérica de que datas de Engenharia não estão disponíveis.
- Engenharia não recebe um status geral; a indicação permanece por entregável.
- Tabelas de Engenharia compactadas para reduzir a necessidade de rolagem horizontal em telas largas.
- Dados de Manufatura apresentados em duas colunas, com Estratégia e Local de montagem em destaque.

### Tratamento das fontes Excel
O importador reconhece as seguintes abas dos arquivos recebidos:

- **Novo - Follow-up Construtivos.xlsx**: `Follow up` e `Saturação`. A aba de backup é ignorada.
- **FOLLOW UP COMERCIAIS.xlsx**: usa a fotografia mais recente da aba `Follow Up_SAP` (por exemplo, `26.11`), sem concatenar versões históricas.
- **BRBCBBB42 - MBENZ - MBB NCP MAIN LINE.xlsx**: reconhece `ELECT.SPLAN` e `MECH.SPLAN` separadamente.
- **PCP MANUFACTURING.xlsx**: usa `CONTROLE BORDOMAQUINA` como fonte transacional e `TRANSMISSÕES EM PLANEJAMENTO` como complemento.

O importador preserva hyperlinks HTTP(S) quando eles estão gravados como hyperlinks nas células do Excel.

### Identificadores e cruzamento conservador
- Cartões de transmissão usam uma chave normalizada independente do nome visual.
- Materiais sem transmissão individual podem ser agrupados como **MATERIAIS DA OPERAÇÃO** quando a linha de origem tiver Projeto, Linha e Operação preenchidos.
- O cartão virtual tem uma identidade interna composta por Projeto + Linha + Operação; o nome visual comum não é usado como chave.
- O Follow-up Comercial não possui um identificador de transmissão por linha. Por isso, seus campos complementares só enriquecem um material quando há correspondência exata de OC + referência, ou uma referência única na base importada.
- Linhas de Engenharia só são associadas a um cartão quando o campo de transmissão contém exatamente o ID de uma transmissão já identificada. Não se deduz a transmissão pelo nome do projeto ou apenas pelo código da OP.
- Datas e locais da aba de PCP são tratados como dados de Manufatura; a data simples de entrega não é tratada como data realizada sem que a fonte indique isso.

## Pendências de dados conhecidas

1. **Sourcing Plan**: a pasta do Google Drive não foi baixada e não está incluída nesta entrega. Ela ainda é necessária para importar a base de materiais e para criar os agrupamentos virtuais com os campos separados de Projeto, Linha e Operação. O link de pasta informado foi mantido como referência no histórico da conversa, mas o conteúdo privado da pasta não foi acessado.
2. **Linha produtiva**: a aba `Follow up` dos Construtivos contém a coluna `Linha / OP`, cujos valores observados são códigos de operação (por exemplo, `PA015_TDM_064_R01`), e não uma coluna independente de Linha. O código mantém esse valor no nível Operação e não inventa uma Linha. A dimensão Linha depende da fonte que a informe separadamente.
3. **Engenharia**: no arquivo recebido, `TRANSM. DE DESENHOS E PROTOCOLOS` contém identificadores de pacote/código que não equivalem necessariamente ao ID de transmissão. Por segurança, esses registros não são vinculados automaticamente quando não há correspondência exata. Os entregáveis continuam visíveis no modal, mas podem permanecer sem dados até que exista uma chave confiável.
4. **Logotipo oficial**: `logo-comau.png` não veio no pacote-base. Para evitar erro de compilação, foi usado um wordmark tipográfico “COMAU” como fallback. O arquivo oficial pode ser colocado em `src/assets/logo-comau.png` e os dois componentes podem voltar a usar a imagem quando ela estiver disponível.

## Como executar

Na pasta do projeto:

```bash
npm install
npm run dev
```

Para gerar a versão de produção:

```bash
npm run build
```

Depois de abrir a aplicação, carregue os quatro arquivos Excel recebidos. A pasta Sourcing Plan deve ser adicionada quando o conteúdo puder ser exportado do Drive.

## Validação desta entrega

- Verificação sintática dos arquivos `.js` e `.jsx`: sem diagnósticos.
- Verificação de imports locais: sem caminhos locais ausentes.
- Teste sintético de processamento: cartões reais, cartões planejados e cartão virtual foram criados como esperado.
- Teste de amostra real das planilhas de Construtivos e PCP: 204 cartões foram processados sem erro, com operações, datas e locais de montagem reconhecidos.
- **Build Vite não executado**: as dependências do projeto não estavam instaladas neste ambiente e a tentativa de instalação não terminou. Portanto, não afirmo que `npm run build` foi aprovado; execute os comandos acima após instalar as dependências.

> Os arquivos Excel não são copiados para este ZIP. Eles permanecem como fontes externas e devem ser carregados pela interface, evitando duplicar dados de negócio dentro do pacote de código.


## Complemento — reunião de 01/12/2026

- Logotipo COMAU: o cabeçalho e a página inicial agora priorizam `/logo-comau.png` caso o arquivo original seja fornecido; na ausência, usam o SVG de fallback incluído em `public/logo-comau.svg`.
- Indicadores coloridos foram movidos para junto do botão Página inicial e permanecem clicáveis para filtrar o monitoramento. As dicas ao passar o mouse usam os textos definidos pelo Felipe.
- Caixas de Engenharia, Comerciais, Construtivos e Manufatura agora recebem a cor de status, com texto e ícones alinhados no centro e dica em duas linhas.
- A legenda foi corrigida para `Vermelho: Não realizado e Previsto > Planejado`; `Realizado vazio` deixa de ser usado como rótulo.
- Os campos sem conteúdo são exibidos como `-`; `S. André` é normalizado para `Santo André`.
- ID e descrição da transmissão receberam maior destaque.
- Manufatura passou a exibir `Cronograma de acompanhamento`, com Montagem mecânica, Medição 3D, Bordo-máquina, Inspeção da qualidade e, por último, Entrega do dispositivo. Valores textuais são exibidos como informação, sem serem convertidos em datas.

**Nota do logotipo:** a exportação recebida não continha o PNG original da COMAU; por isso o pacote inclui um SVG provisório e mantém a prioridade para o PNG original, caso você o tenha no projeto local.


### Complemento — Administração simples (reunião de 01/12/2026)

- A Área do Administrador foi simplificada para o fluxo de importação: selecionar os arquivos, conferir as fontes reconhecidas e atualizar o Monitoramento. A navegação detalhada por tabela, linha e coluna foi removida da tela principal.
- Permanecem separadas as ações **Apagar Monitoramento** (preserva as planilhas importadas) e **Limpar base local** (remove as tabelas armazenadas no navegador).
- O status da área administrativa mostra os arquivos carregados para Comerciais, Construtivos, Engenharia, Manufatura e Sourcing Plan.
