import React, { useEffect, useState } from 'react';
import { CalendarDays, Filter, Trash2, X } from 'lucide-react';

export default function FiltroMesAproveitamentoModal({
  aberto,
  mesSelecionado,
  onClose,
  onAplicar
}) {
  const [mesTemporario, setMesTemporario] = useState(mesSelecionado || '');

  useEffect(() => {
    if (aberto) setMesTemporario(mesSelecionado || '');
  }, [aberto, mesSelecionado]);

  if (!aberto) return null;

  const limpar = () => {
    setMesTemporario('');
    onAplicar('');
  };

  const aplicar = () => onAplicar(mesTemporario);

  return (
    <div className="aprov-modal-overlay" role="presentation" onMouseDown={(evento) => {
      if (evento.target === evento.currentTarget) onClose();
    }}>
      <div className="aprov-modal-conteudo" role="dialog" aria-modal="true" aria-labelledby="aprov-modal-titulo">
        <div className="aprov-modal-cabecalho">
          <h2 id="aprov-modal-titulo">
            <Filter size={20} color="#2563eb" /> Filtro por mês
          </h2>
          <button type="button" onClick={onClose} aria-label="Fechar filtro">
            <X size={20} />
          </button>
        </div>

        <div className="aprov-modal-corpo">
          <p>Selecione o mês de criação da PS que deseja consultar.</p>
          <label htmlFor="aprov-mes-especifico">Mês específico</label>
          <div className="aprov-input-mes-wrapper">
            <CalendarDays size={18} />
            <input
              id="aprov-mes-especifico"
              type="month"
              value={mesTemporario}
              onChange={(evento) => setMesTemporario(evento.target.value)}
            />
          </div>
          <span className="aprov-modal-ajuda">
            Sem mês selecionado, o sistema apresenta todo o histórico disponível.
          </span>
        </div>

        <div className="aprov-modal-acoes">
          <button type="button" className="aprov-modal-limpar" onClick={limpar}>
            <Trash2 size={16} /> Limpar filtro
          </button>
          <div>
            <button type="button" className="aprov-modal-cancelar" onClick={onClose}>
              Cancelar
            </button>
            <button type="button" className="aprov-modal-aplicar" onClick={aplicar}>
              Aplicar filtro
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
