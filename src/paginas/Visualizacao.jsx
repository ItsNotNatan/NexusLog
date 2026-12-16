import { useMemo, useState, useEffect } from 'react'
import {
  Filter,
  FilterX,
  SearchX,
  ChevronDown,
  Expand,
  Shrink,
  Search,
  AlertCircle,
  Calendar,
  Check,
  CheckCheck
} from 'lucide-react'

import CardTransmissao from '../componentes/CardTransmissao.jsx'
import FiltroMultiplo from '../componentes/FiltroMultiplo.jsx'
import ModalDetalhes from '../componentes/ModalDetalhes.jsx'
import { getTransmissionScheduleStatus } from '../utils/statusCronograma.js'

// Ícones escolhidos pelo Felipe na reunião de 27/11/2026.
// As imagens são servidas diretamente pelo CDN do Flaticon.
const HIERARCHY_ICONS = {
  project: 'https://cdn-icons-png.flaticon.com/512/1659/1659067.png',
  line: 'https://cdn-icons-png.flaticon.com/512/15411/15411962.png',
  operation: 'https://cdn-icons-png.flaticon.com/512/9791/9791676.png'
}

const PAGE_SIZE = 50

function normalizeSearch(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .trim()
}

function flattenSearchValues(value) {
  if (value === null || value === undefined || value === '') return []

  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return []

    return [
      value.toLocaleDateString('pt-BR'),
      value.toISOString().slice(0, 10)
    ]
  }

  if (Array.isArray(value)) {
    return value.flatMap(flattenSearchValues)
  }

  if (typeof value === 'object') {
    return Object.values(value).flatMap(flattenSearchValues)
  }

  return [String(value)]
}

function getSearchText(card) {
  const materials = [
    ...(card.materiais?.comerciais ?? []),
    ...(card.materiais?.construtivos ?? [])
  ]

  const materialValues = materials.flatMap(item => [
    item.qtd,
    item.descricao,
    item.referencia,
    item.fabricante,
    item.fornecedor,
    item.statusLiberacao,
    item.rc,
    item.po,
    item.tag,
    ...flattenSearchValues(item.datas),
    ...flattenSearchValues(item.datasComplementares)
  ])

  const otherDataValues = [
    ...flattenSearchValues(card.construtivo),
    ...flattenSearchValues(card.pcp),
    ...flattenSearchValues(card.manufatura)
  ]

  return normalizeSearch([
    card.id,
    card.projeto,
    card.projetoWBS,
    card.cliente,
    card.linha,
    card.operacao,
    card.descricao,
    ...otherDataValues,
    ...materialValues
  ].filter(Boolean).join(' '))
}

function toSelectionArray(value) {
  if (Array.isArray(value)) {
    return value.map(normalizeSearch)
  }

  return value ? [normalizeSearch(value)] : []
}

function compareLabels(a, b) {
  return a.localeCompare('' + b, 'pt-BR', {
    numeric: true,
    sensitivity: 'base'
  })
}

/**
 * Organiza as transmissões em uma hierarquia
 * Projeto > Linha > Operação.
 *
 * A chave normalizada evita grupos duplicados
 * apenas por diferença de caixa ou acentos.
 */
function groupByProjectLineOperation(cards) {
  const projects = new Map()

  cards.forEach(card => {
    const projectLabel = String(
      card.projeto || 'Projeto não informado'
    ).trim()

    const lineLabel = String(
      card.linha || 'Linha não informada'
    ).trim()

    const operationLabel = String(
      card.operacao || 'Operação não informada'
    ).trim()

    const projectKey =
      normalizeSearch(projectLabel) || '__projeto_sem_nome__'

    const lineKey =
      normalizeSearch(lineLabel) || '__linha_sem_nome__'

    const operationKey =
      normalizeSearch(operationLabel) || '__operacao_sem_nome__'

    if (!projects.has(projectKey)) {
      projects.set(projectKey, {
        key: projectKey,
        label: projectLabel,
        lines: new Map(),
        count: 0
      })
    }

    const project = projects.get(projectKey)

    project.count += 1

    if (!project.lines.has(lineKey)) {
      project.lines.set(lineKey, {
        key: lineKey,
        label: lineLabel,
        operations: new Map(),
        count: 0
      })
    }

    const line = project.lines.get(lineKey)

    line.count += 1

    if (!line.operations.has(operationKey)) {
      line.operations.set(operationKey, {
        key: operationKey,
        label: operationLabel,
        cards: []
      })
    }

    line.operations.get(operationKey).cards.push(card)
  })

  return Array.from(projects.values())
    .sort((a, b) => compareLabels(a.label, b.label))
    .map(project => ({
      ...project,

      lines: Array.from(project.lines.values())
        .sort((a, b) => compareLabels(a.label, b.label))
        .map(line => ({
          ...line,

          operations: Array.from(line.operations.values())
            .sort((a, b) => compareLabels(a.label, b.label))
            .map(operation => ({
              ...operation,
              cards: [...operation.cards].sort((a, b) =>
                compareLabels(String(a.id || ''), String(b.id || ''))
              )
            }))
        }))
    }))
}

/**
 * Gera as chaves de todos os níveis para a ação "Recolher tudo".
 * Uma lista vazia de chaves recolhidas mantém a hierarquia totalmente expandida.
 */
function getCollapsedHierarchyKeys(cards) {
  const collapsed = new Set()

  groupByProjectLineOperation(cards).forEach(project => {
    collapsed.add(`p:${project.key}`)

    project.lines.forEach(line => {
      collapsed.add(`l:${project.key}:${line.key}`)

      line.operations.forEach(operation => {
        collapsed.add(`o:${project.key}:${line.key}:${operation.key}`)
      })
    })
  })

  return collapsed
}

export default function Visualizacao({
  processedData,
  filters,
  onFilterChange,
  uniqueProjetos,
  uniqueLinhas,
  uniqueOperacoes,
  selectedCard,
  onSelectCard,
  onCloseModal,
  statusFilter,
  onStatusFilterChange,
  onStatusCountsChange
}) {
  const [page, setPage] = useState(1)
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set())

  // Sempre inicia e reinicia com todos os projetos, linhas e operações expandidos.
  useEffect(() => {
    setCollapsedGroups(new Set())
  }, [processedData])

  // =========================================================
  // FILTROS PRINCIPAIS
  // =========================================================

  const filteredByCriteria = useMemo(() => {
    const keyword = normalizeSearch(filters.palavraChave)

    const selectedProjects = toSelectionArray(filters.projeto)
    const selectedLines = toSelectionArray(filters.linha)
    const selectedOperations = toSelectionArray(filters.operacao)

    return processedData.filter(card => {
      const keywordMatch =
        !keyword || getSearchText(card).includes(keyword)

      const projectMatch =
        selectedProjects.length === 0 ||
        selectedProjects.includes(normalizeSearch(card.projeto))

      const lineMatch =
        selectedLines.length === 0 ||
        selectedLines.includes(normalizeSearch(card.linha))

      const operationMatch =
        selectedOperations.length === 0 ||
        selectedOperations.includes(normalizeSearch(card.operacao))

      return (
        keywordMatch &&
        projectMatch &&
        lineMatch &&
        operationMatch
      )
    })
  }, [processedData, filters])

  // =========================================================
  // FILTROS INTERDEPENDENTES
  // =========================================================

  const availableFilterOptions = useMemo(() => {
    const keyword = normalizeSearch(filters.palavraChave)

    const byOtherFilters = field => processedData.filter(card => {
      if (
        keyword &&
        !getSearchText(card).includes(keyword)
      ) {
        return false
      }

      if (
        field !== 'projeto' &&
        filters.projeto.length &&
        !toSelectionArray(filters.projeto).includes(
          normalizeSearch(card.projeto)
        )
      ) {
        return false
      }

      if (
        field !== 'linha' &&
        filters.linha.length &&
        !toSelectionArray(filters.linha).includes(
          normalizeSearch(card.linha)
        )
      ) {
        return false
      }

      if (
        field !== 'operacao' &&
        filters.operacao.length &&
        !toSelectionArray(filters.operacao).includes(
          normalizeSearch(card.operacao)
        )
      ) {
        return false
      }

      return true
    })

    const distinct = (cards, field) => {
      const values = cards
        .map(card => card[field])
        .filter(value => value && value !== 'N/A')

      return Array.from(
        new Map(
          values.map(value => [normalizeSearch(value), value])
        ).values()
      ).sort(compareLabels)
    }

    return {
      projeto: distinct(byOtherFilters('projeto'), 'projeto'),
      linha: distinct(byOtherFilters('linha'), 'linha'),
      operacao: distinct(byOtherFilters('operacao'), 'operacao')
    }
  }, [processedData, filters])

  // Remove seleções que deixaram de existir
  // no conjunto compatível com os outros filtros.
  useEffect(() => {
    ;['projeto', 'linha', 'operacao'].forEach(field => {
      const available = new Set(
        availableFilterOptions[field].map(normalizeSearch)
      )

      const current = Array.isArray(filters[field])
        ? filters[field]
        : []

      const next = current.filter(value =>
        available.has(normalizeSearch(value))
      )

      if (next.length !== current.length) {
        onFilterChange(field, next)
      }
    })
  }, [availableFilterOptions, filters, onFilterChange])

  // =========================================================
  // CLASSIFICAÇÃO DOS STATUS
  // =========================================================

  const classifiedCards = useMemo(() => {
    return filteredByCriteria.map(card => ({
      card,
      status: getTransmissionScheduleStatus(card)
    }))
  }, [filteredByCriteria])

  const statusCounts = useMemo(() => {
    const counts = {
      all: filteredByCriteria.length,
      delayed: 0,
      attention: 0,
      'late-complete': 0,
      complete: 0
    }

    classifiedCards.forEach(({ status }) => {
      if (
        Object.prototype.hasOwnProperty.call(counts, status.code)
      ) {
        counts[status.code] += 1
      }
    })

    return counts
  }, [filteredByCriteria.length, classifiedCards])

  useEffect(() => {
    onStatusCountsChange?.(statusCounts)
  }, [statusCounts, onStatusCountsChange])

  const filtered = useMemo(() => {
    if (statusFilter === 'all') {
      return filteredByCriteria
    }

    return classifiedCards
      .filter(({ status }) => status.code === statusFilter)
      .map(({ card }) => card)
  }, [filteredByCriteria, classifiedCards, statusFilter])


  // =========================================================
  // CONTROLES DA HIERARQUIA
  // =========================================================

  const toggleGroup = key => {
    setCollapsedGroups(previous => {
      const next = new Set(previous)

      if (next.has(key)) {
        next.delete(key)
      } else {
        next.add(key)
      }

      return next
    })
  }

  const expandAllGroups = () => {
    setCollapsedGroups(new Set())
  }

  const collapseAllGroups = () => {
    setCollapsedGroups(getCollapsedHierarchyKeys(filtered))
  }

  // =========================================================
  // LIMPEZA DOS FILTROS
  // =========================================================

  const clearAllFilters = () => {
    onFilterChange('palavraChave', '')
    onFilterChange('projeto', [])
    onFilterChange('linha', [])
    onFilterChange('operacao', [])

    onStatusFilterChange?.('all')
  }

  // =========================================================
  // PAGINAÇÃO
  // =========================================================

  useEffect(() => {
    setPage(1)
  }, [filtered])

  const visible = useMemo(() => {
    return filtered.slice(0, page * PAGE_SIZE)
  }, [filtered, page])

  const hierarchy = useMemo(() => {
    return groupByProjectLineOperation(visible)
  }, [visible])

  const hasMore = filtered.length > visible.length
  const remaining = filtered.length - visible.length

  // =========================================================
  // RENDERIZAÇÃO
  // =========================================================

  return (
    <>
      <div className="dashboard-workspace">

        {/* FILTROS */}
        <div className="filters-bar">

          <div className="filter-label">
            <Filter className="icon-sm" />
            Filtros
          </div>

          <div className="keyword-filter">
            <Search className="filter-search-icon icon-sm" />

            <input
              type="text"
              placeholder="Procurar por palavra chave"
              aria-label="Procurar por palavra chave"
              className="filter-input"
              value={filters.palavraChave}
              onChange={event =>
                onFilterChange('palavraChave', event.target.value)
              }
            />
          </div>

          <FiltroMultiplo
            label="Projeto"
            placeholder="Todos os projetos"
            options={availableFilterOptions.projeto}
            value={filters.projeto}
            onChange={value => onFilterChange('projeto', value)}
          />

          <FiltroMultiplo
            label="Linha"
            placeholder="Todas as linhas"
            options={availableFilterOptions.linha}
            value={filters.linha}
            onChange={value => onFilterChange('linha', value)}
          />

          <FiltroMultiplo
            label="Operação"
            placeholder="Todas as operações"
            options={availableFilterOptions.operacao}
            value={filters.operacao}
            onChange={value => onFilterChange('operacao', value)}
          />

          <button
            type="button"
            className="filter-clear-button"
            onClick={clearAllFilters}
            title="Limpar todos os filtros"
            aria-label="Limpar todos os filtros"
          >
            <FilterX size={17} />
          </button>

          <div
            className="hierarchy-actions filters-hierarchy-actions"
            aria-label="Controles de expansão da hierarquia"
          >
            <button
              type="button"
              className="hierarchy-action-button"
              onClick={expandAllGroups}
              data-tooltip="Expandir tudo"
              aria-label="Expandir tudo"
            >
              <Expand size={19} strokeWidth={2.5} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="hierarchy-action-button"
              onClick={collapseAllGroups}
              data-tooltip="Recolher tudo"
              aria-label="Recolher tudo"
            >
              <Shrink size={19} strokeWidth={2.5} aria-hidden="true" />
            </button>
          </div>

        </div>

        {/* CARTÕES E HIERARQUIA */}
        <div className="cards-wrapper">

          {filtered.length === 0 ? (
            <div className="empty-state">
              <SearchX className="icon-xl" />

              <p style={{ fontWeight: 600 }}>
                Nenhuma transmissão encontrada.
              </p>

              <p style={{ fontSize: '.8rem' }}>
                Altere ou limpe um dos filtros para ver outros resultados.
              </p>
            </div>
          ) : (
            <>
              <div className="transmission-hierarchy">

                {hierarchy.map(project => (
                  <section
                    className="hierarchy-project"
                    key={project.key}
                  >

                    {/* PROJETO */}
                    <header className="hierarchy-project-header">

                      <button
                        type="button"
                        className="hierarchy-toggle hierarchy-project-toggle"
                        onClick={() => toggleGroup(`p:${project.key}`)}
                        aria-expanded={!collapsedGroups.has(`p:${project.key}`)}
                        title={
                          collapsedGroups.has(`p:${project.key}`)
                            ? 'Expandir projeto'
                            : 'Recolher projeto'
                        }
                      >
                        <ChevronDown
                          className={
                            collapsedGroups.has(`p:${project.key}`)
                              ? 'is-collapsed'
                              : ''
                          }
                          size={17}
                        />

                        <img
                          src={HIERARCHY_ICONS.project}
                          className="hierarchy-heading-icon hierarchy-flaticon-icon"
                          alt=""
                          aria-hidden="true"
                          loading="lazy"
                          decoding="async"
                        />

                        <h2>{project.label}</h2>
                      </button>

                      <span className="hierarchy-item-count">
                        {project.count}
                      </span>

                    </header>

                    {!collapsedGroups.has(`p:${project.key}`) && (
                      <div className="hierarchy-lines">

                        {project.lines.map(line => {
                          const lineGroupKey =
                            `l:${project.key}:${line.key}`

                          return (
                            <section
                              className="hierarchy-line"
                              key={`${project.key}-${line.key}`}
                            >

                              {/* LINHA */}
                              <header className="hierarchy-line-header">

                                <button
                                  type="button"
                                  className="hierarchy-toggle hierarchy-line-toggle"
                                  onClick={() => toggleGroup(lineGroupKey)}
                                  aria-expanded={!collapsedGroups.has(lineGroupKey)}
                                  title={
                                    collapsedGroups.has(lineGroupKey)
                                      ? 'Expandir linha'
                                      : 'Recolher linha'
                                  }
                                >
                                  <ChevronDown
                                    className={
                                      collapsedGroups.has(lineGroupKey)
                                        ? 'is-collapsed'
                                        : ''
                                    }
                                    size={15}
                                  />

                                  <img
                                    src={HIERARCHY_ICONS.line}
                                    className="hierarchy-line-icon hierarchy-flaticon-icon"
                                    alt=""
                                    aria-hidden="true"
                                    loading="lazy"
                                    decoding="async"
                                  />

                                  <h3>{line.label}</h3>
                                </button>

                                <span className="hierarchy-item-count">
                                  {line.count}
                                </span>

                              </header>

                              {!collapsedGroups.has(lineGroupKey) && (
                                <div className="hierarchy-operations">

                                  {line.operations.map(operation => {
                                    const operationGroupKey =
                                      `o:${project.key}:${line.key}:${operation.key}`

                                    return (
                                      <section
                                        className="hierarchy-operation"
                                        key={`${project.key}-${line.key}-${operation.key}`}
                                      >

                                        {/* OPERAÇÃO */}
                                        <header className="hierarchy-operation-header">

                                          <button
                                            type="button"
                                            className="hierarchy-toggle hierarchy-operation-toggle"
                                            onClick={() => toggleGroup(operationGroupKey)}
                                            aria-expanded={!collapsedGroups.has(operationGroupKey)}
                                            title={
                                              collapsedGroups.has(operationGroupKey)
                                                ? 'Expandir operação'
                                                : 'Recolher operação'
                                            }
                                          >
                                            <ChevronDown
                                              className={
                                                collapsedGroups.has(operationGroupKey)
                                                  ? 'is-collapsed'
                                                  : ''
                                              }
                                              size={14}
                                            />

                                            <img
                                              src={HIERARCHY_ICONS.operation}
                                              className="hierarchy-line-icon hierarchy-flaticon-icon"
                                              alt=""
                                              aria-hidden="true"
                                              loading="lazy"
                                              decoding="async"
                                            />

                                            <h4>{operation.label}</h4>
                                          </button>

                                          <span className="hierarchy-item-count">
                                            {operation.cards.length}
                                          </span>

                                        </header>

                                        {!collapsedGroups.has(operationGroupKey) && (
                                          <div className="cards-grid hierarchy-cards-grid">

                                            {operation.cards.map((card, index) => (
                                              <CardTransmissao
                                                key={card.uid || `${card.id}-${index}`}
                                                card={card}

                                                // Abre somente a etapa clicada.
                                                // Não abre a visão geral do cartão.
                                                onSelect={(selected, initialTab) =>
                                                  onSelectCard({
                                                    card: selected,
                                                    initialTab
                                                  })
                                                }

                                                index={index}
                                              />
                                            ))}

                                          </div>
                                        )}

                                      </section>
                                    )
                                  })}

                                </div>
                              )}

                            </section>
                          )
                        })}

                      </div>
                    )}

                  </section>
                ))}

              </div>

              {/* CARREGAR MAIS */}
              {hasMore && (
                <div className="load-more-bar">

                  <span className="load-more-count">
                    Exibindo {visible.length} de {filtered.length} transmissões
                  </span>

                  <button
                    className="btn-load-more"
                    onClick={() => setPage(current => current + 1)}
                  >
                    <ChevronDown className="icon-sm" />
                    Carregar mais {Math.min(PAGE_SIZE, remaining)}
                  </button>

                </div>
              )}

            </>
          )}

        </div>
      </div>

      {/* MODAL: ABRE DIRETAMENTE NA ETAPA SELECIONADA */}
      {selectedCard && (
        <ModalDetalhes
          card={selectedCard.card}
          initialTab={selectedCard.initialTab}
          onClose={onCloseModal}
        />
      )}

    </>
  )
}
