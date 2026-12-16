import { excelToJSDate, cleanTr } from './formatadores.js'
import { getMaterialCollectionStatus } from './statusCronograma.js'

const EMPTY_TRIPLE = () => ({ planejado: null, previsto: null, realizado: null })
const EMPTY_EXTERNAL_DATES = () => ({ entregaComau: EMPTY_TRIPLE(), criacaoPS: EMPTY_TRIPLE(), entregaUsuario: EMPTY_TRIPLE() })

const PERIOD_ALIASES = {
  planejado: ['plan', 'planejado', 'planeado', 'planned'],
  previsto: ['prev', 'previsto', 'forecast', 'previsao'],
  realizado: ['real', 'realizado', 'actual']
}

const MILESTONES = [
  { key: 'liberacao', label: 'Liberação de eng.', aliases: ['liberacao de eng', 'liberacao engenharia', 'liberacao', 'engineering release', 'release'] },
  { key: 'insercaoTarefa', label: 'Aprovação do PM', aliases: ['aprovacao do pm', 'aprovacao pm', 'insercao de tarefa', 'insercao da tarefa', 'insercao tarefa', 'task insertion', 'pm approval'] },
  { key: 'requisicao', label: 'Requisição', aliases: ['requisicao', 'requisition'] },
  { key: 'pedido', label: 'Pedido', aliases: ['pedido', 'purchase order', 'ordem de compra'] }
]

const EXTRA_DATES = [
  { key: 'entregaComau', label: 'Entrega na COMAU', aliases: ['data de entrega na comau', 'entrega na comau', 'entrega comau'] },
  { key: 'criacaoPS', label: 'Criação do P&S', aliases: ['data da criacao do p s', 'data de criacao do p s', 'criacao do p s', 'criacao p s', 'p s creation', 'ps creation', 'creation p s', 'creation of p s'] },
  { key: 'entregaUsuario', label: 'Entrega ao usuário', aliases: ['data de entrega ao usuario', 'entrega ao usuario', 'user delivery', 'delivery to user'] }
]

// Entregáveis de Engenharia: as datas são lidas das colunas Plan/Prev/Real
// das abas MECH.SPLAN e ELECT.SPLAN. O PCP alimenta somente Manufatura.
const ENGINEERING_DELIVERABLES = {
  mecanica: [
    { key: 'desenho3D', label: 'Desenho 3D', aliases: ['desenho 3d', 'projeto 3d'], valueAliases: ['desenho 3d', 'projeto 3d'] },
    { key: 'desenho2D', label: 'Desenho 2D', aliases: ['desenho 2d', 'projeto 2d'], valueAliases: ['desenho 2d', 'projeto 2d'] },
    { key: 'listaMateriaisMecanicos', label: 'Lista de materiais mecânicos', aliases: ['lista de materiais mecanicos', 'lista materiais mecanicos', 'bom mecanica'], valueAliases: ['lista de materiais mecanicos', 'lista materiais mecanicos', 'bom mecanica'] }
  ],
  controls: [
    { key: 'projetoEletrico', label: 'Projeto elétrico', aliases: ['projeto eletrico', 'proj ele'], valueAliases: ['projeto eletrico', 'proj ele'] },
    { key: 'listaMateriaisControls', label: 'Lista de materiais de controls', aliases: ['lista de materiais de control', 'lista de materiais de controls', 'lista materiais controls'], valueAliases: ['lista de materiais de control', 'lista de materiais de controls', 'lista materiais controls'] },
    { key: 'topografico', label: 'Topográfico', aliases: ['topografico', 'projeto topografico', 'proj top'], valueAliases: ['topografico', 'projeto topografico', 'proj top'] },
    { key: 'listaIdentificacoes', label: 'Lista de identificações', aliases: ['lista de identificacoes', 'lista identificacoes'], valueAliases: ['lista de identificacoes', 'lista identificacoes'] },
    { key: 'layoutCalhas', label: 'Layout de calhas', aliases: ['layout de calhas', 'layout de calha', 'layout calha'], valueAliases: ['layout de calhas', 'layout de calha', 'layout calha'] }
  ]
}

const ENGINEERING_EMPTY_TRIPLE = () => ({ planejado: null, previsto: null, realizado: null })

function createEmptyEngineeringDeliverable() {
  return { valor: '', datas: ENGINEERING_EMPTY_TRIPLE(), link: '', links: [] }
}

function createEngineeringStructure() {
  return {
    mecanica: Object.fromEntries(ENGINEERING_DELIVERABLES.mecanica.map(item => [item.key, createEmptyEngineeringDeliverable()])),
    controls: Object.fromEntries(ENGINEERING_DELIVERABLES.controls.map(item => [item.key, createEmptyEngineeringDeliverable()]))
  }
}

function normalizeEngineeringLink(value) {
  if (value && typeof value === 'object') {
    value = value.Target || value.target || value.href || value.url || value.uri || value.link || ''
  }
  const text = String(value ?? '').trim()
  if (!text) return ''

  const formulaUrl = text.match(/HYPERLINK\s*\(\s*["']([^"']+)["']/i)?.[1]
  const candidate = String(formulaUrl || text).trim()
  if (/^https?:\/\//i.test(candidate)) return candidate
  if (/^\/\//.test(candidate)) return `https:${candidate}`
  return ''
}

function readEngineeringLink(row, headerInfo, milestoneAliases = []) {
  const headers = headerInfo?.headers ?? []
  const aliases = milestoneAliases.map(normalizeText).filter(Boolean)
  const linkIndex = headers.findIndex(header => (
    aliases.some(alias => header.includes(alias)) && /\b(link|url|hiperlink|hyperlink|arquivo|documento)\b/.test(header)
  ))
  if (linkIndex >= 0) return normalizeEngineeringLink(row?.[linkIndex])

  // Algumas bases colocam o próprio endereço na coluna do entregável, sem
  // uma coluna adicional chamada Link/URL. Só aceita endereços http(s).
  const directValueIndex = findColumn(headers, milestoneAliases, ['plan', 'prev', 'real', 'link', 'url'])
  return directValueIndex >= 0 ? normalizeEngineeringLink(row?.[directValueIndex]) : ''
}

function readEngineeringValue(row, headerInfo, aliases = [], fallback = -1) {
  const headers = headerInfo?.headers ?? []
  const excluded = ['plan', 'prev', 'real', 'link', 'url', 'hiperlink', 'hyperlink']
  const index = findColumn(headers, aliases, excluded)
  if (index >= 0 && hasValue(row?.[index])) return String(unwrapCellValue(row[index])).trim()

  // Fallback por posição só é usado quando a coluna não é uma data nem um link.
  if (Number.isInteger(fallback) && fallback >= 0 && hasValue(row?.[fallback])) {
    const fallbackHeader = normalizeText(headers[fallback] || '')
    const isDateOrLinkColumn = excluded.some(term => fallbackHeader.includes(term))
    if (!isDateOrLinkColumn) return String(unwrapCellValue(row[fallback])).trim()
  }

  // Também aceita um valor já lido de um campo legado (ex.: PCP/Folow-up).
  if (!Number.isInteger(fallback) && hasValue(fallback)) {
    return String(unwrapCellValue(fallback)).trim()
  }

  return ''
}

function mergeEngineeringDeliverable(target, key, incoming) {
  const previous = target[key] || createEmptyEngineeringDeliverable()
  const incomingDates = incoming?.datas || {}
  const previousDates = previous.datas || ENGINEERING_EMPTY_TRIPLE()
  const mergedDates = {
    planejado: incomingDates.planejado || previousDates.planejado || null,
    previsto: incomingDates.previsto || previousDates.previsto || null,
    realizado: incomingDates.realizado || previousDates.realizado || null
  }
  const mergedLinks = Array.from(new Set([
    ...(Array.isArray(previous.links) ? previous.links : []),
    previous.link,
    ...(Array.isArray(incoming?.links) ? incoming.links : []),
    incoming?.link
  ].map(normalizeEngineeringLink).filter(Boolean)))

  target[key] = {
    valor: hasValue(incoming?.valor) && !isPlaceholder(incoming.valor) ? incoming.valor : previous.valor,
    datas: mergedDates,
    link: mergedLinks[0] || '',
    links: mergedLinks
  }
}

function addEngineeringLink(target, key, rawLink) {
  const link = normalizeEngineeringLink(rawLink)
  if (!link) return false

  const previous = target[key] || createEmptyEngineeringDeliverable()
  const links = Array.from(new Set([
    ...(Array.isArray(previous.links) ? previous.links : []),
    previous.link,
    link
  ].map(normalizeEngineeringLink).filter(Boolean)))

  target[key] = {
    ...previous,
    link: links[0] || link,
    links
  }
  return true
}

function readEngineeringDeliverable(row, headerInfo, config, fallbackValue = '') {
  return {
    valor: readEngineeringValue(row, headerInfo, config.valueAliases, fallbackValue),
    datas: readDateTriple(row, headerInfo, config.aliases),
    link: readEngineeringLink(row, headerInfo, config.aliases)
  }
}

function unwrapCellValue(value) {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value.value ?? value.text ?? value.displayValue ?? ''
  }
  return value
}

function normalizeText(value) {
  return String(unwrapCellValue(value) ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * A coluna C (OP.) dos BRBs é, neste momento, exclusivamente a Operação.
 * Não existe uma coluna independente para Linha. Por isso, não tentamos
 * separar prefixos como AUA, SCA ou RESPOT: o valor completo de C é preservado
 * como operação e a Linha fica sempre como "-" até a fonte ser atualizada.
 */
export function separarLinhaOperacaoElect(value) {
  const operacao = String(unwrapCellValue(value) ?? '').trim()
  return { linha: '-', operacao }
}

function hasValue(value) {
  const unwrapped = unwrapCellValue(value)
  return unwrapped !== undefined && unwrapped !== null && String(unwrapped).trim() !== ''
}

function isPlaceholder(value) {
  const normalized = normalizeText(value)
  return !normalized || ['-', 'n a', 'na', 'n a o mapeado', 'nao mapeado', 'not mapped', 'nao informado', 'sem informacao', 's descricao'].includes(normalized)
}

function hasTransmissionId(value) {
  const normalized = normalizeText(value)
  return Boolean(normalized) && !['-', 'n a', 'na', 'nao informado', 'sem transmissao', 'transmissao nao informada', 'eventual'].includes(normalized)
}

function looksLikeTransmissionId(value) {
  const id = String(unwrapCellValue(value) ?? '').trim().replace(/\s+/g, ' ')
  if (!hasTransmissionId(id) || id.length > 160 || /[\r\n]/.test(id)) return false

  const normalized = normalizeText(id)
  if (!normalized || /^(?:report|relatorio)(?:\s|$)/i.test(normalized)) return false

  // Formatos observados nos BRBs enviados:
  // 001_STL-XBP-BB49-...-001-2026
  // MBB_BBB42-NCP_MAIN-LINE-0076-2026
  // AUA_CELL_ELET_2026_7_16 / 010_SCE_CELL_2026_7_30
  // PA_XBP_ML_TCM_002_00
  return (
    /^\d{3}[_-].*STL[_-]XBP[_-].+[_-]\d{3}[_-]20\d{2}$/i.test(id) ||
    /^MBB_BBB\d+[-_]NCP_MAIN[-_]LINE[-_]\d{3,4}[-_]20\d{2}$/i.test(id) ||
    /(?:^|[_-])20\d{2}[_-]\d{1,2}[_-]\d{1,2}$/i.test(id) ||
    /(?:^|[_-])XBP(?:[_-]).*[_-]\d{3}[_-]\d{2}$/i.test(id)
    || /^[A-Z0-9]+(?:[-_][A-Z0-9]+){2,}[-_]\d{3,4}[-_]20\d{2}$/i.test(id)
  )
}

function normalizeIdentityPart(value, fallback) {
  // A chave de agrupamento preserva pontuação, maiúsculas/minúsculas e zeros.
  // A normalização textual continua sendo usada para buscas, não para fundir
  // operações diferentes que apenas se parecem depois de remover caracteres.
  const original = String(unwrapCellValue(value) ?? '').trim()
  return original || fallback
}

function createHeaderInfo(rows = [], maxScanRows = 8) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { headers: [], headerRow: 0, dataStart: 0 }
  }

  const headerTerms = [
    'transmissao', 'descricao', 'description', 'referencia', 'reference', 'quantidade', 'qtd',
    'fabricante', 'fornecedor', 'status', 'liberacao', 'requisicao', 'pedido', 'projeto',
    'linha', 'operacao', 'plan', 'prev', 'real'
  ]

  let bestRow = 0
  let bestScore = 0
  const scanLimit = Math.min(rows.length, maxScanRows)

  for (let rowIndex = 0; rowIndex < scanLimit; rowIndex += 1) {
    const row = Array.isArray(rows[rowIndex]) ? rows[rowIndex] : []
    const values = row.map(normalizeText).filter(Boolean)
    const score = headerTerms.reduce((total, term) => (
      total + (values.some(value => value.includes(term)) ? 1 : 0)
    ), 0)
    if (score > bestScore || (score > 0 && score === bestScore)) {
      bestScore = score
      bestRow = rowIndex
    }
  }

  const groupedDateHeaderRow = rows.slice(0, scanLimit).findIndex(row => {
    const values = (Array.isArray(row) ? row : []).map(normalizeText).filter(Boolean)
    return ['plan', 'prev', 'real'].every(period => values.some(value => value === period || value.includes(period)))
  })
  if (groupedDateHeaderRow >= 0) bestRow = Math.max(bestRow, groupedDateHeaderRow)

  const columnCount = Math.max(...rows.slice(0, bestRow + 1).map(row => Array.isArray(row) ? row.length : 0), 0)
  const headerParts = Array.from({ length: columnCount }, () => [])
  for (let rowIndex = 0; rowIndex <= bestRow; rowIndex += 1) {
    let mergedHeading = ''
    for (let columnIndex = 0; columnIndex < columnCount; columnIndex += 1) {
      const value = rows[rowIndex]?.[columnIndex]
      if (hasValue(value)) {
        mergedHeading = normalizeText(value)
        headerParts[columnIndex].push(mergedHeading)
      } else if (rowIndex < bestRow && mergedHeading) {
        // Cabeçalhos agrupados/mesclados: replica o título do grupo nas colunas seguintes.
        headerParts[columnIndex].push(mergedHeading)
      }
    }
  }
  const headers = headerParts.map(parts => parts.join(' '))

  return { headers, headerRow: bestRow, dataStart: bestRow + 1 }
}

function findColumn(headers, aliases = [], excluded = []) {
  const normalizedAliases = aliases.map(normalizeText).filter(Boolean)
  const normalizedExcluded = excluded.map(normalizeText).filter(Boolean)

  const matchesAlias = (header, alias) => {
    // Abreviações curtas (RC, PO, PN, QTD) precisam ser palavras inteiras.
    // Assim, "PO" não encontra por engano a coluna "Tipo".
    if (alias.length <= 3) return header.split(' ').includes(alias)
    return header.includes(alias)
  }

  for (const alias of normalizedAliases) {
    const index = headers.findIndex(header => (
      matchesAlias(header, alias) &&
      !normalizedExcluded.some(ex => header.includes(ex))
    ))
    if (index >= 0) return index
  }
  return -1
}

function readField(row, headerInfo, aliases, fallbackIndex = -1) {
  const index = findColumn(headerInfo?.headers ?? [], aliases)
  if (index >= 0 && hasValue(row?.[index])) return unwrapCellValue(row[index])
  if (fallbackIndex >= 0 && hasValue(row?.[fallbackIndex])) return unwrapCellValue(row[fallbackIndex])
  return null
}

// "Linha / OP" é um campo combinado encontrado nas planilhas de origem.
// Os valores dessa coluna são códigos de operação, não linhas produtivas.
function isCombinedLineOperationHeader(header) {
  const normalized = normalizeText(header)
  return /\b(linha|line)\s+(?:(?:de|of)\s+)?(op|ops|operacao|operation)\b/.test(normalized)
    || /\b(op|ops|operacao|operation)\s+(?:da|de|of)\s+(linha|line)\b/.test(normalized)
}

function findCombinedLineOperationColumn(headers = []) {
  return headers.findIndex(isCombinedLineOperationHeader)
}

function readLineAndOperation(row, headerInfo, operationFallbackIndex = -1) {
  const headers = headerInfo?.headers ?? []
  const combinedIndex = findCombinedLineOperationColumn(headers)
  const operationIndex = findColumn(
    headers,
    ['codigo da operacao', 'codigo operacao', 'operacao', 'operation code', 'operation', 'codigo da op', 'op code', 'operação', 'ops', 'op'],
    ['linha op', 'line op', 'linha de operacao', 'line of operation', 'op da linha', 'op of line']
  )

  // Neste momento não há coluna de Linha. O campo combinado "Linha / OP"
  // e a coluna C indicada como fallback são lidos somente como Operação.
  let operationValue = operationIndex >= 0 ? row?.[operationIndex] : null
  if (!hasValue(operationValue) && combinedIndex >= 0) {
    operationValue = row?.[combinedIndex]
  }
  if (!hasValue(operationValue) && operationFallbackIndex >= 0) {
    operationValue = row?.[operationFallbackIndex]
  }

  const rawOperation = hasValue(operationValue) && !isPlaceholder(operationValue)
    ? String(unwrapCellValue(operationValue)).trim().replace(/\s+/g, ' ')
    : ''

  return { linha: '-', operacao: rawOperation }
}

function readDate(value) {
  value = unwrapCellValue(value)
  if (!hasValue(value)) return null
  const date = excelToJSDate(value)
  return date && !Number.isNaN(date.getTime()) ? date : null
}

function findMilestoneColumn(headers, milestoneAliases, periodAliases) {
  return headers.findIndex(header => (
    milestoneAliases.some(alias => header.includes(normalizeText(alias))) &&
    periodAliases.some(alias => header.includes(normalizeText(alias)))
  ))
}

function readDateTriple(row, headerInfo, milestoneAliases) {
  const result = EMPTY_TRIPLE()
  for (const [period, aliases] of Object.entries(PERIOD_ALIASES)) {
    const index = findMilestoneColumn(headerInfo?.headers ?? [], milestoneAliases, aliases)
    if (index >= 0) result[period] = readDate(row?.[index])
  }
  return result
}

function createMaterial(row, headerInfo, typeRaw, card, sourceMeta = {}) {
  const typeText = normalizeText(typeRaw)
  const tagRaw = readField(row, headerInfo, ['tag', 'etiqueta', 'marcador', 'status de antecipacao', 'antecipacao'], -1)
  const tagText = normalizeText(tagRaw)
  const classificationText = `${typeText} ${tagText}`.trim()
  const isAnticipated = classificationText.includes('antecip')
  const anticipatedTag = isAnticipated
    ? (classificationText.includes('ja antecipado') ? 'Já antecipado' : 'Antecipação')
    : null

  // A antecipação prevalece sobre a classificação original.
  const isConstructive = !isAnticipated && (typeText.includes('construt') || typeText.includes('construct') || typeText.includes('custom'))
  const isCommercial = isAnticipated || typeText.includes('comercial') || typeText.includes('commercial')
  const tipo = isConstructive
    ? 'Construtivo'
    : isCommercial
      ? 'Comercial'
      : 'Não classificado'

  // No leiaute BRB utilizado atualmente, estas são as posições originais.
  // O índice é ajustado caso a tabela tenha sido importada começando em outra coluna.
  const columnOffset = Number(sourceMeta.columnOffset ?? 0)
  const excelColumnIndex = columnNumber => columnNumber - 1 - columnOffset

  const dates = {}
  MILESTONES.forEach(milestone => {
    dates[milestone.key] = readDateTriple(row, headerInfo, milestone.aliases)
  })

  const complementaryDates = {}
  EXTRA_DATES.forEach(extra => {
    complementaryDates[extra.key] = readDateTriple(row, headerInfo, extra.aliases)
  })

  const quantity = readField(row, headerInfo, ['quantidade', 'qtd', 'qtde', 'quantity', 'qty'], excelColumnIndex(4))
  const description = readField(row, headerInfo, ['descricao', 'description', 'material', 'item'], excelColumnIndex(6))
  const reference = readField(row, headerInfo, ['referencia', 'reference', 'part number', 'part no', 'pn', 'ref', 'codigo', 'material code'], excelColumnIndex(7))
  const manufacturer = readField(row, headerInfo, ['fabricante', 'manufacturer', 'marca', 'brand'], excelColumnIndex(8))
  const supplier = readField(row, headerInfo, ['fornecedor', 'supplier', 'vendor'])
  const releaseStatus = readField(row, headerInfo, ['status da liberacao', 'status liberacao', 'release status', 'liberacao status'], excelColumnIndex(18))
  const rc = readField(row, headerInfo, ['numero da rc', 'n da rc', 'no da rc', 'aj num ra', 'rc', 'requisicao de compra'], excelColumnIndex(36)) // Coluna AJ: número da RC, mesmo sem cabeçalho
  const sapId = readField(row, headerInfo, ['num sap id', 'numero sap id', 'sap id'], excelColumnIndex(19))
  const po = readField(row, headerInfo, [
    'numero da po', 'n da po', 'no da po', 'num o c', 'numero o c',
    'o c', 'po', 'pedido de compra'
  ], excelColumnIndex(38))

  const rawValues = Array.isArray(sourceMeta.rawValues)
    ? sourceMeta.rawValues
    : row.slice()

  const materialId = sourceMeta.materialId || `${card.uid || card.id}-material-${sourceMeta.excelRow ?? (card.materiais.comerciais.length + card.materiais.construtivos.length + card.materiais.naoClassificados.length + 1)}`

  return {
    id: materialId,
    tipo,
    tipoOriginal: String(unwrapCellValue(typeRaw) ?? '').trim(),
    tag: anticipatedTag,
    qtd: quantity ?? '',
    descricao: String(description ?? '').trim(),
    referencia: String(reference ?? '').trim(),
    sapId: String(sapId ?? '').trim(),
    fabricante: String(manufacturer ?? '').trim(),
    fornecedor: String(supplier ?? (isConstructive ? card.construtivo?.fornecedor : '') ?? '').trim(),
    statusLiberacao: String(releaseStatus ?? '').trim(),
    rc: String(rc ?? '').trim(),
    po: String(po ?? '').trim(),
    transmissaoInformada: String(sourceMeta.transmissionValue ?? '').trim(),
    origem: {
      arquivo: String(sourceMeta.sourceName ?? '').trim(),
      aba: String(sourceMeta.sheetName ?? '').trim(),
      linhaExcel: sourceMeta.excelRow ?? null,
      colunaInicial: Number(sourceMeta.columnOffset ?? 0),
      cabecalhos: Array.isArray(sourceMeta.rawHeaders) ? sourceMeta.rawHeaders : [],
      dadosOriginais: rawValues
    },
    datas: dates,
    datasComplementares: complementaryDates
  }
}
function appendMaterial(target, material) {
  // Cada linha do Excel é um registro independente. Duas linhas podem ter
  // a mesma referência e descrição e ainda assim representar quantidades,
  // pedidos ou posições diferentes; por isso não deduplicamos por conteúdo.
  target.push(material)
}

function statusFromValues(values) {
  const active = values.filter(value => !isPlaceholder(value))
  if (active.length === 0) return 'Vazio'
  if (active.some(value => /atras|bloquead|overdue/i.test(String(value)))) return 'On delayed'
  return active.every(value => {
    const normalized = normalizeText(value)
    const explicitlyNotReleased = normalized.includes('nao liberad') || normalized.includes('nao conclu')
    const completed = normalized.includes('liberad') || normalized.includes('conclu') || normalized.includes('complet') || normalized.includes('100%') || normalized === 'ok'
    return completed && !explicitlyNotReleased
  }) ? 'Complete' : 'Ongoing'
}

function aggregateStatuses(statuses) {
  const active = statuses.filter(status => status !== 'Vazio')
  if (active.length === 0) return 'Vazio'
  if (active.includes('On delayed')) return 'On delayed'
  return active.every(status => status === 'Complete') ? 'Complete' : 'Ongoing'
}


function flattenSheetRows(value) {
  if (!Array.isArray(value) || value.length === 0) return []
  // Aceita tanto uma única tabela 2D quanto uma coleção de tabelas 3D.
  if (Array.isArray(value[0]) && Array.isArray(value[0][0])) {
    return value.flatMap(table => Array.isArray(table) ? table : [])
  }
  return value
}

export function processarDados(sheets = {}) {
  const trMap = new Map()
  const supRiscoMap = new Map()

  const safeSheets = {
    followUp: flattenSheetRows(sheets.followUp),
    saturacao: flattenSheetRows(sheets.saturacao),
    bordomaquina: flattenSheetRows(sheets.bordomaquina),
    comerciais: Array.isArray(sheets.comerciais) ? sheets.comerciais : [],
    prpo: flattenSheetRows(sheets.prpo),
    sourcingPlans: Array.isArray(sheets.sourcingPlans) ? sheets.sourcingPlans : (Array.isArray(sheets.sourcingPlan) && sheets.sourcingPlan.length ? [sheets.sourcingPlan] : []),
    planejamento: Array.isArray(sheets.planejamento) ? sheets.planejamento : [],
    engenhariaMecanica: Array.isArray(sheets.engenhariaMecanica) ? sheets.engenhariaMecanica : [],
    engenhariaControls: Array.isArray(sheets.engenhariaControls) ? sheets.engenhariaControls : [],
    comerciaisSap: Array.isArray(sheets.comerciaisSap) ? sheets.comerciaisSap : []
  }

  function getOrCreateCard(trId) {
    const id = cleanTr(trId)
    const mapKey = normalizeText(id)
    if (!mapKey) return null
    if (!trMap.has(mapKey)) {
      trMap.set(mapKey, {
        id,
        uid: `transmission:${mapKey}`,
        virtual: false,
        cliente: 'N/A',
        projeto: 'N/A',
        projetoWBS: 'N/A',
        linha: '-',
        linhaOp: '-',
        operacao: 'N/A',
        descricao: 'S/ Descrição',
        qtd: 1,
        construtivo: null,
        engenharia: createEngineeringStructure(),
        manufatura: { estrategia: '', localMontagem: '', montagemMecanica: '', medicao3D: '', bordoMaquina: '', inspecaoQualidade: '', entregaDispositivo: EMPTY_TRIPLE(), marcos: {} },
        riscoFornecedor: { saturacaoPerc: 0, nota: 'N/A' },
        pcp: null,
        materiais: { comerciais: [], construtivos: [], naoClassificados: [] },
        logisticaAdvanced: {}
      })
    }
    return trMap.get(mapKey)
  }

  function getOrCreateVirtualCard(project, line, operation) {
    const projectValue = String(project ?? '').trim()
    const lineValue = '-'
    const operationValue = String(operation ?? '').trim()
    if (!projectValue || isPlaceholder(projectValue) || !operationValue || isPlaceholder(operationValue)) return null

    // O nome exibido é o mesmo em todos os cartões virtuais. A identidade
    // é composta pelas três dimensões normalizadas, sem usar esse nome como chave.
    const parts = [
      normalizeIdentityPart(projectValue, '__projeto__'),
      normalizeIdentityPart(lineValue, '__linha__'),
      normalizeIdentityPart(operationValue, '__operacao__')
    ]
    const uid = `virtual:${parts.map(part => encodeURIComponent(part)).join('|')}`
    if (!trMap.has(uid)) {
      trMap.set(uid, {
        id: 'MATERIAIS DA OPERAÇÃO',
        uid,
        virtual: true,
        cliente: 'N/A',
        projeto: projectValue,
        projetoWBS: '',
        linha: lineValue,
        linhaOp: lineValue,
        operacao: operationValue,
        descricao: 'Materiais associados à operação sem transmissão individual',
        qtd: 1,
        construtivo: null,
        engenharia: createEngineeringStructure(),
        manufatura: { estrategia: '', localMontagem: '', montagemMecanica: '', medicao3D: '', bordoMaquina: '', inspecaoQualidade: '', entregaDispositivo: EMPTY_TRIPLE(), marcos: {} },
        riscoFornecedor: { saturacaoPerc: 0, nota: 'N/A' },
        pcp: null,
        materiais: { comerciais: [], construtivos: [], naoClassificados: [] },
        logisticaAdvanced: {}
      })
    }
    return trMap.get(uid)
  }

  function getOrCreateSourcingCard(project, line, operation, transmission, projectWBS = '') {
    const projectValue = String(project ?? '').trim()
    const lineValue = '-'
    const operationValue = String(operation ?? '').trim()
    const transmissionValue = hasTransmissionId(transmission) ? cleanTr(transmission) : ''

    if (!projectValue || !operationValue) return null

    // A chave composta evita juntar transmissões iguais de operações ou
    // projetos diferentes. O UID também diferencia cartões sem transmissão.
    const identity = [projectValue, lineValue, operationValue, transmissionValue || '__sem_transmissao__']
      .map(value => encodeURIComponent(normalizeIdentityPart(value, '__vazio__')))
      .join('|')
    const uid = `sourcing:${identity}`

    if (!trMap.has(uid)) {
      trMap.set(uid, {
        id: transmissionValue || 'MATERIAIS DA OPERAÇÃO',
        uid,
        virtual: !transmissionValue,
        cliente: 'N/A',
        projeto: projectValue,
        projetoWBS: String(projectWBS ?? '').trim(),
        linha: lineValue,
        linhaOp: lineValue,
        operacao: operationValue,
        descricao: 'S/ Descrição',
        qtd: 1,
        construtivo: null,
        engenharia: createEngineeringStructure(),
        manufatura: { estrategia: '', localMontagem: '', montagemMecanica: '', medicao3D: '', bordoMaquina: '', inspecaoQualidade: '', entregaDispositivo: EMPTY_TRIPLE(), marcos: {} },
        riscoFornecedor: { saturacaoPerc: 0, nota: 'N/A' },
        pcp: null,
        materiais: { comerciais: [], construtivos: [], naoClassificados: [] },
        logisticaAdvanced: {}
      })
    }

    return trMap.get(uid)
  }


  function findCardsByTransmission(transmission, projectWBS = '') {
    const normalizedId = normalizeText(cleanTr(transmission))
    if (!normalizedId) return []

    const matches = Array.from(trMap.values()).filter(card => (
      !card.virtual && normalizeText(card.id) === normalizedId
    ))

    const normalizedWbs = normalizeText(projectWBS)
    if (normalizedWbs) {
      return matches.filter(card => normalizeText(card.projetoWBS) === normalizedWbs)
    }

    return matches
  }

  // IDs encontrados exatamente nas fontes de acompanhamento podem validar
  // formatos adicionais de transmissão do BRB, sem recorrer a aproximações.
  const knownExternalTransmissionIds = new Set()
  const constructiveIdInfo = createHeaderInfo(safeSheets.followUp)
  safeSheets.followUp.slice(constructiveIdInfo.dataStart).forEach(row => {
    const value = cleanTr(readField(row, constructiveIdInfo, ['transmissao', 'id da transmissao', 'transmission'], 4))
    if (
      hasTransmissionId(value) &&
      value.length <= 160 &&
      !/\s/.test(value) &&
      !/^(?:report|relatorio)(?:[_-]|$)/i.test(value)
    ) knownExternalTransmissionIds.add(normalizeText(value))
  })
  const manufacturingIdInfo = createHeaderInfo(safeSheets.bordomaquina)
  safeSheets.bordomaquina.slice(manufacturingIdInfo.dataStart).forEach(row => {
    const value = cleanTr(readField(row, manufacturingIdInfo, ['transmissao', 'id da transmissao', 'transmission'], 1))
    if (
      hasTransmissionId(value) &&
      value.length <= 160 &&
      !/\s/.test(value) &&
      !/^(?:report|relatorio)(?:[_-]|$)/i.test(value)
    ) knownExternalTransmissionIds.add(normalizeText(value))
  })

  const projectByWbs = new Map()
  safeSheets.sourcingPlans.forEach(table => {
    const wbs = normalizeText(table?.projectWBS)
    const projectName = String(table?.projectName ?? '').trim()
    if (wbs && projectName && !projectByWbs.has(wbs)) projectByWbs.set(wbs, projectName)
  })

  // 1. Risco/saturação de fornecedores
  const saturationInfo = createHeaderInfo(safeSheets.saturacao)
  safeSheets.saturacao.slice(saturationInfo.dataStart).forEach(row => {
    if (!Array.isArray(row) || !row.length) return
    const supplier = readField(row, saturationInfo, ['fornecedor', 'supplier'], 0)
    if (!hasValue(supplier)) return
    const saturation = readField(row, saturationInfo, ['saturacao', 'saturacao percentual', 'saturation'], 2)
    const rating = readField(row, saturationInfo, ['nota avaliacao', 'avaliacao', 'rating', 'nota'], 4)
    supRiscoMap.set(String(supplier).trim().toUpperCase(), {
      saturacaoPerc: Number.parseFloat(saturation) || 0,
      nota: rating || 'N/A'
    })
  })

  // 2. Sourcing Plan: cada linha de dados é preservada.
  // A coluna M só define o cartão de transmissão quando o identificador é
  // reconhecido. Quando não é, a linha vai para MATERIAIS DA OPERAÇÃO e o
  // conteúdo original da coluna M permanece guardado no próprio material.
  const importAudit = []

  safeSheets.sourcingPlans.forEach(sourcingTable => {
    const rows = Array.isArray(sourcingTable) ? sourcingTable : sourcingTable?.rows
    const projectName = String(sourcingTable?.projectName ?? '').trim()
    const projectWBS = String(sourcingTable?.projectWBS ?? '').trim()
    if (!Array.isArray(rows) || !rows.length || !projectName) return

    const rangeStartRow = Number(sourcingTable?.rangeStartRow ?? 0)
    const rangeStartColumn = Number(sourcingTable?.rangeStartColumn ?? 0)
    const declaredHeaderRow = Number(sourcingTable?.headerRow ?? 11)
    let headerIndex = declaredHeaderRow - rangeStartRow - 1
    let headerRow = rows[headerIndex]

    // Se a linha indicada pelo importador não contiver um cabeçalho válido,
    // tenta localizar o cabeçalho sem abandonar a tabela inteira.
    const looksLikeHeader = candidate => {
      if (!Array.isArray(candidate)) return false
      const values = candidate.map(normalizeText)
      const hasOperation = values.some(value => ['op', 'operacao', 'operation'].includes(value))
      const hasSourceField = values.some(value => (
        value.includes('material type') ||
        value.includes('tipo de material') ||
        value === 'tipo' ||
        value.includes('transmissao') ||
        value.includes('descricao') ||
        value.includes('quantity') ||
        value.includes('qtde')
      ))
      return hasOperation && hasSourceField
    }

    if (!looksLikeHeader(headerRow)) {
      const detected = createHeaderInfo(rows, 30)
      if (looksLikeHeader(rows[detected.headerRow])) {
        headerIndex = detected.headerRow
        headerRow = rows[headerIndex]
      } else {
        // Sem cabeçalho identificável, processa as linhas desde o início usando
        // as posições fixas do BRB. Não abandona a tabela inteira.
        headerIndex = -1
        headerRow = []
      }
    }

    const rawHeaders = Array.isArray(headerRow) ? headerRow.map(value => unwrapCellValue(value)) : []
    const sourcingInfo = {
      headers: rawHeaders.map(normalizeText),
      headerRow: headerIndex,
      dataStart: headerIndex + 1
    }

    const fallbackIndex = columnNumber => columnNumber - 1 - rangeStartColumn
    const materialTypeByHeader = findColumn(sourcingInfo.headers, ['material type', 'tipo de material', 'tipo', 'type'])
    const operationByHeader = findColumn(sourcingInfo.headers, ['operacao', 'operation', 'codigo da op', 'op'])
    const transmissionByHeader = findColumn(sourcingInfo.headers, ['transmissao', 'id da transmissao', 'transmission', 'transm de desenhos e protocolos'])

    const materialTypeIndex = materialTypeByHeader >= 0 ? materialTypeByHeader : fallbackIndex(2)
    const operationIndex = operationByHeader >= 0 ? operationByHeader : fallbackIndex(3)
    const transmissionIndex = transmissionByHeader >= 0 ? transmissionByHeader : fallbackIndex(13)

    const audit = {
      arquivo: String(sourcingTable?.sourceName ?? projectName),
      aba: String(sourcingTable?.sheetName ?? ''),
      linhasDeDados: 0,
      linhasVazias: 0,
      cabecalhosRepetidos: 0,
      materiaisPreservados: 0,
      semTransmissaoReconhecida: 0,
      semOperacao: 0,
      semClassificacao: 0,
      linksSyncplicityEncontrados: 0,
      linksSyncplicityAssociados: 0
    }

    rows.slice(sourcingInfo.dataStart).forEach((row, rowOffset) => {
      if (!Array.isArray(row) || row.every(value => !hasValue(value))) {
        audit.linhasVazias += 1
        return
      }
      audit.linhasDeDados += 1

      const rawType = materialTypeIndex >= 0 ? row[materialTypeIndex] : ''
      const rawOperation = operationIndex >= 0 ? row[operationIndex] : ''
      const rawTransmissionOriginal = transmissionIndex >= 0
        ? String(unwrapCellValue(row[transmissionIndex]) ?? '').trim()
        : ''
      const rawTransmission = cleanTr(rawTransmissionOriginal)

      // Ignora somente uma repetição inequívoca da linha de cabeçalho; não
      // descarta uma operação apenas por ter um nome incomum.
      const normalizedTypeCell = normalizeText(rawType)
      const normalizedOperation = normalizeText(rawOperation)
      const normalizedTransmission = normalizeText(rawTransmission)
      const repeatedHeader = (
        ['material type', 'tipo de material'].includes(normalizedTypeCell) &&
        ['op', 'operacao', 'operation'].includes(normalizedOperation)
      ) || (
        ['op', 'operacao', 'operation'].includes(normalizedOperation) &&
        normalizedTransmission.includes('transmissao')
      )
      if (repeatedHeader) {
        audit.cabecalhosRepetidos += 1
        return
      }

      const parsedOperation = separarLinhaOperacaoElect(rawOperation)
      const operationValue = hasValue(parsedOperation.operacao)
        ? parsedOperation.operacao
        : '-'
      if (operationValue === '-') audit.semOperacao += 1

      const hasRawTransmission = hasValue(rawTransmission)
      const transmissionKey = normalizeText(rawTransmission)
      const transmissionIsKnown = hasRawTransmission && (
        looksLikeTransmissionId(rawTransmission) ||
        (transmissionKey && knownExternalTransmissionIds.has(transmissionKey))
      )
      if (hasRawTransmission && !transmissionIsKnown) audit.semTransmissaoReconhecida += 1

      const card = getOrCreateSourcingCard(
        projectName,
        '-',
        operationValue,
        transmissionIsKnown ? rawTransmission : '',
        projectWBS
      )

      if (!card) {
        // O nome do projeto vem do arquivo. Se mesmo assim não for possível
        // criar o cartão, registra o problema sem fingir que a linha foi importada.
        audit.semClassificacao += 1
        return
      }

      const excelRow = rangeStartRow + sourcingInfo.dataStart + rowOffset + 1
      const rawValues = row.slice()
      const sourceMeta = {
        sourceName: sourcingTable?.sourceName,
        sheetName: sourcingTable?.sheetName,
        excelRow,
        columnOffset: rangeStartColumn,
        rawHeaders,
        rawValues,
        transmissionValue: rawTransmissionOriginal,
        materialId: `${encodeURIComponent(projectName)}|${encodeURIComponent(String(sourcingTable?.sheetName ?? ''))}|linha-${excelRow}`
      }

      // A coluna N (SYNCPLICITY) guarda o hyperlink do registro do Sourcing Plan.
      // Os links das duas abas (MECH.SPLAN e ELECT.SPLAN) alimentam os campos
      // Link de Desenho 2D e Desenho 3D da Engenharia, sem inventar URLs.
      const syncplicityIndex = findColumn(sourcingInfo.headers, ['syncplicity', 'hyperlink', 'link', 'url'])
      const syncplicityValue = syncplicityIndex >= 0
        ? row[syncplicityIndex]
        : row[fallbackIndex(14)]
      const syncplicityLink = normalizeEngineeringLink(syncplicityValue)
      if (syncplicityLink) {
        audit.linksSyncplicityEncontrados += 1
        const added2D = addEngineeringLink(card.engenharia.mecanica, 'desenho2D', syncplicityValue)
        const added3D = addEngineeringLink(card.engenharia.mecanica, 'desenho3D', syncplicityValue)
        if (added2D || added3D) audit.linksSyncplicityAssociados += 1
      }

      const material = createMaterial(row, sourcingInfo, rawType, card, sourceMeta)
      if (material.tipo === 'Não classificado') audit.semClassificacao += 1

      const target = material.tipo === 'Comercial'
        ? card.materiais.comerciais
        : material.tipo === 'Construtivo'
          ? card.materiais.construtivos
          : card.materiais.naoClassificados

      appendMaterial(target, material)
      audit.materiaisPreservados += 1
    })

    importAudit.push(audit)
  })

  // 3. PCP / Controle Bordo-Máquina.
  // A coluna B desta aba é uma fonte válida de identificação de transmissão.
  // Quando o ID já existe no Sourcing Plan, o PCP apenas complementa o cartão.
  // Quando não existe em nenhuma fonte que criou cartões, criamos um cartão
  // independente, explicitamente agrupado em "SEM PROJETO VINCULADO".
  // Não inventamos projeto/WBS nem descartamos a transmissão por falta de BRB.
  const boardInfo = createHeaderInfo(safeSheets.bordomaquina)
  safeSheets.bordomaquina.slice(boardInfo.dataStart).forEach(row => {
    if (!Array.isArray(row) || row.length < 2) return

    // Coluna B (índice 1): TRANSMISSÃO.
    const transmission = cleanTr(readField(
      row,
      boardInfo,
      ['transmissao', 'id da transmissao', 'transmission'],
      1
    ))
    if (!hasTransmissionId(transmission)) return

    // Coluna C (índice 2): operação, quando informada.
    const operation = readField(row, boardInfo, ['operacao', 'operation'], 2)
    let cards = findCardsByTransmission(transmission)

    if (!cards.length) {
      const standaloneCard = getOrCreateCard(transmission)
      if (!standaloneCard) return

      standaloneCard.projeto = 'SEM PROJETO VINCULADO'
      standaloneCard.projetoWBS = ''
      standaloneCard.linha = '-'
      standaloneCard.linhaOp = '-'
      standaloneCard.operacao = hasValue(operation)
        ? String(unwrapCellValue(operation)).trim()
        : 'N/A'
      standaloneCard.origemCadastro = 'PCP / CONTROLE BORDOMAQUINA'
      cards = [standaloneCard]
    }

    const assemblyLocation = readField(row, boardInfo, ['local de montagem', 'local montagem', 'assembly location'], 4)
    const priority = readField(row, boardInfo, ['prioridade', 'priority'], 5)
    // A data da coluna D (DATA DE ENTREGA) desta aba é o realizado de
    // Bordo-máquina na seção Manufatura. Não é entrega do dispositivo.
    const boardMachineRealizedDate = readDate(readField(
      row,
      boardInfo,
      ['data de entrega', 'data entrega'],
      3
    ))

    const assembly = readField(row, boardInfo, ['montagem mecanica', 'mechanical assembly'], -1)
    const measurement3D = readField(row, boardInfo, ['medicao 3d', 'medicao tridimensional', '3d measurement'], -1)
    const boardMachine = readField(row, boardInfo, ['bordo maquina', 'status bordo maquina'], -1)
    const tests = readField(row, boardInfo, ['inspecao da qualidade', 'inspecao qualidade', 'status testes', 'testes'], 15)
    const planningStatus = readField(row, boardInfo, ['status planejamento manufatura', 'status planejamento'], -1)
    const strategy = readField(row, boardInfo, ['estrategia', 'make or buy', 'make buy'], -1)
    const observation = readField(row, boardInfo, ['observacao', 'observacoes', 'obs'], 16)

    cards.forEach(card => {
      if (hasValue(operation) && isPlaceholder(card.operacao)) {
        card.operacao = String(operation).trim()
      }
      if (hasValue(assemblyLocation)) card.manufatura.localMontagem = String(assemblyLocation).trim()
      if (hasValue(priority)) card.manufatura.prioridade = String(priority).trim()
      if (hasValue(strategy)) card.manufatura.estrategia = String(strategy).trim()
      if (hasValue(assembly)) card.manufatura.montagemMecanica = String(assembly).trim()
      if (hasValue(measurement3D)) card.manufatura.medicao3D = String(measurement3D).trim()
      if (hasValue(boardMachine)) card.manufatura.bordoMaquina = String(boardMachine).trim()
      if (hasValue(tests)) card.manufatura.inspecaoQualidade = String(tests).trim()
      if (hasValue(planningStatus)) card.manufatura.statusPlanejamento = String(planningStatus).trim()
      if (boardMachineRealizedDate) {
        const previousDates = card.manufatura.datasMarcos?.bordoMaquina || EMPTY_TRIPLE()
        card.manufatura.datasMarcos = {
          ...(card.manufatura.datasMarcos || {}),
          bordoMaquina: { ...previousDates, realizado: boardMachineRealizedDate }
        }
      }

      const hasPcpData = [
        boardMachineRealizedDate, tests, observation, assembly, measurement3D,
        boardMachine, planningStatus, strategy, assemblyLocation, priority
      ].some(hasValue)

      if (hasPcpData) {
        card.pcp = {
          ...(card.pcp || {}),
          dataEntregaBordoMaquina: boardMachineRealizedDate || card.pcp?.dataEntregaBordoMaquina || null,
          testes: hasValue(tests) ? String(tests).trim() : (card.pcp?.testes || ''),
          obsPcp: hasValue(observation) ? String(observation).trim() : (card.pcp?.obsPcp || '')
        }
      }

      card.manufatura.marcos = {
        ...(card.manufatura.marcos || {}),
        ...(hasValue(assembly) ? { montagemMecanica: card.manufatura.montagemMecanica } : {}),
        ...(hasValue(measurement3D) ? { medicao3D: card.manufatura.medicao3D } : {}),
        ...(hasValue(boardMachine) ? { bordoMaquina: card.manufatura.bordoMaquina } : {}),
        ...(hasValue(tests) ? { inspecaoQualidade: card.manufatura.inspecaoQualidade } : {}),
        ...(boardMachineRealizedDate
          ? { bordoMaquinaRealizado: boardMachineRealizedDate }
          : {})
      }
    })
  })

  // 4. Follow-up Construtivos: enriquece somente transmissões criadas pelo BRB.
  // O Projeto continua sendo o nome do arquivo BRB; Cliente é armazenado à parte.
  const followInfo = createHeaderInfo(safeSheets.followUp)
  safeSheets.followUp.slice(followInfo.dataStart).forEach(row => {
    if (!Array.isArray(row) || row.length < 5) return

    const transmission = cleanTr(readField(row, followInfo, ['transmissao', 'id da transmissao', 'transmission'], 4))
    const cliente = String(readField(row, followInfo, ['cliente', 'customer', 'client'], 0) ?? '').trim()
    const wbs = String(readField(row, followInfo, ['wbs', 'projeto wbs', 'estrutura analitica'], 1) ?? '').trim()
    const projectName = projectByWbs.get(normalizeText(wbs)) || ''
    const { operacao } = readLineAndOperation(row, followInfo, 2)
    const descricao = String(readField(row, followInfo, ['descricao', 'description', 'operation description'], 3) ?? '').trim()
    const fornecedorName = String(readField(row, followInfo, ['fornecedor', 'supplier', 'fabricante'], 11) ?? '').trim().toUpperCase()
    const risk = supRiscoMap.get(fornecedorName) || { saturacaoPerc: 0, nota: 'N/A' }

    const matchingCards = findCardsByTransmission(transmission, wbs)
    if (!matchingCards.length) return

    matchingCards.forEach(card => {
      if (hasValue(cliente) && !isPlaceholder(cliente)) card.cliente = cliente
      if (projectName) card.projeto = projectName
      if (hasValue(wbs) && !isPlaceholder(wbs)) card.projetoWBS = wbs

      // A Linha permanece "-" até que exista uma coluna própria na fonte.
      // O Follow-up Construtivo pode complementar somente a Operação, se vazia.
      card.linha = '-'
      card.linhaOp = '-'
      if (isPlaceholder(card.operacao) && hasValue(operacao) && !isPlaceholder(operacao)) {
        card.operacao = operacao
      }
      if ((isPlaceholder(card.descricao) || card.descricao === 'S/ Descrição') && descricao) {
        card.descricao = descricao
      }
      // Quantidade é dado de origem: zero e textos também são valores válidos.
      // Só substituímos a quantidade atual quando o Follow-up realmente traz conteúdo.
      const followUpQuantity = readField(row, followInfo, ['quantidade', 'qtd', 'quantity'], 5)
      if (hasValue(followUpQuantity)) card.qtd = followUpQuantity

      const strategy = readField(row, followInfo, ['estrategia', 'make or buy', 'make buy'], 8)
      if (hasValue(strategy)) card.manufatura.estrategia = String(strategy).trim()

      card.construtivo = {
        ...(card.construtivo || {}),
        rev: readField(row, followInfo, ['revisao', 'revision', 'rev'], 5) || card.construtivo?.rev || '-',
        makeBuy: strategy || card.construtivo?.makeBuy || '-',
        fornecedor: fornecedorName || card.construtivo?.fornecedor || '-',
        inicio: readDate(readField(row, followInfo, ['inicio', 'data inicio', 'start date'], 9)) || card.construtivo?.inicio || null,
        entregaForn: readDate(readField(row, followInfo, ['entrega fornecedor', 'data entrega fornecedor', 'entrega prevista'], 12)) || card.construtivo?.entregaForn || null,
        reprog: readDate(readField(row, followInfo, ['reprogramacao', 'data reprogramacao'], 14)) || card.construtivo?.reprog || null,
        entregaMfg: readDate(readField(row, followInfo, ['entrega manufatura', 'data entrega comau', 'entrega comau'], -1)) || card.construtivo?.entregaMfg || null,
        statusSys: String(readField(row, followInfo, ['status', 'status sistema', 'status follow up'], 15) ?? card.construtivo?.statusSys ?? '').trim(),
        valorTot: readField(row, followInfo, ['valor total', 'valor ordem'], 16) ?? card.construtivo?.valorTot ?? 0,
        respFollow: readField(row, followInfo, ['responsavel follow up', 'resp follow', 'responsavel'], 18) || card.construtivo?.respFollow || '-',
        nf: readField(row, followInfo, ['nota fiscal', 'nf'], 19) || card.construtivo?.nf || '-',
        comercialResp: readField(row, followInfo, ['responsavel comercial', 'comprador'], 20) || card.construtivo?.comercialResp || '-',
        status: readField(row, followInfo, ['status liberacao', 'status'], 21) || card.construtivo?.status || '-',
        localEnt: readField(row, followInfo, ['local montagem', 'local entrega', 'local'], 22) || card.construtivo?.localEnt || '-',
        obs: readField(row, followInfo, ['observacao', 'observacoes', 'obs'], 7) || card.construtivo?.obs || '',
        des2D: readEngineeringValue(row, followInfo, ['desenho 2d', 'projeto 2d'], 24) || card.construtivo?.des2D || 'Não mapeado',
        des3D: readEngineeringValue(row, followInfo, ['desenho 3d', 'projeto 3d'], 25) || card.construtivo?.des3D || 'Não mapeado',
        dtNecessidade: readDate(readField(row, followInfo, ['data necessidade', 'dt necessidade'], 27)) || card.construtivo?.dtNecessidade || null,
        rc: String(readField(row, followInfo, ['numero da rc', 'n da rc', 'aj num ra', 'rc'], 35) ?? card.construtivo?.rc ?? '').trim(),
        dtRc: readDate(readField(row, followInfo, ['data rc', 'dt rc', 'emissao rc'], 36)) || card.construtivo?.dtRc || null,
        oc: String(readField(row, followInfo, ['numero da po', 'n da po', 'po', 'oc'], 37) ?? card.construtivo?.oc ?? '').trim(),
        dtOc: readDate(readField(row, followInfo, ['data po', 'data pedido', 'dt po', 'dt oc'], 38)) || card.construtivo?.dtOc || null
      }

      // Este Follow-up alimenta Construtivos; Engenharia vem do BRB.
      const mechanicalList = readEngineeringValue(row, followInfo, ['lista de materiais mecanicos', 'lista materiais mecanicos', 'bom mecanica'])
      if (hasValue(mechanicalList)) card.construtivo.listaMatMec = mechanicalList

      card.riscoFornecedor = risk
    })
  })

  // 5. Transmissões em planejamento (PCP): somente complemento de cartões
  // já existentes. Esta aba nunca cria cartões nem define projeto/hierarquia.
  safeSheets.planejamento.forEach(planningTable => {
    const planningInfo = createHeaderInfo(planningTable)
    planningTable.slice(planningInfo.dataStart).forEach(row => {
      if (!Array.isArray(row) || row.length < 3) return
      const transmission = cleanTr(readField(row, planningInfo, ['transmissao', 'transmission'], 2))
      const matchingCards = findCardsByTransmission(transmission)
      if (!matchingCards.length) return

      const supplier = readField(row, planningInfo, ['fornecedor', 'supplier'], 5)
      const expectedDelivery = readDate(readField(row, planningInfo, ['data de entrega prevista', 'entrega prevista'], 6))
      const planningStatus = readField(row, planningInfo, ['status'], 4)

      matchingCards.forEach(card => {
        if (hasValue(supplier)) card.manufatura.fornecedorPlanejamento = String(supplier).trim()
        // Preserva a data da aba de planejamento como dado de origem, mas a
        // linha "Entrega do dispositivo" permanece intencionalmente em branco.
        if (expectedDelivery) {
          card.manufatura.dataEntregaPrevistaPlanejamento = expectedDelivery
          card.pcp = {
            ...(card.pcp || {}),
            dataEntregaPrevistaPlanejamento: expectedDelivery
          }
        }
        if (hasValue(planningStatus)) card.manufatura.statusPlanejamento = String(planningStatus).trim()
      })
    })
  })

  // 6. Follow-up Comercial SAP: indexa OC/SAP para enriquecimento somente quando
  // houver correspondência exata com o material do Sourcing Plan. Não replica
  // pedidos por todo o projeto usando apenas o prefixo do PEP.
  const commercialRows = []
  safeSheets.comerciaisSap.forEach(table => {
    const commercialInfo = createHeaderInfo(table)
    table.slice(commercialInfo.dataStart).forEach(row => {
      if (!Array.isArray(row) || row.length < 8) return
      const po = readField(row, commercialInfo, ['pedidos de compra', 'numero da po', 'po'], 2)
      const sapId = readField(row, commercialInfo, ['num sap', 'numero sap', 'sap'], 10)
      if (!hasValue(po) && !hasValue(sapId)) return
      commercialRows.push({
        po: String(po ?? '').trim(),
        sapId: String(sapId ?? '').trim(),
        fornecedor: String(readField(row, commercialInfo, ['fornecedor', 'supplier'], 8) ?? '').trim(),
        fabricante: String(readField(row, commercialInfo, ['nome do fabricante', 'fabricante'], 9) ?? '').trim(),
        descricao: String(readField(row, commercialInfo, ['descricao do material', 'descricao', 'material'], 11) ?? '').trim(),
        qtdFornecida: readField(row, commercialInfo, ['quantidade fornecida'], 14),
        qtdPendente: readField(row, commercialInfo, ['quantidade pendente'], 15),
        dataEntregaPedido: readDate(readField(row, commercialInfo, ['data de entrega do pedido'], 16)),
        nf: readField(row, commercialInfo, ['nota fiscal', 'nf'], 28),
        dataNotaFiscal: readDate(readField(row, commercialInfo, ['data de emissao da nota'], 39)),
        statusCompra: readField(row, commercialInfo, ['status'], 43),
        elementoPEP: readField(row, commercialInfo, ['elemento pep'], 24),
        centroCusto: readField(row, commercialInfo, ['nome centro de custo'], 52),
        observacoes: readField(row, commercialInfo, ['observacoes'], 36)
      })
    })
  })

  // 7. Abas legadas Comerciais/PRPO (mantidas como compatibilidade)
  const processLegacyCommercialSheet = (sheet) => {
    if (!Array.isArray(sheet) || sheet.length === 0) return
    const info = createHeaderInfo(sheet)
    sheet.slice(info.dataStart).forEach(row => {
      if (!Array.isArray(row) || row.length < 2) return
      const transmission = cleanTr(readField(row, info, ['transmissao', 'id da transmissao', 'transmission'], 0))
      if (!transmission || normalizeText(transmission).includes('transmissao')) return

      const card = getOrCreateCard(transmission)
      const material = {
        id: `${transmission}-legacy-${card.materiais.comerciais.length + 1}`,
        tipo: 'Comercial',
        tag: null,
        qtd: readField(row, info, ['quantidade', 'qtd', 'quantity'], 4) ?? '',
        descricao: String(readField(row, info, ['descricao', 'description', 'material'], 1) ?? '').trim(),
        referencia: String(readField(row, info, ['referencia', 'reference', 'part number', 'pn'], 2) ?? '').trim(),
        fabricante: String(readField(row, info, ['fabricante', 'manufacturer', 'brand'], -1) ?? '').trim(),
        fornecedor: String(readField(row, info, ['fornecedor', 'supplier', 'vendor'], 11) ?? '').trim(),
        statusLiberacao: String(readField(row, info, ['status liberacao', 'status da liberacao', 'release status'], -1) ?? '').trim(),
        rc: String(readField(row, info, ['numero da rc', 'n da rc', 'aj num ra', 'rc'], 5) ?? '').trim(),
        po: String(readField(row, info, ['numero da po', 'n da po', 'po', 'oc'], 9) ?? '').trim(),
        datas: {
          liberacao: EMPTY_TRIPLE(),
          insercaoTarefa: EMPTY_TRIPLE(),
          requisicao: EMPTY_TRIPLE(),
          pedido: EMPTY_TRIPLE()
        },
        datasComplementares: EMPTY_EXTERNAL_DATES(),
        nf: readField(row, info, ['nota fiscal', 'nf'], 13) || '',
        pull: readField(row, info, ['pull', 'pull system'], 14) || ''
      }
      appendMaterial(card.materiais.comerciais, material)

      const freight = readField(row, info, ['incoterm', 'frete'], 21)
      const costCenter = readField(row, info, ['centro de custo', 'wbs'], 19)
      const cargoDate = readDate(readField(row, info, ['data presenca carga', 'presenca carga'], 25))
      if (hasValue(freight)) card.logisticaAdvanced.frete = freight
      if (hasValue(costCenter)) card.logisticaAdvanced.cc = costCenter
      if (cargoDate) card.logisticaAdvanced.presencaCarga = cargoDate
    })
  }

  safeSheets.comerciais.forEach(processLegacyCommercialSheet)
  if (safeSheets.prpo.length) processLegacyCommercialSheet(safeSheets.prpo)

  // Enriquecimento comercial por NUM SAP exato. Quando há mais de um
  // pedido para o mesmo SAP, a OC exata é necessária para evitar associação ambígua.
  if (commercialRows.length) {
    const bySapId = new Map()
    commercialRows.forEach(entry => {
      const sapKey = normalizeText(entry.sapId)
      if (!sapKey) return
      const matches = bySapId.get(sapKey) || []
      matches.push(entry)
      bySapId.set(sapKey, matches)
    })

    trMap.forEach(card => {
      ;['comerciais', 'construtivos'].forEach(category => {
        card.materiais[category].forEach(material => {
          const sapKey = normalizeText(material.sapId)
          if (!sapKey) return

          const matches = bySapId.get(sapKey) || []
          if (!matches.length) return

          const poKey = normalizeText(material.po)
          let entry = null

          if (poKey) {
            const poMatches = matches.filter(item => normalizeText(item.po) === poKey)
            if (poMatches.length === 1) entry = poMatches[0]
          }

          // Sem OC, só aplicamos o dado quando o NUM SAP possui um único
          // registro comercial, evitando cruzar pedidos distintos.
          if (!entry && matches.length === 1) entry = matches[0]
          if (!entry) return

          material.fornecedor = entry.fornecedor || material.fornecedor
          material.fabricante = entry.fabricante || material.fabricante
          material.nf = entry.nf || material.nf || ''
          material.sap = entry.sapId
          material.po = material.po || entry.po
          material.qtdFornecida = entry.qtdFornecida
          material.qtdPendente = entry.qtdPendente
          material.dataEntregaPedido = entry.dataEntregaPedido
          material.dataNotaFiscal = entry.dataNotaFiscal
          material.statusCompra = entry.statusCompra
          material.elementoPEP = entry.elementoPEP
          material.centroCusto = entry.centroCusto
          material.observacoesCompra = entry.observacoes
        })
      })
    })
  }

  // 8. Engenharia: somente associa linhas cujo identificador de transmissão
  // coincide exatamente com um cartão já criado. O arquivo de Engenharia traz
  // códigos de OP/PEP e itens, mas não é seguro deduzir a transmissão pelo projeto.
  const processEngineeringTables = (tables, groupKey) => {
    tables.forEach(table => {
      const info = createHeaderInfo(table, 20)
      table.slice(info.dataStart).forEach(row => {
        if (!Array.isArray(row) || row.length === 0) return
        const sourceTransmission = cleanTr(readField(
          row,
          info,
          ['transmissao', 'id da transmissao', 'transm de desenhos e protocolos'],
          -1
        ))
        if (!hasTransmissionId(sourceTransmission)) return
        const card = Array.from(trMap.values()).find(item => normalizeText(item.id) === normalizeText(sourceTransmission))
        if (!card) return

        ENGINEERING_DELIVERABLES[groupKey].forEach(config => {
          const incoming = readEngineeringDeliverable(row, info, config)
          const hasIncoming = hasValue(incoming.valor) || incoming.link || Object.values(incoming.datas).some(Boolean)
          if (hasIncoming) mergeEngineeringDeliverable(card.engenharia[groupKey], config.key, incoming)
        })
      })
    })
  }

  processEngineeringTables(safeSheets.engenhariaMecanica, 'mecanica')
  processEngineeringTables(safeSheets.engenhariaControls, 'controls')

  // 9. Fallback construtivo para transmissões que ainda não têm a linha do Sourcing Plan
  trMap.forEach(card => {
    if (card.construtivo && card.materiais.construtivos.length === 0) {
      const constructive = card.construtivo
      card.materiais.construtivos.push({
        id: `${card.id}-construtivo-followup`,
        tipo: 'Construtivo',
        tag: null,
        qtd: card.qtd,
        descricao: card.descricao,
        referencia: constructive.rev || '',
        fabricante: '',
        fornecedor: constructive.fornecedor || '',
        statusLiberacao: constructive.statusSys || constructive.status || '',
        rc: constructive.rc || '',
        po: constructive.oc || '',
        datas: {
          liberacao: EMPTY_TRIPLE(),
          insercaoTarefa: EMPTY_TRIPLE(),
          requisicao: { ...EMPTY_TRIPLE(), realizado: constructive.dtRc },
          pedido: { ...EMPTY_TRIPLE(), realizado: constructive.dtOc }
        },
        datasComplementares: EMPTY_EXTERNAL_DATES()
      })
    }
  })

  // 7. Status individuais das quatro classes (não existe status global)
  const processedData = Array.from(trMap.values()).map(card => {
    // Regra atual: ainda não há coluna de Linha. Todos os cartões exibem '-'.
    card.linha = '-'
    card.linhaOp = '-'

    const mechanicalStatus = statusFromValues([
      card.construtivo?.des2D,
      card.construtivo?.des3D,
      card.construtivo?.listaMatMec,
      card.pcp?.listaMatMec
    ])
    const controlsStatus = statusFromValues([
      card.pcp?.projEle,
      card.pcp?.listaMatControls,
      card.pcp?.projTop,
      card.pcp?.listaIdent,
      card.pcp?.layoutCalha
    ])

    // O status de Comerciais/Construtivos acompanha as datas Planejado,
    // Previsto e Realizado dos marcos; não usa apenas a existência de RC/PO.
    const commercialStatus = getMaterialCollectionStatus(card.materiais.comerciais)
    const constructiveStatus = getMaterialCollectionStatus(card.materiais.construtivos)

    // Só considera etapas reais de manufatura. A existência de um objeto PCP,
    // por si só, não significa que a etapa esteja em andamento ou concluída.
    const manufacturingValues = [
      card.manufatura.montagemMecanica,
      card.manufatura.medicao3D,
      card.manufatura.bordoMaquina,
      card.manufatura.inspecaoQualidade,
      card.pcp?.testes,
      card.manufatura.statusPlanejamento
    ]
    const manufacturingHasData = manufacturingValues.some(value => !isPlaceholder(value))
    const manufacturingStatus = manufacturingHasData
      ? statusFromValues(manufacturingValues)
      : 'Vazio'

    return {
      ...card,
      subStages: { EngMecanica: mechanicalStatus, EngControls: controlsStatus },
      stages: {
        Engenharia: aggregateStatuses([mechanicalStatus, controlsStatus]),
        Comerciais: commercialStatus,
        Construtivos: constructiveStatus,
        Manufatura: manufacturingStatus
      }
    }
  })

  const uniqueProjetos = new Set(processedData.map(card => card.projeto).filter(value => value && value !== 'N/A'))
  const uniqueLinhas = new Set(processedData.map(card => card.linha).filter(value => value && value !== 'N/A'))
  const uniqueOperacoes = new Set(processedData.map(card => card.operacao).filter(value => value && value !== 'N/A'))

  return { processedData, uniqueProjetos, uniqueLinhas, uniqueOperacoes, importAudit }
}

export const DEMO_SHEETS = {
  saturacao: [
    ['Fornecedor', '', 'Saturação %', '', 'Nota Avaliação'],
    ['MEC SYSTEMS', '', '0.85', '', '0.92'],
    ['AR SANTOS', '', '0.95', '', '0.81'],
    ['IMECOR', '', '0.45', '', '0.96']
  ],
  bordomaquina: [
    ['ID', 'TRANSMISSÃO', 'OPERAÇÃO', 'DATA ENTREGA DISPOSITIVO', 'LOCAL', 'PRIO', 'PROJ ELE', 'PROJ PNEU', 'PROJ TOP', 'MAT ELE', 'MAT PNEU', 'MISC', 'PLACA', 'ETIQ', 'QR', 'TESTES', 'OBS'],
    [1, 'VW427-PATAGONIA-AUFBAU-0035-2025', 'OP10', 46000, 'Betim', 'N', 'Liberado', 'Liberado', 'N/A', '1', '1', 'Ok', 'Fixada', 'Colado', 'Gerado', 'Testes OK', 'Sem Pendências'],
    [2, 'VW247-PATAGONIA-BODYSIDE-0001-2025', 'OP20', 46050, 'Santo André', 'S', 'Em Análise', 'Não liberado', 'N/A', '0.2', '0', 'Pendente', '-', '-', '-', 'Pendente', 'Aguardando Mat.'],
    [3, 'STL-PSA-BB21-JJ-PCK01-0102-2024', 'OP25', '04/02/2026', 'Betim', 'N', 'Liberado', 'Liberado', 'N/A', '1', '1', 'Ok', 'Fixada', 'Colado', 'Gerado', 'Testes OK', 'Apenas PCP']
  ],
  followUp: [
    [],
    ['VW', 'BRBCBBB35', 'AUFBAU', 'DISPOSITIVO INDEX', 'VW427-PATAGONIA-AUFBAU-0035-2025', '1', 'Date', 'Aprovado GQ', 'Make', '45500', 'OC', 'MEC SYSTEMS', '45600', '45605', '45610', '100% Concluído', '15000', '120', 'Ana', '123', 'Vic', 'Ok', 'Betim', ''],
    ['VW', 'BRBCBBB35', 'BODYSIDE', 'GRAMPO PNEUMATICO', 'VW247-PATAGONIA-BODYSIDE-0001-2025', '0', 'Date', 'Máquina CNC Quebrou', 'Buy', '45550', 'OC', 'AR SANTOS', '45620', '45625', '45640', 'Atrasado', '8400', '45', 'Rudnei', '-', 'Jes', 'Fail', 'S.André', '1'],
    ['RENAULT', 'BRBCBBB37', 'STW', 'SUPORTE BASE', 'BB37-VW-ANCH-STW-UB2-0002-2025', '2', 'Date', 'Nenhuma obs.', 'Make/Buy', '45550', 'OC', 'IMECOR', '45620', '45625', '45640', 'Em andamento', '1200', '15', 'Kaio', '-', 'Vic', 'Ok', 'S.André', 'MÁXIMA']
  ],
  comerciais: [
    [[], ['VW427-PATAGONIA-AUFBAU-0035-2025', 'SENSOR M12', 'PN123', 'D', '4', 'RC1', 'x', 'x', 'x', 'OC1', 'x', 'FORN', 45600, 'NF12', 'PULL99']],
    [[], ['VW247-PATAGONIA-BODYSIDE-0001-2025', 'CILINDRO 50MM', 'CIL50', 'D', '2', 'RC2', 'x', 'x', 'x', '', 'x', 'FORN', 45630, '', '']]
  ],
  prpo: [
    [],
    ['VW427-PATAGONIA-AUFBAU-0035-2025', 'SENSOR M12', 'PN123', 'D', '4', 'RC1', 'x', 'x', 'x', 'OC1', 'x', 'FORN', 45600, 'NF12', 'PULL99', '', '', '', '', 'BRBC-CC1', '', 'CIF', '', '', '', 45590]
  ],
  sourcingPlans: [[
    ['Tipo', 'Qtd', 'Descrição', 'Referência', 'Fabricante', 'Status da liberação', 'Nº da RC', 'Nº da PO', 'Liberação Plan', 'Liberação Prev', 'Liberação Real', 'Linha', 'Transmissão'],
    ['Comercial', 4, 'Sensor M12', 'PN123', 'Phoenix Contact', 'Liberado', 'RC-001', 'PO-001', 46000, 46010, 46005, 'AUFBAU', 'VW427-PATAGONIA-AUFBAU-0035-2025'],
    ['Construtivo', 2, 'Suporte de fixação', 'SUP-002', '', 'Em cotação', 'RC-002', '', 46000, 46020, '', 'STW', 'BB37-VW-ANCH-STW-UB2-0002-2025'],
    ['Antecipação', 1, 'Conector M12 antecipado', 'PN-ANT-1', 'Phoenix Contact', 'Liberado', 'RC-003', 'PO-003', 46000, 46002, 46001, 'AUFBAU', 'VW427-PATAGONIA-AUFBAU-0035-2025'],
    ['Já antecipado', 3, 'Cabo já antecipado', 'PN-ANT-2', 'Siemens', 'Liberado', 'RC-004', 'PO-004', 46000, 46001, 46001, 'AUFBAU', 'VW427-PATAGONIA-AUFBAU-0035-2025']
  ]]
}
