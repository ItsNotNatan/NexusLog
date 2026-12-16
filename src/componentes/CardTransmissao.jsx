import { Hash, PenTool, Package, Settings, Factory, Folder } from 'lucide-react'
import { getTheme } from '../utils/formatadores.js'

const STAGES_MAP = [
  { key: 'Engenharia', label: 'Engenharia', icon: PenTool },
  { key: 'Comerciais', label: 'Comerciais', icon: Package },
  { key: 'Construtivos', label: 'Construtivos', icon: Settings },
  { key: 'Manufatura', label: 'Manufatura', icon: Factory }
]

function getLegendStatus(status) {
  switch (status) {
    case 'On delayed':
      return 'Vermelho: Não realizado e Previsto > Planejado'
    case 'Complete late':
      return 'Verde claro: Realizado > Planejado'
    case 'Complete':
      return 'Verde escuro: Realizado <= Planejado'
    case 'Ongoing':
      return 'Amarelo: Previsto <= Hoje + 7 dias'
    default:
      return 'Sem informação suficiente para classificar'
  }
}

export default function CardTransmissao({ card, onSelect, index = 0 }) {
  return (
    <article
      className="card transmission-card"
      style={{ animationDelay: `${Math.min(index * 40, 480)}ms` }}
    >
      <div className="transmission-card-heading">
        <span
          className="transmission-card-kind"
          title={card.virtual ? 'Agrupamento virtual por operação' : 'Transmissão'}
        >
          <Folder size={15} />
        </span>
        <h3 className="card-title transmission-title" title={card.id || '-'}>{card.id || '-'}</h3>
      </div>

      <div className="transmission-card-quantity-row">
        <span className="card-tag card-tag-quantity transmission-card-quantity">
          <Hash className="icon-inline" /> Qtd: {card.qtd || 1}
        </span>
      </div>

      <p className="card-desc">
        <strong>Descrição:</strong> {card.descricao || '-'}
      </p>

      <div className="card-stages" aria-label="Status das classes">
        {STAGES_MAP.map(({ key, label, icon: StageIcon }) => {
          const theme = getTheme(card.stages?.[key])
          const StatusIcon = theme.Icon
          const tooltip = `Status: ${getLegendStatus(card.stages?.[key])}\nClique para ver detalhes de ${label}.`

          return (
            <button
              key={key}
              type="button"
              className={`stage-box ${theme.c}`}
              onClick={() => onSelect?.({ ...card, _initialTab: key })}
              aria-label={`${label}. ${tooltip.replace('\n', '. ')}`}
              data-tooltip={tooltip}
            >
              <span className="stage-content">
                <span className="stage-title">{label}</span>
                <span className="stage-icons" aria-hidden="true">
                  <StageIcon className="stage-department-icon" />
                  <StatusIcon className="stage-status-icon" />
                </span>
              </span>
            </button>
          )
        })}
      </div>
    </article>
  )
}
