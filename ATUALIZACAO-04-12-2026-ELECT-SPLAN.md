# Atualização — 04/12/2026 — Importação da ELECT.SPLAN

## Origem dos dados do Monitoramento

A integração atual do Monitoramento utiliza exclusivamente a aba `ELECT.SPLAN` dos arquivos BRB importados pela Área do Administrador.

- Projeto: nome do arquivo importado, sem a extensão.
- Linha e Operação: extraídas do código da coluna C (`OP.`).
- Transmissão: coluna M (`TRANSM. DE DESENHOS E PROTOCOLOS`).
- Cabeçalho da aba: linha 11; os dados começam na linha 12.
- A aba `MECH.SPLAN` e os arquivos de Follow-up não são enviados ao processamento nesta etapa.

## Separação da coluna OP.

O parser preserva o conteúdo original da operação e os zeros à esquerda. Exemplos:

| Valor na coluna C | Linha | Operação |
|---|---|---|
| `SCA 010` | `SCA` | `010` |
| `SCA-010` | `SCA` | `010` |
| `SCA010` | `SCA` | `010` |
| `P01_A_CB_CELL` | `P01` | `A_CB_CELL` |
| `P01_OP.130` | `P01` | `OP.130` |
| `P01_OP.150_340` | `P01` | `OP.150_340` |
| `P015_OP027` | `P015` | `OP027` |
| `P1-LONGARINAS/TUNNEL/ASSOALHO` | `P1` | `LONGARINAS/TUNNEL/ASSOALHO` |
| `P04-TETO` | `P04` | `TETO` |
| `OP420/425` | `-` | `OP420/425` |
| `ST 030` | `-` | `ST 030` |
| `P5` | `-` | `P5` |

## Armazenamento por projeto

A chave de cada tabela importada inclui o nome do arquivo. Assim, arquivos de projetos diferentes ficam armazenados separadamente. Ao importar novamente um arquivo com o mesmo nome, suas tabelas anteriores são substituídas, sem remover as de outros projetos. Também é removida a classificação antiga do mesmo arquivo, caso ele tenha sido importado anteriormente como Engenharia.

## Testes realizados

- Parser validado com os exemplos de códigos descritos acima.
- Integração validada para aceitar somente `sourceKey = sourcing` e `sheetName = ELECT.SPLAN`.
- Processamento executado sobre as linhas da aba `ELECT.SPLAN` do arquivo de exemplo: gerou 311 cartões, sendo 305 com identificador de transmissão e 6 sem transmissão individual.
- O nome do projeto no teste foi obtido do nome do arquivo, sem a extensão.
- A compilação completa do Vite não foi executada porque a instalação de dependências não terminou neste ambiente. Execute `npm install` e `npm run build` localmente para a validação final.

> O Excel de exemplo usado nos testes não está incluído neste pacote. O sistema continua dependendo dos arquivos importados pelo usuário na Área do Administrador.
