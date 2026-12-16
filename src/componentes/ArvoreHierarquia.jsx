
import { PenTool, Package, Settings, Factory } from 'lucide-react'
import { getTheme } from '../utils/formatadores.js'

const STAGES = [
  { key: 'Engenharia', label: 'Engenharia', Icon: PenTool },
  { key: 'Comerciais', label: 'Comerciais', Icon: Package },
  { key: 'Construtivos', label: 'Construtivos', Icon: Settings },
  { key: 'Manufatura', label: 'Manufatura', Icon: Factory }
]

export default function ArvoreHierarquia({
  stages = {},
  activeTab,
  onTabChange
}) {
  return (
    <div className="e2e-stepper" aria-label="Etapas do acompanhamento">
      {STAGES.map(({ key, label, Icon }) => {
        const isEngineering = key === 'Engenharia'
        const theme = getTheme(stages[key])
        const active = activeTab === key

        return (
          <button
            key={key}
            type="button"
            className={`step ${
              isEngineering
                ? 'engineering-no-overall-status'
                : theme.c
            } ${active ? 'active' : ''}`}
            onClick={() => onTabChange(key)}
            title={
              isEngineering
                ? 'Engenharia: status individual por entregável'
                : `${label}: ${theme.t}`
            }
            aria-pressed={active}
          >
            <span className="step-icon-wrapper">
              <Icon size={18} strokeWidth={2} />
            </span>

            <span className="step-label">
              {label}
            </span>
          </button>
        )
      })}
    </div>
  )
}
