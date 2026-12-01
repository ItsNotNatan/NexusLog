import React from 'react';
import { Box } from 'lucide-react';

const formatarPreco = (valor) => {
  if (valor === undefined || valor === null || String(valor).trim() === '') return '-';

  let texto = typeof valor === 'number' ? valor : String(valor).trim();
  if (typeof texto === 'string') {
    texto = texto.replace(/[^\d,.-]/g, '');
    if (texto.includes('.') && texto.includes(',')) texto = texto.replace(/\./g, '').replace(',', '.');
    else if (texto.includes(',')) texto = texto.replace(',', '.');
  }

  const numero = Number(texto);
  if (!Number.isFinite(numero)) return '-';

  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(numero);
};

export default function TabelaItensAproveitamento({ itens = [] }) {
  if (!itens.length) {
    return (
      <div className="aprov-tabela-vazia">
        <Box size={46} strokeWidth={1.2} />
        <p>Selecione operações à esquerda para visualizar os itens, preços, solicitantes e números das PS.</p>
      </div>
    );
  }

  return (
    <div className="aprov-tabela-scroll">
      <table className="aprov-tabela">
        <thead>
          <tr>
            <th>Part Number</th>
            <th>Descrição</th>
            <th>Qtd</th>
            <th>Referência</th>
            <th>Preço unitário</th>
            <th>Quem pediu</th>
            <th>Número do PS</th>
          </tr>
        </thead>
        <tbody>
          {itens.map((item, indice) => (
            <tr key={`${item.id || item.estoque_id || 'item'}-${item.solicitacao_ps || 'ps'}-${indice}`}>
              <td className="aprov-coluna-partnumber">
                {item.part_number_manual || item.part_number || '-'}
              </td>
              <td>{item.descricao_manual || item.descricao || '-'}</td>
              <td className="aprov-coluna-qtd">
                {item.quantidade_solicitada ?? '-'}{' '}
                <span className="aprov-unidade">{item.unidade_medida_manual || 'Unid'}</span>
              </td>
              <td>{item.referencia || '-'}</td>
              <td className="aprov-coluna-preco">{formatarPreco(item.valor_unitario_manual)}</td>
              <td>{item.solicitante || 'Não informado'}</td>
              <td className="aprov-coluna-ps">{item.solicitacao_ps || '-'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
