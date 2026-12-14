
import { useEffect, useMemo, useState } from 'react'
import {
  X, Hash, PenTool, Package, Settings, Factory,
  ChevronsLeft, ChevronLeft, ChevronRight, ChevronsRight, Search, Link2
} from 'lucide-react'
import { getTheme, formatDate } from '../utils/formatadores.js'
import ArvoreHierarquia from './ArvoreHierarquia.jsx'
import { getMaterialScheduleStatus, getMilestoneScheduleStatus } from '../utils/statusCronograma.js'

const MATERIAL_MILESTONES = [
  { key: 'liberacao', label: 'Liberação de eng.' },
  { key: 'insercaoTarefa', label: 'Aprovação do PM' },
  { key: 'requisicao', label: 'Requisição' },
  { key: 'pedido', label: 'Pedido' },
  { key: 'entregaComau', label: 'Entrega na COMAU' },
  { key: 'criacaoPS', label: 'Criação do P&S' },
  { key: 'entregaUsuario', label: 'Entrega ao usuário' }
]

const ENGINEERING_MILESTONES = {
  mecanica: [
    { key: 'desenho3D', label: 'Desenho 3D' },
    { key: 'desenho2D', label: 'Desenho 2D' },
    { key: 'listaMateriaisMecanicos', label: 'Lista de materiais mecânicos' }
  ],
  controls: [
    { key: 'projetoEletrico', label: 'Projeto elétrico' },
    { key: 'listaMateriaisControls', label: 'Lista de materiais de controls' },
    { key: 'topografico', label: 'Topográfico' },
    { key: 'listaIdentificacoes', label: 'Lista de identificações' },
    { key: 'layoutCalhas', label: 'Layout de calhas' }
  ]
}

const PAGE_SIZE_OPTIONS = [3, 6, 9, 12, 24]

function normalizeFilter(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

export default function ModalDetalhes({ card, onClose }) {
  // A etapa inicial vem do indicador clicado no cartão.
  // Engenharia é apenas o fallback para chamadas sem etapa informada.
  const [activeTab, setActiveTab] = useState(
    card?._initialTab || 'Engenharia'
  )

  const [materialSearch, setMaterialSearch] = useState('')

  useEffect(() => {
    const handleKeyDown = event => {
      if (event.key === 'Escape') onClose()
    }

    document.addEventListener('keydown', handleKeyDown)

    return () => document.removeEventListener('keydown', handleKeyDown)
  }, [onClose])

  // Ao abrir outra transmissão, inicia na etapa que foi clicada.
  useEffect(() => {
    setActiveTab(card?._initialTab || 'Engenharia')
    setMaterialSearch('')
  }, [card?.id, card?._initialTab])

  if (!card) return null

  // Não existe mais a opção "All".
  // Cada condição exibe somente a sua respectiva área.
  const showEngineering = activeTab === 'Engenharia'
  const showCommercial = activeTab === 'Comerciais'
  const showConstructive = activeTab === 'Construtivos'
  const showManufacturing = activeTab === 'Manufatura'

  const materials = card.materiais ?? {
    comerciais: [],
    construtivos: []
  }

  const commercialItems = materials.comerciais ?? []
  const constructiveItems = materials.construtivos ?? []
  const unclassifiedItems = materials.naoClassificados ?? []

  return (
    <div
      className="modal-overlay active"
      onClick={event => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="modal-content">
        <div className="modal-header">
          <div className="modal-header-info">
            <div className="modal-header-main">
              <div className="modal-heading-copy">
                <h2 className="modal-title">{card.id}</h2>

                <div
                  className="modal-tags modal-tags-inline"
                  aria-label="Identificação da transmissão"
                >
                  <span className="badge-outline">
                    Projeto: {formatInfoValue(card.projeto)}
                  </span>

                  <span className="badge-outline">
                    Linha: {formatInfoValue(card.linha)}
                  </span>

                  <span className="badge-outline">
                    Operação: {formatInfoValue(card.operacao)}
                  </span>

                  <span className="badge-outline">
                    <Hash className="icon-sm" /> Qtd: {card.qtd ?? 1}
                  </span>
                </div>

                <p className="modal-description">
                  <strong>Descrição:</strong> {formatInfoValue(card.descricao)}
                </p>
              </div>

              <ArvoreHierarquia
                stages={card.stages}
                activeTab={activeTab}
                onTabChange={setActiveTab}
              />

              <button
                className="modal-close"
                onClick={onClose}
                aria-label="Fechar detalhes"
              >
                <X className="icon-md" />
              </button>
            </div>

            <div className="modal-header-tools">
              {(showCommercial || showConstructive) && (
                <MaterialGlobalSearch
                  value={materialSearch}
                  onChange={setMaterialSearch}
                />
              )}
            </div>
          </div>
        </div>

        <div className="modal-body">
          <StatusLegend />

          <div className="details-grid">

            {/* ENGENHARIA: somente esta seção aparece quando selecionada. */}
            {showEngineering && (
              <section className="detail-section full-width">
                <SectionTitle
                  icon={PenTool}
                  title="Engenharia"
                  showStatus={false}
                />

                <div className="engineering-subgrid">
                  <EngineeringSubsection title="Mecânica">
                    <EngineeringScheduleTable
                      deliverables={card.engenharia?.mecanica}
                      milestones={ENGINEERING_MILESTONES.mecanica}
                    />
                  </EngineeringSubsection>

                  <EngineeringSubsection title="Controls">
                    <EngineeringScheduleTable
                      deliverables={card.engenharia?.controls}
                      milestones={ENGINEERING_MILESTONES.controls}
                    />
                  </EngineeringSubsection>
                </div>
              </section>
            )}

            {/* COMERCIAIS: somente esta seção aparece quando selecionada. */}
            {showCommercial && (
              <section className="detail-section material-detail-section full-width">
                <SectionTitle
                  icon={Package}
                  title="Comerciais"
                  status={card.stages?.Comerciais}
                />

                {commercialItems.length > 0 ? (
                  <MaterialListExplorer
                    items={commercialItems}
                    category="commercial"
                    searchTerm={materialSearch}
                  />
                ) : (
                  <EmptyMessage>
                    Nenhum item comercial associado a esta transmissão.
                  </EmptyMessage>
                )}
              </section>
            )}

            {/* CONSTRUTIVOS: somente esta seção aparece quando selecionada. */}
            {showConstructive && (
              <section className="detail-section material-detail-section full-width">
                <SectionTitle
                  icon={Settings}
                  title="Construtivos"
                  status={card.stages?.Construtivos}
                />

                {constructiveItems.length > 0 ? (
                  <MaterialListExplorer
                    items={constructiveItems}
                    category="constructive"
                    searchTerm={materialSearch}
                  />
                ) : (
                  <EmptyMessage>
                    Nenhum item construtivo associado a esta transmissão.
                  </EmptyMessage>
                )}

                {card.construtivo?.obs && (
                  <div className="material-observation">
                    <strong>Observações do follow-up:</strong> {card.construtivo.obs}
                  </div>
                )}
              </section>
            )}

            {/*
              Registros cujo tipo na coluna B não pôde ser identificado.
              Eles continuam disponíveis nas abas de materiais, sem serem
              classificados artificialmente como Comerciais ou Construtivos.
            */}
            {(showCommercial || showConstructive) && unclassifiedItems.length > 0 && (
              <section className="detail-section material-detail-section full-width">
                <SectionTitle
                  icon={Package}
                  title="Itens sem classificação na planilha"
                  showStatus={false}
                />
                <p className="material-unclassified-note">
                  Estes registros foram preservados, mas o conteúdo original da coluna B não correspondeu às classes Comercial ou Construtivo.
                </p>
                <MaterialListExplorer
                  items={unclassifiedItems}
                  category="unclassified"
                  searchTerm={materialSearch}
                />
              </section>
            )}

            {/* MANUFATURA: somente esta seção aparece quando selecionada. */}
            {showManufacturing && (
              <section className="detail-section full-width">
                <SectionTitle
                  icon={Factory}
                  title="Manufatura"
                  status={card.stages?.Manufatura}
                />

                <div className="manufacturing-fields">
                  <InfoRow
                    label="Estratégia"
                    value={card.manufatura?.estrategia || 'Não mapeado'}
                  />

                  <InfoRow
                    label="Local de montagem"
                    value={
                      card.manufatura?.localMontagem ||
                      card.construtivo?.localEnt ||
                      'Não mapeado'
                    }
                  />

                </div>

                <ManufacturingScheduleTable
                  card={card}
                />
              </section>
            )}

          </div>
        </div>
      </div>
    </div>
  )
}

function SectionTitle({
  icon: Icon,
  title,
  status,
  showStatus = true
}) {
  const theme = getTheme(status)
  const StatusIcon = theme.Icon

  return (
    <h3 className="detail-section-title">
      <Icon className="icon-sm" />
      <span>{title}</span>

      {showStatus && (
        <span
          className={`section-status ${theme.c}`}
          title={`Status: ${theme.t}`}
          aria-label={`Status: ${theme.t}`}
        >
          <StatusIcon className="icon-sm" />
        </span>
      )}
    </h3>
  )
}

function EngineeringSubsection({ title, children }) {
  return (
    <div className="engineering-subsection">
      <div className="engineering-subsection-title">
        <span>{title}</span>
      </div>

      {children}
    </div>
  )
}

function EngineeringScheduleTable({
  deliverables = {},
  milestones = []
}) {
  if (!milestones.length) return null

  return (
    <div className="date-table-block engineering-date-table-block">
      <div className="date-table-heading">
        Cronograma de acompanhamento
      </div>

      <div className="date-table-scroll">
        <table className="date-table engineering-schedule-table">
          <thead>
            <tr>
              <th>Marco</th>
              <th>Planejado</th>
              <th>Previsto</th>
              <th>Realizado</th>
              <th aria-label="Arquivo do entregável">Link</th>
            </tr>
          </thead>

          <tbody>
            {milestones.map(({ key, label }) => {
              const deliverable = deliverables?.[key] || {}
              const dates = deliverable.datas || {}
              const status = getMilestoneScheduleStatus(dates)

              const safeLinks = Array.from(new Set([
                ...(Array.isArray(deliverable.links) ? deliverable.links : []),
                deliverable.link
              ].map(value => String(value || '').trim())
                .filter(value => /^https?:\/\//i.test(value))))

              return (
                <tr key={key}>
                  <th scope="row">
                    <span className="date-milestone-label engineering-deliverable-label">
                      <span
                        className={`milestone-status-dot ${status.code}`}
                        title={status.label}
                        aria-label={status.label}
                      />

                      <span className="engineering-deliverable-copy">
                        <span>{label}</span>

                        {deliverable.valor &&
                          deliverable.valor !== 'Não mapeado' &&
                          deliverable.valor !== '-' && (
                            <small>{deliverable.valor}</small>
                          )}
                      </span>
                    </span>
                  </th>

                  <td>{formatDate(dates.planejado)}</td>
                  <td>{formatDate(dates.previsto)}</td>
                  <td>{formatDate(dates.realizado)}</td>

                  <td className="engineering-link-cell">
                    {safeLinks.map((url, linkIndex) => (
                      <a
                        key={`${key}-link-${linkIndex}`}
                        className="engineering-deliverable-link"
                        href={url}
                        target="_blank"
                        rel="noopener noreferrer"
                        aria-label={`Abrir link ${linkIndex + 1} de ${label}`}
                        title={`Abrir link ${linkIndex + 1} de ${label}`}
                      >
                        <Link2 size={15} />
                      </a>
                    ))}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function StatusLegend() {
  const items = [
    {
      code: 'delayed',
      label: 'Vermelho',
      description: 'Não realizado e Previsto > Planejado'
    },
    {
      code: 'late-complete',
      label: 'Verde claro',
      description: 'Realizado > Planejado'
    },
    {
      code: 'complete',
      label: 'Verde escuro',
      description: 'Realizado <= Planejado'
    },
    {
      code: 'attention',
      label: 'Amarelo',
      description: 'Previsto <= Hoje + 7 dias'
    }
  ]

  return (
    <aside
      className="schedule-status-legend"
      aria-label="Legenda dos semáforos"
    >
      <strong className="schedule-status-legend-title">
        Legenda
      </strong>

      <div className="schedule-status-legend-items">
        {items.map(item => (
          <span
            className="schedule-status-legend-item"
            key={item.code}
            title={item.description}
          >
            <span
              className={`schedule-status-legend-dot ${item.code}`}
              aria-hidden="true"
            />

            <span>
              <strong>{item.label}:</strong> {item.description}
            </span>
          </span>
        ))}
      </div>
    </aside>
  )
}

function MaterialGlobalSearch({ value, onChange }) {
  return (
    <div className="material-global-search">
      <label className="material-global-search-field">
        <Search size={17} aria-hidden="true" />

        <input
          type="search"
          value={value}
          onChange={event => onChange(event.target.value)}
          placeholder="Pesquisar em todos os materiais..."
          aria-label="Pesquisar em todos os materiais"
        />

        {value && (
          <button
            type="button"
            onClick={() => onChange('')}
            aria-label="Limpar pesquisa"
          >
            <X size={16} />
          </button>
        )}
      </label>
    </div>
  )
}

function collectSearchableValues(value, output = []) {
  if (value === null || value === undefined) return output

  if (Array.isArray(value)) {
    value.forEach(item =>
      collectSearchableValues(item, output)
    )

    return output
  }

  if (typeof value === 'object') {
    Object.entries(value).forEach(([key, nestedValue]) => {
      output.push(key)
      collectSearchableValues(nestedValue, output)
    })

    return output
  }

  output.push(String(value))
  return output
}

function MaterialListExplorer({ items, category, searchTerm }) {
  const [pageSize, setPageSize] = useState(9)
  const [page, setPage] = useState(1)

  const filteredItems = useMemo(() => {
    const normalizedTerm = normalizeFilter(searchTerm)

    if (!normalizedTerm) return items

    return items.filter(item => {
      const searchableText = normalizeFilter(
        collectSearchableValues(item).join(' ')
      )

      return searchableText.includes(normalizedTerm)
    })
  }, [items, searchTerm])

  const totalPages = Math.max(
    1,
    Math.ceil(filteredItems.length / pageSize)
  )

  const safePage = Math.min(page, totalPages)
  const startIndex = (safePage - 1) * pageSize

  const visibleItems = filteredItems.slice(
    startIndex,
    startIndex + pageSize
  )

  const firstVisible = filteredItems.length
    ? startIndex + 1
    : 0

  const lastVisible = Math.min(
    startIndex + pageSize,
    filteredItems.length
  )

  useEffect(() => {
    setPage(1)
  }, [searchTerm, pageSize, items])

  const pageStart = Math.max(
    1,
    Math.min(safePage - 2, totalPages - 4)
  )

  const pageEnd = Math.min(totalPages, pageStart + 4)

  const pageNumbers = Array.from(
    { length: pageEnd - pageStart + 1 },
    (_, index) => pageStart + index
  )

  return (
    <div className="material-list-browser">
      <div className="material-list-summary">
        <span>
          {filteredItems.length}{' '}
          {filteredItems.length === 1
            ? 'material encontrado'
            : 'materiais encontrados'}

          {searchTerm ? ' nesta pesquisa' : ''}
        </span>

        <label>
          Itens por página

          <select
            value={pageSize}
            onChange={event =>
              setPageSize(Number(event.target.value))
            }
          >
            {PAGE_SIZE_OPTIONS.map(size => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </label>
      </div>

      {visibleItems.length > 0 ? (
        <div className="material-list">
          {visibleItems.map((item, index) => (
            <MaterialCard
              key={item.id || `${item.referencia}-${startIndex + index}`}
              item={item}
              category={category}
            />
          ))}
        </div>
      ) : (
        <EmptyMessage>
          {items.length === 0
            ? `Nenhum material ${
                category === 'commercial' ? 'comercial' : 'construtivo'
              } associado a esta transmissão.`
            : 'Nenhum material corresponde à palavra-chave pesquisada.'}
        </EmptyMessage>
      )}

      {filteredItems.length > 0 && totalPages > 1 && (
        <nav
          className="material-pagination"
          aria-label="Paginação dos materiais"
        >
          <span className="material-pagination-range">
            Exibindo {firstVisible}–{lastVisible} de {filteredItems.length}
          </span>

          <div className="material-pagination-buttons">
            <button
              type="button"
              onClick={() => setPage(1)}
              disabled={safePage === 1}
              aria-label="Primeira página"
              title="Primeira página"
            >
              <ChevronsLeft size={15} />
            </button>

            <button
              type="button"
              onClick={() =>
                setPage(current => Math.max(1, current - 1))
              }
              disabled={safePage === 1}
              aria-label="Página anterior"
              title="Página anterior"
            >
              <ChevronLeft size={15} />
            </button>

            {pageNumbers.map(pageNumber => (
              <button
                type="button"
                key={pageNumber}
                className={safePage === pageNumber ? 'active' : ''}
                onClick={() => setPage(pageNumber)}
                aria-current={
                  safePage === pageNumber ? 'page' : undefined
                }
              >
                {pageNumber}
              </button>
            ))}

            <button
              type="button"
              onClick={() =>
                setPage(current => Math.min(totalPages, current + 1))
              }
              disabled={safePage === totalPages}
              aria-label="Próxima página"
              title="Próxima página"
            >
              <ChevronRight size={15} />
            </button>

            <button
              type="button"
              onClick={() => setPage(totalPages)}
              disabled={safePage === totalPages}
              aria-label="Última página"
              title="Última página"
            >
              <ChevronsRight size={15} />
            </button>
          </div>
        </nav>
      )}
    </div>
  )
}

function MaterialCard({ item, category }) {
  const isCommercial = category === 'commercial'
  const isConstructive = category === 'constructive'

  // O campo identifica o fabricante também nos materiais construtivos.
  // Prioriza o fabricante lido da linha original do BRB (coluna H); o
  // fornecedor do Follow-up fica apenas como alternativa quando não houver.
  const manufacturerLabel = 'Fabricante'
  const manufacturerValue = item.fabricante || item.fornecedor

  const combinedDates = {
    ...(item.datas || {}),
    ...(item.datasComplementares || {})
  }

  const overallStatus = getMaterialScheduleStatus(
    item,
    MATERIAL_MILESTONES.map(milestone => milestone.key)
  )

  return (
    <article
      className={`material-card ${
        isCommercial ? 'material-commercial' : isConstructive ? 'material-constructive' : 'material-unclassified'
      } material-schedule-${overallStatus.code}`}
    >
      <div className="material-card-heading">
        <div>
          <div className="material-type-label">
            {isCommercial
              ? 'Material comercial'
              : isConstructive
                ? 'Material construtivo'
                : `Não classificado · Tipo original: ${item.tipoOriginal || 'vazio'}`}
          </div>

          <h4
            className="material-description"
            title={formatInfoValue(item.descricao)}
          >
            {formatInfoValue(item.descricao)}
          </h4>
        </div>

        <div className="material-card-heading-status">
          <span
            className={`material-overall-status-dot ${overallStatus.code}`}
            title={overallStatus.label}
            aria-label={overallStatus.label}
          />

          {item.tag && (
            <span className="anticipation-tag">
              {item.tag}
            </span>
          )}
        </div>
      </div>

      <div className="material-fields">
        <InfoRow label="Referência" value={item.referencia || '—'} />
        <InfoRow
          label={manufacturerLabel}
          value={manufacturerValue || 'Não informado'}
        />
        <InfoRow label="Qtd" value={item.qtd ?? '—'} />
        <InfoRow
          label="Status da liberação"
          value={item.statusLiberacao || 'Não informado'}
          badge
        />
        <InfoRow label="Nº da RC" value={item.rc || 'Não informado'} />
        <InfoRow label="Nº da PO" value={item.po || 'Não informado'} />
        {item.transmissaoInformada && (
          <InfoRow label="Transmissão informada (col. M)" value={item.transmissaoInformada} />
        )}
      </div>

      {Array.isArray(item.origem?.dadosOriginais) && (
        <details className="material-source-details">
          <summary>
            Conferir linha original · {item.origem.aba || 'Aba não informada'} · linha {item.origem.linhaExcel ?? '-'}
          </summary>
          <div className="material-source-grid">
            {item.origem.dadosOriginais.map((value, index) => {
              if (value === null || value === undefined || formatOriginalCell(value).trim() === '') return null
              return (
                <div className="material-source-cell" key={`${index}-${item.id}`}>
                  <strong>
                    {excelColumnLabel(index + Number(item.origem.colunaInicial || 0))} · {String(item.origem.cabecalhos?.[index] || 'Sem cabeçalho')}
                  </strong>
                  <span>{formatOriginalCell(value)}</span>
                </div>
              )
            })}
          </div>
          {item.origem.arquivo && (
            <small className="material-source-file">Arquivo: {item.origem.arquivo}</small>
          )}
        </details>
      )}

      <DateTable
        title="Cronograma de acompanhamento"
        dates={combinedDates}
        milestones={MATERIAL_MILESTONES}
      />
    </article>
  )
}

function formatOriginalCell(value) {
  if (value === null || value === undefined) return ''
  if (typeof value === 'object') {
    const displayValue = value.value ?? value.text ?? value.displayValue ?? value.w ?? value.v
    if (displayValue !== undefined && displayValue !== null) return String(displayValue)
    try {
      return JSON.stringify(value)
    } catch {
      return String(value)
    }
  }
  return String(value)
}

function excelColumnLabel(zeroBasedIndex) {
  let value = zeroBasedIndex + 1
  let label = ''
  while (value > 0) {
    const remainder = (value - 1) % 26
    label = String.fromCharCode(65 + remainder) + label
    value = Math.floor((value - 1) / 26)
  }
  return label
}

function ManufacturingScheduleTable({ card }) {
  // Entrega do dispositivo permanece intencionalmente vazia até haver uma
  // fonte confirmada para esse marco.
  const boardMachineDates = card.manufatura?.datasMarcos?.bordoMaquina || {}
  const rows = [
    { key: 'montagemMecanica', label: 'Montagem mecânica', value: card.manufatura?.montagemMecanica },
    { key: 'medicao3D', label: 'Medição 3D', value: card.manufatura?.medicao3D },
    { key: 'bordoMaquina', label: 'Bordo-máquina', value: card.manufatura?.bordoMaquina, dates: boardMachineDates },
    { key: 'inspecaoQualidade', label: 'Inspeção da qualidade', value: card.manufatura?.inspecaoQualidade || card.pcp?.testes },
    { key: 'entregaDispositivo', label: 'Entrega do dispositivo', value: '', dates: {} }
  ]

  return (
    <div className="date-table-block manufacturing-schedule-block">
      <div className="date-table-heading">Cronograma de acompanhamento</div>
      <div className="date-table-scroll">
        <table className="date-table manufacturing-schedule-table">
          <thead>
            <tr>
              <th>Marco</th>
              <th>Planejado</th>
              <th>Previsto</th>
              <th>Realizado</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(row => {
              const dates = row.dates || {}
              return (
                <tr key={row.key}>
                  <th scope="row">{row.label}</th>
                  <td>{formatDate(dates.planejado) || '-'}</td>
                  <td>{formatDate(dates.previsto) || '-'}</td>
                  <td>{formatDate(dates.realizado) || '-'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function DateTable({
  title,
  dates = {},
  milestones,
  compact = false
}) {
  if (!milestones?.length) return null

  return (
    <div className={`date-table-block ${compact ? 'compact' : ''}`}>
      <div className="date-table-heading">{title}</div>

      <div className="date-table-scroll">
        <table className="date-table">
          <thead>
            <tr>
              <th>Marco</th>
              <th>Planejado</th>
              <th>Previsto</th>
              <th>Realizado</th>
            </tr>
          </thead>

          <tbody>
            {milestones.map(({ key, label }) => {
              const triple = dates?.[key] || {}
              const milestoneStatus = getMilestoneScheduleStatus(triple)

              return (
                <tr key={key}>
                  <th scope="row">
                    <span className="date-milestone-label">
                      <span
                        className={`milestone-status-dot ${milestoneStatus.code}`}
                        title={milestoneStatus.label}
                        aria-label={milestoneStatus.label}
                      />

                      <span>{label}</span>
                    </span>
                  </th>

                  <td>{formatDate(triple.planejado)}</td>
                  <td>{formatDate(triple.previsto)}</td>
                  <td>{formatDate(triple.realizado)}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

    </div>
  )
}

function formatInfoValue(value) {
  if (value === null || value === undefined) return '-'
  const text = String(value).trim()
  const normalized = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  if (!normalized || ['—', '–', '-', 'n/a', 'na', 'não mapeado', 'nao mapeado', 'não informado', 'nao informado', 'não informada', 'nao informada', 's/ descricao', 's/ descrição'].includes(normalized)) return '-'
  if (/^s\.?\s*andre$/i.test(normalized)) return 'Santo André'
  return text
}

function InfoRow({ label, value, badge = false }) {
  const displayValue = formatInfoValue(value)

  return (
    <div className="info-row">
      <span className="info-label" title={label}>{label}</span>
      <span
        className={`info-val ${badge ? 'badge-status' : ''}`}
        title={displayValue}
      >
        {displayValue}
      </span>
    </div>
  )
}

function EmptyMessage({ children }) {
  return <p className="empty-message">{children}</p>
}
