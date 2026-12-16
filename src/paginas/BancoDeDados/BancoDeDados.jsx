import { useEffect, useMemo, useRef, useState } from 'react'
import * as XLSX from 'xlsx'
import {
  ArrowLeft, ArrowRight, Upload, Database, FileSpreadsheet, Table, List,
  Search, Download, Trash2, ChevronLeft, ChevronRight, X, CheckCircle2,
  AlertCircle, RefreshCw, FolderOpen
} from 'lucide-react'
import './BancoDeDados.css'

const DB_NAME = 'supply-chain-tracker-admin'
const STORE = 'tabelas'
const PAGE_SIZES = [25, 50, 100]
const SOURCES = [
  ['comerciais', 'Comerciais'],
  ['construtivos', 'Construtivos'],
  ['engenharia', 'Engenharia'],
  ['manufatura', 'Manufatura'],
  ['sourcing', 'Sourcing Plan']
]

const normalize = value => String(value ?? '')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[_-]+/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ').replace(/\s+/g, ' ').trim()

function identifySource(fileName) {
  const name = normalize(fileName)
  if (name.includes('follow up comerciais') || name.includes('follow up comercial')) return { key: 'comerciais', label: 'Comerciais' }
  if (name.includes('construtivo')) return { key: 'construtivos', label: 'Construtivos' }

  // Os arquivos BRB são os Sourcing Plans do projeto. Essa regra precisa vir
  // antes de "main line" e "ncp", que também aparecem no nome desses arquivos.
  if (name.startsWith('brb') || name.includes('sourcing plan') || name.includes('sourcingplan')) {
    return { key: 'sourcing', label: 'Sourcing Plan' }
  }

  if (name.includes('main line') || name.includes('ncp') || name.includes('brbcbbb42')) return { key: 'engenharia', label: 'Engenharia' }
  if (name.includes('pcp manufacturing') || name.includes('pcp manufatura')) return { key: 'manufatura', label: 'Manufatura' }
  return null
}

function findSheet(names, aliases) {
  const byName = new Map(names.map(name => [normalize(name), name]))
  for (const alias of aliases) {
    const found = byName.get(normalize(alias))
    if (found) return found
  }
  return null
}

function getSheetDefinitions(workbook, source) {
  const names = workbook.SheetNames || []
  const output = []
  const add = (name, title, kind = 'principal', headerRow = null) => {
    if (name && !output.some(item => item.name === name)) output.push({ name, title, kind, headerRow })
  }

  if (source.key === 'comerciais') {
    const snapshots = names.filter(name => {
      const normalized = normalize(name)
      return normalized.startsWith('follow up sap') && !/backup|bkp|copia/.test(normalized)
    })
    const dateValue = name => {
      const match = normalize(name).match(/(\d{1,2})\s+(\d{1,2})$/)
      return match ? Number(match[2]) * 100 + Number(match[1]) : -1
    }
    const latest = snapshots.sort((a, b) => dateValue(b) - dateValue(a))[0] || findSheet(names, ['Follow Up_SAP'])
    add(latest, 'Acompanhamento comercial', 'principal', 5)
  }

  if (source.key === 'construtivos') {
    add(findSheet(names, ['Follow up']), 'Follow-up construtivos', 'principal', 2)
    add(findSheet(names, ['Saturação', 'Saturacao']), 'Saturação de fornecedores', 'apoio', 2)
    add(findSheet(names, ['Responsáveis', 'Responsaveis']), 'Responsáveis por fornecedor', 'apoio', 1)
  }

  if (source.key === 'engenharia') {
    add(findSheet(names, ['ELECT.SPLAN']), 'Planejamento de Engenharia — Elétrica', 'principal', 11)
    add(findSheet(names, ['MECH.SPLAN']), 'Planejamento de Engenharia — Mecânica', 'principal', 11)
    add(findSheet(names, ['SPLAN.(SITEMFT)']), 'Planejamento Site / Manufacturing', 'apoio', 11)
  }

  if (source.key === 'manufatura') {
    add(findSheet(names, ['CONTROLE BORDOMAQUINA', 'CONTROLE BORDO MAQUINA']), 'Controle Bordo-Máquina', 'principal', 3)
    add(findSheet(names, ['TRANSMISSÕES EM PLANEJAMENTO', 'TRANSMISSOES EM PLANEJAMENTO']), 'Transmissões em planejamento', 'apoio', 5)
    add(findSheet(names, ['CONTROLE DE GARGALO']), 'Controle de gargalo', 'apoio', 2)
  }

  if (source.key === 'sourcing') {
    // As duas abas do BRB compõem a hierarquia do projeto:
    // ELECT.SPLAN e MECH.SPLAN possuem OP. na coluna C e transmissão na M.
    add(findSheet(names, ['ELECT.SPLAN']), 'Sourcing Plan — ELECT.SPLAN', 'principal', 11)
    add(findSheet(names, ['MECH.SPLAN']), 'Sourcing Plan — MECH.SPLAN', 'principal', 11)
  }

  return output
}

function cellText(value) {
  if (value == null) return ''
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toLocaleDateString('pt-BR')
  if (typeof value === 'object') {
    if ('v' in value) return cellText(value.v)
    if ('value' in value) return cellText(value.value)
    return JSON.stringify(value)
  }
  return String(value).replace(/\u0000/g, '').trim()
}

function findHeaderRow(rows) {
  let best = -1
  let bestScore = -1
  for (let i = 0; i < Math.min(rows.length, 40); i += 1) {
    const values = (rows[i] || []).map(cellText).filter(Boolean)
    if (values.length < 3) continue
    const textCount = values.filter(value => /[a-zá-ú]/i.test(value)).length
    const uniqueCount = new Set(values.map(normalize)).size
    const score = values.length * 10 + textCount * 2 + uniqueCount * .1
    if (score > bestScore) { best = i; bestScore = score }
  }
  return best
}

function buildTable(workbook, file, source, definition) {
  const sheet = workbook.Sheets?.[definition.name]
  if (!sheet?.['!ref']) return null

  const range = XLSX.utils.decode_range(sheet['!ref'])
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '', raw: false, blankrows: true })

  // Preserva a aba original completa, incluindo cabeçalhos agrupados e
  // valores originais. O processador do Monitoramento usa rawRows para
  // reconstruir corretamente os dados de cada fonte.
  const rawRows = XLSX.utils.sheet_to_json(sheet, {
    header: 1,
    defval: '',
    blankrows: true
  })

  // Mantém hyperlinks HTTP(S) como objetos { value, link }, sem perder
  // o conteúdo original das células.
  rawRows.forEach((row, rowIndex) => {
    if (!Array.isArray(row)) return

    row.forEach((cellValue, columnIndex) => {
      const address = XLSX.utils.encode_cell({
        r: range.s.r + rowIndex,
        c: range.s.c + columnIndex
      })
      const sourceCell = sheet[address]
      const linkTarget = sourceCell?.l?.Target || sourceCell?.l?.target || sourceCell?.l?.Href || sourceCell?.l?.href

      if (linkTarget && /^https?:\/\//i.test(String(linkTarget).trim())) {
        row[columnIndex] = {
          value: cellValue,
          link: String(linkTarget).trim()
        }
      }
    })
  })

  // Usa a linha de cabeçalho conhecida para cada aba real.
  // Para arquivos diferentes/abas não mapeadas, procura automaticamente.
  const headerIndex = Number.isInteger(definition.headerRow)
    ? definition.headerRow - range.s.r - 1
    : findHeaderRow(rows)
  if (headerIndex < 0 || headerIndex >= rows.length) return null

  let columnCount = (rows[headerIndex] || []).length
  for (let i = headerIndex + 1; i < rows.length; i += 1) columnCount = Math.max(columnCount, (rows[i] || []).length)
  columnCount = Math.min(Math.max(columnCount, 1), 120)

  const used = new Map()
  const columns = Array.from({ length: columnCount }, (_, index) => {
    const base = cellText(rows[headerIndex]?.[index]) || `Coluna ${index + 1}`
    const count = (used.get(base) || 0) + 1
    used.set(base, count)
    return count === 1 ? base : `${base} (${count})`
  })

  const records = []
  for (let i = headerIndex + 1; i < rows.length; i += 1) {
    const values = Array.from({ length: columnCount }, (_, col) => cellText(rows[i]?.[col]))
    if (values.some(Boolean)) records.push({ rowNumber: range.s.r + i + 1, values })
  }

  const sheetKey = normalize(definition.name).replace(/\s+/g, '-')
  const fileKey = encodeURIComponent(String(file.name || '').replace(/\.[^.]+$/, '').trim().toLocaleLowerCase()) || 'arquivo'
  return {
    // Uma chave por arquivo/projeto impede que a importação de outro BRB
    // sobrescreva os dados de um projeto já armazenado.
    id: `${source.key}__${fileKey}__${sheetKey}`,
    sourceKey: source.key,
    sourceLabel: source.label,
    sourceName: file.name,
    sheetName: definition.name,
    title: definition.title,
    kind: definition.kind,
    importedAt: new Date().toISOString(),
    headerRow: range.s.r + headerIndex + 1,
    rangeStartRow: range.s.r,
    rangeStartColumn: range.s.c,
    columns,
    records,
    rawRows,
    rowCount: records.length,
    columnCount: columns.length
  }
}

function openDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('Armazenamento local indisponível neste navegador.'))
    const request = indexedDB.open(DB_NAME, 1)
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error || new Error('Não foi possível abrir o armazenamento local.'))
  })
}

async function readSavedTables() {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const request = db.transaction(STORE, 'readonly').objectStore(STORE).getAll()
    request.onsuccess = () => { db.close(); resolve(request.result || []) }
    request.onerror = () => { db.close(); reject(request.error) }
  })
}

async function saveTables(tables, replaceSourceNames = []) {
  if (!tables.length) return
  const db = await openDb()
  const namesToReplace = new Set(replaceSourceNames.map(normalize))

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    const store = tx.objectStore(STORE)
    const request = store.getAll()

    request.onsuccess = () => {
      // Se o mesmo arquivo era reconhecido anteriormente como Engenharia,
      // remove também as tabelas antigas dele antes de salvar a versão BRB.
      ;(request.result || []).forEach(saved => {
        if (namesToReplace.has(normalize(saved.sourceName))) store.delete(saved.id)
      })
      tables.forEach(table => store.put(table))
    }

    request.onerror = () => tx.abort()
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error || new Error('Falha ao salvar os dados localmente.')) }
    tx.onabort = () => { db.close(); reject(tx.error || new Error('Falha ao atualizar as tabelas locais.')) }
  })
}

async function removeSavedTable(id) {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).delete(id)
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

async function clearSavedTables() {
  const db = await openDb()
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite')
    tx.objectStore(STORE).clear()
    tx.oncomplete = () => { db.close(); resolve() }
    tx.onerror = () => { db.close(); reject(tx.error) }
  })
}

function downloadCsv(table) {
  const quote = value => `"${String(value ?? '').replace(/"/g, '""')}"`
  const csv = [table.columns.map(quote).join(';'), ...table.records.map(row => row.values.map(quote).join(';'))].join('\r\n')
  const url = URL.createObjectURL(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }))
  const link = document.createElement('a')
  link.href = url
  link.download = `${normalize(table.title).replace(/\s+/g, '-') || 'tabela'}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

function importedDate(value) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '—' : date.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })
}

export default function BancoDeDados({ onBack, onSendToDashboard, onClearMonitoringData, hasMonitoringData = false }) {
  const inputRef = useRef(null)
  const [tables, setTables] = useState([])
  const [selectedId, setSelectedId] = useState('')
  const [selectedRow, setSelectedRow] = useState(null)
  const [sourceFilter, setSourceFilter] = useState('todos')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(25)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [sendingToDashboard, setSendingToDashboard] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [error, setError] = useState('')
  const [storageWarning, setStorageWarning] = useState('')
  const [importSummary, setImportSummary] = useState(null)

  useEffect(() => {
    let active = true
    readSavedTables()
      .then(saved => {
        if (!active) return
        saved.sort((a, b) => a.sourceLabel.localeCompare(b.sourceLabel, 'pt-BR'))
        setTables(saved)
        setSelectedId(saved[0]?.id || '')
      })
      .catch(err => active && setStorageWarning(err.message))
      .finally(() => active && setLoading(false))
    return () => { active = false }
  }, [])

  const visibleTables = useMemo(() => sourceFilter === 'todos'
    ? tables
    : tables.filter(table => table.sourceKey === sourceFilter), [tables, sourceFilter])
  const currentTable = tables.find(table => table.id === selectedId) || null
  const foundRows = useMemo(() => {
    if (!currentTable) return []
    const term = normalize(search)
    return term
      ? currentTable.records.filter(row => normalize(row.values.join(' ')).includes(term))
      : currentTable.records
  }, [currentTable, search])

  const pages = Math.max(1, Math.ceil(foundRows.length / pageSize))
  const currentPage = Math.min(page, pages)
  const start = (currentPage - 1) * pageSize
  const rowsOnPage = foundRows.slice(start, start + pageSize)
  const selectedRecord = currentTable?.records.find(row => row.rowNumber === selectedRow) || null

  const totals = useMemo(() => ({
    sources: new Set(tables.map(table => table.sourceKey)).size,
    tables: tables.length,
    rows: tables.reduce((sum, table) => sum + table.rowCount, 0),
    columns: tables.reduce((sum, table) => sum + table.columnCount, 0)
  }), [tables])

  useEffect(() => { setPage(1); setSelectedRow(null) }, [selectedId, search, pageSize])
  useEffect(() => {
    if (visibleTables.length && !visibleTables.some(table => table.id === selectedId)) setSelectedId(visibleTables[0].id)
  }, [visibleTables, selectedId])

  async function importFiles(files) {
    if (!files.length) return

    setBusy(true)
    setError('')
    setImportSummary(null)
    setFeedback(`Preparando a leitura de ${files.length} arquivo(s)...`)

    const imported = []
    const warnings = []
    let filesRead = 0

    for (let i = 0; i < files.length; i += 1) {
      const file = files[i]
      const source = identifySource(file.name)
      const countBeforeFile = imported.length

      if (!source) {
        warnings.push(`${file.name}: tipo de arquivo não reconhecido pelo sistema.`)
        continue
      }

      try {
        setFeedback(`Lendo ${file.name} (${i + 1}/${files.length})...`)

        const workbook = XLSX.read(
          new Uint8Array(await file.arrayBuffer()),
          { type: 'array', cellDates: true }
        )
        const definitions = getSheetDefinitions(workbook, source)

        if (!definitions.length) {
          warnings.push(`${file.name}: arquivo aberto, mas nenhuma aba esperada foi encontrada.`)
          continue
        }

        definitions.forEach(definition => {
          try {
            const table = buildTable(workbook, file, source, definition)

            if (table) {
              imported.push(table)
            } else {
              warnings.push(`${file.name} / ${definition.name}: não foi possível identificar o cabeçalho desta aba.`)
            }
          } catch (err) {
            warnings.push(`${file.name} / ${definition.name}: falha ao ler a aba (${err.message || 'erro desconhecido'}).`)
          }
        })
      } catch (err) {
        warnings.push(`${file.name}: não foi possível abrir/ler o arquivo (${err.message || 'arquivo inválido'}).`)
      }

      if (imported.length > countBeforeFile) {
        filesRead += 1
      } else if (!warnings.some(message => message.startsWith(`${file.name}:`) || message.startsWith(`${file.name} /`))) {
        warnings.push(`${file.name}: nenhuma aba gerou dados para importação.`)
      }
    }

    const filesNotRead = files.length - filesRead
    const rowsRead = imported.reduce((sum, table) => sum + (table.rowCount || 0), 0)
    const columnsRead = imported.reduce((sum, table) => sum + (table.columnCount || 0), 0)

    setImportSummary({
      selectedFiles: files.length,
      filesRead,
      filesNotRead,
      tablesRead: imported.length,
      rowsRead,
      columnsRead,
      warnings
    })

    if (!imported.length) {
      setFeedback('A leitura terminou, mas nenhum arquivo gerou uma tabela importável.')
      setError(warnings.length ? `${warnings.length} aviso(s) na leitura. Consulte os detalhes no resumo abaixo.` : 'Confira os formatos e os nomes dos arquivos selecionados.')
      setBusy(false)
      if (inputRef.current) inputRef.current.value = ''
      return
    }

    const importedFileNames = new Set(imported.map(table => normalize(table.sourceName)))
    const merged = new Map(
      tables
        .filter(table => !importedFileNames.has(normalize(table.sourceName)))
        .map(table => [table.id, table])
    )
    imported.forEach(table => merged.set(table.id, table))
    const next = [...merged.values()].sort(
      (a, b) => a.sourceLabel.localeCompare(b.sourceLabel, 'pt-BR') ||
        a.title.localeCompare(b.title, 'pt-BR')
    )

    setTables(next)
    setSelectedId(imported[0].id)
    setSourceFilter('todos')
    setSearch('')
    setPage(1)
    setFeedback(
      `Importação concluída: ${filesRead} de ${files.length} arquivo(s) geraram dados, com ${rowsRead.toLocaleString('pt-BR')} linhas e ${columnsRead.toLocaleString('pt-BR')} colunas lidas.`
    )

    try {
      await saveTables(imported, imported.map(table => table.sourceName))
      setStorageWarning('')
    } catch (err) {
      setStorageWarning(`Dados carregados nesta sessão, mas não salvos para a próxima visita: ${err.message}`)
    }

    if (warnings.length) setError(`${warnings.length} aviso(s) na leitura. Consulte os detalhes no resumo abaixo.`)
    setBusy(false)
    if (inputRef.current) inputRef.current.value = ''
  }

  async function handleImport(event) {
    await importFiles(Array.from(event.target.files || []))
  }

  async function handleSendToDashboard() {
    if (!tables.length || !onSendToDashboard) return

    const tablesWithoutOriginalRows = tables.filter(
      table => !Array.isArray(table.rawRows)
    )

    if (tablesWithoutOriginalRows.length) {
      const names = tablesWithoutOriginalRows
        .map(table => table.title || table.sheetName || table.sourceName)
        .filter(Boolean)
      const preview = names.slice(0, 5).join(', ')
      const suffix = names.length > 5 ? ` e mais ${names.length - 5}` : ''

      setError(
        `Estas tabelas ainda não têm a cópia original necessária ao Monitoramento: ${preview}${suffix}. Reimporte os arquivos Excel correspondentes depois desta atualização e tente novamente. Os dados existentes não serão apagados.`
      )
      return
    }

    setSendingToDashboard(true)
    setError('')

    try {
      await onSendToDashboard(tables)
    } catch (err) {
      setError(err?.message || 'Não foi possível atualizar o Monitoramento.')
      setSendingToDashboard(false)
    }
  }

  async function handleClearMonitoringData() {
    if (!hasMonitoringData || !onClearMonitoringData) return

    const confirmed = window.confirm(
      'Apagar os dados atualmente carregados no Painel de Monitoramento? As planilhas e tabelas importadas na Área do Administrador serão preservadas.'
    )
    if (!confirmed) return

    try {
      onClearMonitoringData()
      setError('')
      setFeedback('Dados do Monitoramento apagados. As tabelas da Área do Administrador foram preservadas.')
    } catch (err) {
      setError(err.message || 'Não foi possível apagar os dados do Monitoramento.')
    }
  }

  async function handleDelete(table) {
    if (!window.confirm(`Remover a tabela "${table.title}" desta área?`)) return
    try {
      await removeSavedTable(table.id)
      const next = tables.filter(item => item.id !== table.id)
      setTables(next)
      setSelectedId(next[0]?.id || '')
      setFeedback(`Tabela "${table.title}" removida.`)
    } catch (err) { setError(err.message || 'Não foi possível remover a tabela.') }
  }

  async function handleClear() {
    if (!tables.length || !window.confirm('Apagar todas as tabelas importadas e salvas na Área do Administrador neste navegador? Esta ação não pode ser desfeita.')) return
    try {
      await clearSavedTables()
      setTables([])
      setSelectedId('')
      setFeedback('Base administrativa limpa.')
    } catch (err) { setError(err.message || 'Não foi possível limpar a base local.') }
  }

  const firstRow = foundRows.length ? start + 1 : 0
  const lastRow = Math.min(start + pageSize, foundRows.length)

  return (
    <section className="sct-admin-page">
      <header className="sct-admin-header">
        <div className="sct-admin-heading">
          <button className="sct-admin-back" type="button" onClick={onBack} title="Voltar"><ArrowLeft size={17} /></button>
          <div className="sct-admin-title-icon"><Database size={25} /></div>
          <div>
            <span className="sct-admin-eyebrow">SUPPLY CHAIN TRACKER</span>
            <h1>Área do Administrador</h1>
            <p>Leitura e consulta das tabelas de origem.</p>
          </div>
        </div>

        <div className="sct-admin-actions">
          <label className={`sct-admin-import ${busy || sendingToDashboard ? 'disabled' : ''}`}>
            {busy ? <RefreshCw className="spin" size={16} /> : <Upload size={16} />}
            {busy ? 'Importando...' : 'Importar planilhas'}
            <input
              ref={inputRef}
              type="file"
              multiple
              accept=".xlsx,.xls,.xlsm,.xlsb,.csv"
              disabled={busy || sendingToDashboard}
              onChange={handleImport}
            />
          </label>

          <button
            className="sct-admin-send"
            type="button"
            onClick={handleSendToDashboard}
            disabled={!tables.length || busy || sendingToDashboard}
          >
            {sendingToDashboard ? <RefreshCw className="spin" size={15} /> : <ArrowRight size={15} />}
            {sendingToDashboard ? 'Atualizando...' : 'Atualizar Monitoramento'}
          </button>

          <button
            className="sct-admin-clear"
            type="button"
            onClick={handleClearMonitoringData}
            disabled={!hasMonitoringData || busy || sendingToDashboard}
            title="Apaga os dados carregados no Monitoramento e preserva as planilhas importadas"
          >
            <Trash2 size={15} /> Apagar Monitoramento
          </button>

          <button
            className="sct-admin-clear"
            type="button"
            onClick={handleClear}
            disabled={!tables.length || busy || sendingToDashboard}
            title="Apaga todas as planilhas armazenadas nesta Área do Administrador"
          >
            <Trash2 size={15} /> Limpar base local
          </button>
        </div>
      </header>

      <div className="sct-admin-intro">
        <div>
          <strong>Importação das fontes</strong>
          <p>Selecione os quatro Excel. O sistema identifica as abas principais, encontra os cabeçalhos e organiza cada linha como um registro consultável.</p>
        </div>
        <span><Database size={15} /> Armazenamento local neste navegador</span>
      </div>

      {feedback && <div className="sct-admin-message success"><CheckCircle2 size={16} />{feedback}</div>}
      {error && <div className="sct-admin-message error"><AlertCircle size={16} /><span>{error}</span><button type="button" onClick={() => setError('')}><X size={15} /></button></div>}
      {storageWarning && <div className="sct-admin-message warning"><AlertCircle size={16} />{storageWarning}</div>}

      {importSummary && (
        <section
          className={`sct-admin-import-report ${importSummary.filesNotRead ? 'has-warnings' : 'is-success'}`}
          aria-live="polite"
          aria-label="Resultado da última importação"
        >
          <div className="sct-admin-import-report-heading">
            <div>
              {importSummary.filesNotRead
                ? <AlertCircle size={18} />
                : <CheckCircle2 size={18} />}
              <strong>Resultado da última importação</strong>
            </div>
            <span>{importSummary.tablesRead} aba(s) importada(s)</span>
          </div>

          <div className="sct-admin-import-report-grid">
            <div><strong>{importSummary.selectedFiles}</strong><span>Arquivos selecionados</span></div>
            <div><strong>{importSummary.filesRead}</strong><span>Arquivos importados</span></div>
            <div><strong>{importSummary.filesNotRead}</strong><span>Arquivos sem importação</span></div>
            <div><strong>{importSummary.rowsRead.toLocaleString('pt-BR')}</strong><span>Linhas lidas</span></div>
            <div><strong>{importSummary.columnsRead.toLocaleString('pt-BR')}</strong><span>Colunas lidas</span></div>
          </div>

          {importSummary.warnings.length > 0 && (
            <details className="sct-admin-import-report-details">
              <summary>Ver arquivos ou abas com problemas ({importSummary.warnings.length})</summary>
              <ul>
                {importSummary.warnings.map((warning, index) => (
                  <li key={`${index}-${warning}`}>{warning}</li>
                ))}
              </ul>
            </details>
          )}

          <small>
            Linhas representam registros não vazios abaixo do cabeçalho. Colunas são somadas entre as abas importadas.
          </small>
        </section>
      )}

      <div className="sct-admin-stats">
        <Stat icon={FileSpreadsheet} label="Fontes importadas" value={totals.sources} />
        <Stat icon={Table} label="Tabelas criadas" value={totals.tables} />
        <Stat icon={List} label="Linhas / registros" value={totals.rows.toLocaleString('pt-BR')} />
        <Stat icon={Table} label="Colunas / campos" value={totals.columns.toLocaleString('pt-BR')} />
      </div>

      <nav className="sct-admin-filters">
        <button className={sourceFilter === 'todos' ? 'active' : ''} onClick={() => setSourceFilter('todos')} type="button">Todas <b>{tables.length}</b></button>
        {SOURCES.filter(([key]) => tables.some(table => table.sourceKey === key)).map(([key, label]) => (
          <button key={key} className={sourceFilter === key ? 'active' : ''} onClick={() => setSourceFilter(key)} type="button">
            {label} <b>{tables.filter(table => table.sourceKey === key).length}</b>
          </button>
        ))}
      </nav>

      <div className="sct-admin-workspace">
        <aside className="sct-admin-sidebar">
          <div className="sct-admin-sidebar-title"><div><strong>Fontes e tabelas</strong><small>{visibleTables.length} tabela(s)</small></div><FolderOpen size={18} /></div>
          {loading ? <div className="sct-admin-empty">Carregando...</div> : visibleTables.length ? (
            <div className="sct-admin-table-list">
              {visibleTables.map(table => (
                <button key={table.id} type="button" className={`sct-admin-table-item ${selectedId === table.id ? 'active' : ''}`} onClick={() => setSelectedId(table.id)}>
                  <Table size={17} />
                  <span><strong>{table.title}</strong><small>{table.sourceLabel} · {table.sheetName}</small><em>{table.rowCount.toLocaleString('pt-BR')} linhas · {table.columnCount} colunas</em></span>
                </button>
              ))}
            </div>
          ) : (
            <div className="sct-admin-empty"><FileSpreadsheet size={25} /><strong>Nenhuma tabela carregada</strong><span>Importe os arquivos para gerar as tabelas administrativas.</span></div>
          )}
        </aside>

        <main className="sct-admin-data">
          {currentTable ? (
            <>
              <div className="sct-admin-table-header">
                <div><small>{currentTable.sourceLabel} · {currentTable.sheetName}</small><h2>{currentTable.title}</h2><p>{currentTable.sourceName} · cabeçalho na linha {currentTable.headerRow}</p></div>
                <div className="sct-admin-table-actions">
                  <button type="button" onClick={() => downloadCsv(currentTable)}><Download size={15} /> CSV</button>
                  <button className="delete" type="button" onClick={() => handleDelete(currentTable)} title="Remover tabela"><Trash2 size={15} /></button>
                </div>
              </div>

              <section className="sct-admin-columns">
                <strong><Table size={15} /> {currentTable.columns.length} colunas identificadas</strong>
                <div>{currentTable.columns.map((column, index) => <span key={`${column}-${index}`} title={column}><i>{index + 1}</i>{column}</span>)}</div>
              </section>

              <div className="sct-admin-grid-tools">
                <label><Search size={15} /><input value={search} onChange={event => setSearch(event.target.value)} placeholder="Pesquisar em todas as colunas..." />{search && <button type="button" onClick={() => setSearch('')}><X size={14} /></button>}</label>
                <span>Linhas por página <select value={pageSize} onChange={event => setPageSize(Number(event.target.value))}>{PAGE_SIZES.map(size => <option key={size}>{size}</option>)}</select></span>
              </div>

              <div className="sct-admin-grid-caption"><span>{foundRows.length.toLocaleString('pt-BR')} registro(s)</span><span>Importado em {importedDate(currentTable.importedAt)}</span></div>

              <div className="sct-admin-table-scroll">
                <table className="sct-admin-data-table">
                  <thead><tr><th className="row-number">Linha Excel</th>{currentTable.columns.map((column, index) => <th key={`${column}-${index}`} title={column}>{column}</th>)}</tr></thead>
                  <tbody>
                    {rowsOnPage.map(row => <tr key={row.rowNumber} className={selectedRow === row.rowNumber ? 'selected' : ''} onClick={() => setSelectedRow(value => value === row.rowNumber ? null : row.rowNumber)}>
                      <td className="row-number">{row.rowNumber}</td>
                      {currentTable.columns.map((column, index) => <td key={`${column}-${index}`} title={row.values[index]}>{row.values[index] || <span className="empty-cell">—</span>}</td>)}
                    </tr>)}
                  </tbody>
                </table>
                {!rowsOnPage.length && <div className="sct-admin-no-results"><Search size={22} /><strong>Nenhum registro encontrado</strong><span>Altere ou limpe a pesquisa.</span></div>}
              </div>

              {!!foundRows.length && <div className="sct-admin-pagination">
                <span>Exibindo {firstRow}–{lastRow} de {foundRows.length.toLocaleString('pt-BR')}</span>
                <div>
                  <button type="button" disabled={currentPage === 1} onClick={() => setPage(1)}>«</button>
                  <button type="button" disabled={currentPage === 1} onClick={() => setPage(value => value - 1)}><ChevronLeft size={15} /></button>
                  <b>{currentPage} / {pages}</b>
                  <button type="button" disabled={currentPage === pages} onClick={() => setPage(value => value + 1)}><ChevronRight size={15} /></button>
                  <button type="button" disabled={currentPage === pages} onClick={() => setPage(pages)}>»</button>
                </div>
              </div>}

              {selectedRecord && <section className="sct-admin-record">
                <div><strong>Detalhes do registro · linha {selectedRecord.rowNumber}</strong><button type="button" onClick={() => setSelectedRow(null)}><X size={16} /></button></div>
                <dl>{currentTable.columns.map((column, index) => <div key={`${column}-${index}`}><dt>{column}</dt><dd>{selectedRecord.values[index] || '—'}</dd></div>)}</dl>
              </section>}
            </>
          ) : (
            <div className="sct-admin-welcome">
              <div><Database size={30} /></div>
              <h2>Organize as bases do Supply Chain Tracker</h2>
              <p>Importe os arquivos Excel para transformar abas, linhas e colunas em tabelas administrativas com pesquisa, paginação e consulta de cada registro.</p>
              <label className="sct-admin-import sct-admin-import-large"><Upload size={16} /> Selecionar arquivos Excel<input type="file" multiple accept=".xlsx,.xls,.xlsm,.xlsb,.csv" disabled={busy} onChange={handleImport} /></label>
              <small>Fontes esperadas: Comerciais, Construtivos, Engenharia, PCP Manufacturing e Sourcing Plan.</small>
            </div>
          )}
        </main>
      </div>

      <footer className="sct-admin-footer">Os arquivos Excel originais não são modificados. Nesta versão, os dados ficam armazenados localmente neste navegador; ainda não há conexão com um banco de dados compartilhado em servidor.</footer>
    </section>
  )
}

function Stat({ icon: Icon, label, value }) {
  return <div className="sct-admin-stat"><span><Icon size={17} /></span><div><strong>{value}</strong><small>{label}</small></div></div>
}