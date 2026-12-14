# SupplyChainTracker — atualizações da reunião de 01/12/2026

## O que foi alterado

### Cabeçalho e indicadores
- Indicadores coloridos colocados ao lado do botão **Página inicial** na tela de Monitoramento.
- Dicas dos cinco indicadores com os textos definidos na conversa.
- Os indicadores continuam clicáveis e filtram as transmissões por status.

### Cards de transmissão
- ID e descrição receberam maior destaque tipográfico.
- As quatro caixas (Engenharia, Comerciais, Construtivos e Manufatura) exibem título e ícones juntos, centralizados.
- As quatro caixas recebem cor de acordo com o status.
- Ao passar o mouse ou focar uma caixa, a dica mostra o status e a instrução para abrir os detalhes.

### Modal e dados
- Espaço acima da legenda reduzido.
- Legenda corrigida para **Vermelho: Não realizado e Previsto > Planejado**; as demais cores permanecem com suas condições.
- Campos vazios ou não mapeados apresentados como `-`.
- Variação abreviada `S. André` apresentada como `Santo André`.
- Manufatura usa o título **Cronograma de acompanhamento** e reúne Montagem mecânica, Medição 3D, Bordo-máquina, Inspeção da qualidade e, por último, Entrega do dispositivo.

### Área do Administrador
- Tela simplificada para importar planilhas, conferir as fontes reconhecidas e atualizar o Monitoramento.
- Mantidas duas ações separadas: **Apagar Monitoramento** (preserva as planilhas importadas) e **Limpar base local** (remove as planilhas armazenadas neste navegador).

## Logotipo COMAU

O PNG original não estava presente na exportação de projeto recebida. O cabeçalho procura primeiro `public/logo-comau.png`; caso não encontre esse arquivo, usa `public/logo-comau.svg` como alternativa. Para usar a imagem original, coloque o PNG original nesse caminho.

## Como executar

Na pasta do projeto:

```bash
npm install
npm run dev
```

## Verificações realizadas

- 20 arquivos JS/JSX analisados: sem diagnósticos de sintaxe.
- Imports relativos locais: sem caminhos ausentes.
- Chaves CSS: 743 de abertura e 743 de fechamento.
- `npm run build`: não concluído neste ambiente porque `vite` não estava instalado (`vite: not found`). A compilação final deve ser executada localmente após `npm install`.

> Os arquivos Excel de origem não estão incluídos neste pacote de código. Eles devem ser importados pela Área do Administrador.
