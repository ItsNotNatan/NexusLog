const SHEETS_INICIAL = {
  followUp: [],
  saturacao: [],
  bordomaquina: [],
  comerciais: [],
  prpo: [],
  sourcingPlans: [],
  planejamento: [],
  engenhariaMecanica: [],
  engenhariaControls: [],
  comerciaisSap: []
}

function normalizeSheetName(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cellValue(value) {
  if (value && typeof value === 'object') {
    if ('value' in value) return cellValue(value.value)
    if ('v' in value) return cellValue(value.v)
  }
  return String(value ?? '').replace(/\u0000/g, '').trim()
}

function getProjectNameFromFile(fileName) {
  // O nome oficial exibido no Monitoramento vem do nome do arquivo BRB.
  // Mantém código, descrição e qualquer sufixo realmente presente no nome.
  return String(fileName ?? '').trim().replace(/\.[^.]+$/, '').trim()
}

function getProjectWbsFromRows(rows, fileName) {
  // Nos BRBs recebidos, o código WBS aparece no cabeçalho superior (linha 2).
  // Procuramos nas primeiras linhas para tolerar pequenas variações de layout.
  const candidates = (Array.isArray(rows) ? rows.slice(0, 8) : [])
    .flatMap(row => Array.isArray(row) ? row.map(cellValue) : [])

  for (const value of candidates) {
    const match = value.match(/\bBRB[A-Z0-9]{4,}\b/i)
    if (match) return match[0].toUpperCase()
  }

  const fileMatch = String(fileName ?? '').match(/\bBRB[A-Z0-9]{4,}\b/i)
  return fileMatch ? fileMatch[0].toUpperCase() : ''
}

function addRows(target, table, missingOriginalRows) {
  const rows = table?.rawRows
  if (!Array.isArray(rows)) {
    missingOriginalRows.push(table?.title || table?.sheetName || 'Tabela sem nome')
    return false
  }

  target.push(rows)
  return true
}

/**
 * Converte as abas preservadas na Área do Administrador para o formato usado
 * pelo processador do Monitoramento.
 *
 * BRB:
 * - ELECT.SPLAN e MECH.SPLAN constroem a hierarquia Projeto > Linha > OP > Transmissão.
 * - ELECT.SPLAN também alimenta a parte de Controls da Engenharia.
 * - MECH.SPLAN também alimenta a parte Mecânica da Engenharia.
 *
 * As demais fontes apenas enriquecem cartões que já existam no BRB.
 */
export function montarPlanilhasDoAdministrador(tables = []) {
  const sheets = {
    ...SHEETS_INICIAL,
    followUp: [],
    saturacao: [],
    bordomaquina: [],
    comerciaisSap: [],
    sourcingPlans: [],
    engenhariaMecanica: [],
    engenhariaControls: []
  }

  let importedTableCount = 0
  const missingOriginalRows = []

  for (const table of tables) {
    const source = normalizeSheetName(table?.sourceKey)
    const sheetName = normalizeSheetName(table?.sheetName)

    if (source === 'sourcing' && ['elect splan', 'mech splan'].includes(sheetName)) {
      const rows = table?.rawRows
      const projectName = getProjectNameFromFile(table?.sourceName)

      if (!Array.isArray(rows)) {
        missingOriginalRows.push(table?.title || table?.sheetName || 'Tabela sem nome')
        continue
      }

      if (!projectName) {
        missingOriginalRows.push(table?.title || table?.sheetName || 'Arquivo BRB sem nome')
        continue
      }

      const projectWBS = getProjectWbsFromRows(rows, table?.sourceName)
      const sourcingTable = {
        rows,
        sourceName: table.sourceName,
        projectName,
        projectWBS,
        sheetName: table.sheetName,
        headerRow: table.headerRow,
        rangeStartRow: table.rangeStartRow ?? 0,
        rangeStartColumn: table.rangeStartColumn ?? 0
      }

      sheets.sourcingPlans.push(sourcingTable)

      // As mesmas abas podem fornecer campos de Engenharia, mas a criação da
      // hierarquia continua concentrada no processamento do Sourcing Plan.
      if (sheetName === 'elect splan') sheets.engenhariaControls.push(rows)
      if (sheetName === 'mech splan') sheets.engenhariaMecanica.push(rows)

      importedTableCount += 1
      continue
    }

    if (source === 'construtivos') {
      if (sheetName === 'follow up' || sheetName.startsWith('follow up ')) {
        addRows(sheets.followUp, table, missingOriginalRows)
      } else if (sheetName.includes('saturacao')) {
        addRows(sheets.saturacao, table, missingOriginalRows)
      }
      // Responsáveis e demais abas seguem disponíveis no Administrador,
      // mas não participam da hierarquia nem criam transmissões.
      continue
    }

    if (source === 'comerciais') {
      addRows(sheets.comerciaisSap, table, missingOriginalRows)
      continue
    }

    if (source === 'manufatura') {
      if (sheetName.includes('controle bordomaquina') || sheetName.includes('controle bordo maquina')) {
        addRows(sheets.bordomaquina, table, missingOriginalRows)
      }
      // "Transmissões em planejamento" e "Controle de gargalo" não criam
      // cartões no Monitoramento: o PCP só enriquece os cartões do BRB.
    }
  }

  return { sheets, importedTableCount, missingOriginalRows }
}
