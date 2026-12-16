import React, { useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import Select from 'react-select';
import {
  AlertCircle,
  ArrowLeftRight,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  Info,
  Search,
  Trash2,
  Upload,
  X
} from 'lucide-react';
import '../TransferenciaEstoque/TransferenciaEstoque.css';
import './TransferenciaWBSLote.css';

const ITENS_POR_PAGINA = 25;
const TERMOS_CABECALHO = [
  'NUM SAP', 'REFERENCIA', 'DESCRICAO', 'PART NUMBER', 'CENTRO DE CUSTO', 'WBS'
];

const estilosSelectWbs = {
  container: (base) => ({ ...base, width: '100%' }),
  control: (base, state) => ({
    ...base,
    minHeight: 39,
    height: 39,
    borderColor: state.isFocused ? '#93c5fd' : '#dbe2ea',
    borderRadius: 7,
    boxShadow: state.isFocused ? '0 0 0 3px rgba(59, 130, 246, .1)' : 'none',
    '&:hover': { borderColor: state.isFocused ? '#93c5fd' : '#cbd5e1' }
  }),
  valueContainer: (base) => ({ ...base, height: 37, padding: '0 11px' }),
  input: (base) => ({ ...base, margin: 0, padding: 0, color: '#334155', fontSize: 12 }),
  singleValue: (base) => ({ ...base, color: '#334155', fontSize: 12 }),
  placeholder: (base) => ({ ...base, color: '#a0acba', fontSize: 12 }),
  indicatorsContainer: (base) => ({ ...base, height: 37 }),
  clearIndicator: (base) => ({ ...base, padding: 6, color: '#94a3b8' }),
  dropdownIndicator: (base) => ({ ...base, padding: 6, color: '#64748b' }),
  menu: (base) => ({ ...base, zIndex: 50, fontSize: 12 }),
  option: (base, state) => ({
    ...base,
    fontSize: 12,
    color: '#334155',
    backgroundColor: state.isSelected ? '#dbeafe' : state.isFocused ? '#f1f5f9' : '#fff',
    cursor: 'pointer'
  })
};

const normalizarTexto = (valor) => String(valor ?? '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toUpperCase()
  .trim();

const linhaTemConteudo = (linha) => Array.isArray(linha)
  && linha.some((valor) => String(valor ?? '').trim() !== '');

function analisarAba(workbook, nomeAba) {
  const worksheet = workbook.Sheets[nomeAba];
  if (!worksheet) throw new Error('Não foi possível abrir a aba selecionada.');
  const intervalo = worksheet['!ref'] ? XLSX.utils.decode_range(worksheet['!ref']) : { s: { r: 0 } };

  // A leitura em matriz mantém as colunas e os valores na mesma posição da planilha.
  const matriz = XLSX.utils.sheet_to_json(worksheet, {
    header: 1,
    defval: '',
    raw: false,
    blankrows: true
  });

  if (!matriz.length || !matriz.some(linhaTemConteudo)) {
    return { cabecalhos: [], linhas: [], linhaCabecalho: 1 };
  }

  let indiceCabecalho = -1;
  let melhorPontuacao = 0;
  const limiteBusca = Math.min(25, matriz.length);

  for (let indice = 0; indice < limiteBusca; indice += 1) {
    const linha = matriz[indice] || [];
    const valores = linha.map(normalizarTexto);
    const pontuacao = TERMOS_CABECALHO.reduce((total, termo) => (
      total + (valores.some((valor) => valor.includes(termo)) ? 1 : 0)
    ), 0);

    if (pontuacao > melhorPontuacao) {
      melhorPontuacao = pontuacao;
      indiceCabecalho = indice;
    }
  }

  // Se o arquivo usar cabeçalhos diferentes, usa a primeira linha preenchida.
  if (indiceCabecalho < 0) {
    indiceCabecalho = matriz.findIndex(linhaTemConteudo);
  }

  const cabecalhoOriginal = matriz[indiceCabecalho] || [];
  const maiorNumeroColunas = Math.max(
    cabecalhoOriginal.length,
    ...matriz.slice(indiceCabecalho + 1).map((linha) => Array.isArray(linha) ? linha.length : 0)
  );

  const cabecalhos = Array.from({ length: maiorNumeroColunas }, (_, indice) => {
    const valor = cabecalhoOriginal[indice];
    return String(valor ?? '').trim() || `Coluna ${indice + 1}`;
  });

  const linhas = [];
  for (let indice = indiceCabecalho + 1; indice < matriz.length; indice += 1) {
    const valores = matriz[indice] || [];
    // Linhas completamente vazias não são registros da planilha.
    if (!linhaTemConteudo(valores)) continue;

    linhas.push({
      id: `${nomeAba}::${indice + 1}`,
      numeroLinhaExcel: intervalo.s.r + indice + 1,
      valores: Array.from({ length: maiorNumeroColunas }, (_, coluna) => valores[coluna] ?? '')
    });
  }

  return {
    cabecalhos,
    linhas,
    linhaCabecalho: indiceCabecalho + 1
  };
}

const formatarValor = (valor) => {
  if (valor === null || valor === undefined || valor === '') return '—';
  return String(valor);
};

export default function TransferenciaWBSLote() {
  const inputArquivoRef = useRef(null);
  const workbookRef = useRef(null);

  const [arquivoNome, setArquivoNome] = useState('');
  const [abas, setAbas] = useState([]);
  const [abaSelecionada, setAbaSelecionada] = useState('');
  const [cabecalhos, setCabecalhos] = useState([]);
  const [linhas, setLinhas] = useState([]);
  const [linhasSelecionadas, setLinhasSelecionadas] = useState(() => new Set());
  const [termoBusca, setTermoBusca] = useState('');
  const [paginaAtual, setPaginaAtual] = useState(1);
  const [wbsDestino, setWbsDestino] = useState('');
  const [projetoDestino, setProjetoDestino] = useState('');
  const [carregandoArquivo, setCarregandoArquivo] = useState(false);
  const [erroArquivo, setErroArquivo] = useState('');
  const [modalRevisaoAberto, setModalRevisaoAberto] = useState(false);

  const linhasFiltradas = useMemo(() => {
    const termo = normalizarTexto(termoBusca);
    if (!termo) return linhas;

    return linhas.filter((linha) => (
      linha.valores.some((valor) => normalizarTexto(valor).includes(termo))
      || String(linha.numeroLinhaExcel).includes(termo)
    ));
  }, [linhas, termoBusca]);

  const opcoesWbsDestino = useMemo(() => {
    const indiceColunaWbs = cabecalhos.findIndex((cabecalho) => {
      const titulo = normalizarTexto(cabecalho);
      return titulo === 'WBS'
        || titulo === 'WBS ELEMENT'
        || titulo === 'ELEMENTO PEP'
        || titulo.startsWith('WBS ');
    });

    if (indiceColunaWbs < 0) return [];

    // Quando a planilha também possui uma coluna de projeto, ela complementa
    // o rótulo da opção. O valor armazenado continua sendo somente a WBS.
    const indiceColunaProjeto = cabecalhos.findIndex((cabecalho) => {
      const titulo = normalizarTexto(cabecalho);
      return titulo === 'PROJETO'
        || titulo === 'NOME DO PROJETO'
        || titulo === 'DESCRICAO DO PROJETO'
        || titulo === 'PROJECT'
        || titulo === 'PROJECT NAME';
    });

    const wbsUnicas = new Map();
    linhas.forEach((linha) => {
      const wbs = String(linha.valores[indiceColunaWbs] ?? '').trim();
      const chave = normalizarTexto(wbs);
      if (!wbs || wbs === '-' || wbs === '—' || !chave) return;

      const projeto = indiceColunaProjeto >= 0
        ? String(linha.valores[indiceColunaProjeto] ?? '').trim()
        : '';
      const existente = wbsUnicas.get(chave);

      if (existente) {
        if (!existente.projeto && projeto) {
          existente.projeto = projeto;
          existente.label = `${wbs} — ${projeto}`;
        }
        return;
      }

      wbsUnicas.set(chave, {
        value: wbs,
        label: projeto ? `${wbs} — ${projeto}` : wbs,
        projeto
      });
    });

    return Array.from(wbsUnicas.values()).sort((a, b) => (
      a.label.localeCompare(b.label, 'pt-BR', { numeric: true, sensitivity: 'base' })
    ));
  }, [cabecalhos, linhas]);

  const totalPaginas = Math.max(1, Math.ceil(linhasFiltradas.length / ITENS_POR_PAGINA));
  const paginaSegura = Math.min(paginaAtual, totalPaginas);
  const inicioPagina = (paginaSegura - 1) * ITENS_POR_PAGINA;
  const linhasPaginadas = linhasFiltradas.slice(inicioPagina, inicioPagina + ITENS_POR_PAGINA);
  const todosFiltradosSelecionados = linhasFiltradas.length > 0
    && linhasFiltradas.every((linha) => linhasSelecionadas.has(linha.id));

  const selecionarAba = (nomeAba, workbook = workbookRef.current) => {
    if (!workbook || !nomeAba) return;
    try {
      const resultado = analisarAba(workbook, nomeAba);
      setAbaSelecionada(nomeAba);
      setCabecalhos(resultado.cabecalhos);
      setLinhas(resultado.linhas);
      setLinhasSelecionadas(new Set());
      setTermoBusca('');
      setPaginaAtual(1);
      setErroArquivo('');
    } catch (error) {
      setErroArquivo(error.message || 'Não foi possível ler esta aba.');
    }
  };

  const handleArquivo = async (evento) => {
    const arquivo = evento.target.files?.[0];
    if (!arquivo) return;

    setCarregandoArquivo(true);
    setErroArquivo('');
    setLinhasSelecionadas(new Set());
    setLinhas([]);
    setCabecalhos([]);
    setTermoBusca('');
    setPaginaAtual(1);
    setWbsDestino('');
    setProjetoDestino('');

    try {
      const extensaoValida = /\.(xlsx|xls|csv)$/i.test(arquivo.name);
      if (!extensaoValida) {
        throw new Error('Selecione um arquivo Excel (.xlsx ou .xls) ou CSV.');
      }

      const dados = await arquivo.arrayBuffer();
      const workbook = XLSX.read(dados, { type: 'array', cellDates: false });
      if (!workbook.SheetNames?.length) {
        throw new Error('O arquivo não possui abas para leitura.');
      }

      workbookRef.current = workbook;
      setArquivoNome(arquivo.name);
      setAbas(workbook.SheetNames);

      const primeiraAbaComDados = workbook.SheetNames.find((nome) => {
        const resultado = analisarAba(workbook, nome);
        return resultado.cabecalhos.length > 0 || resultado.linhas.length > 0;
      }) || workbook.SheetNames[0];

      selecionarAba(primeiraAbaComDados, workbook);
    } catch (error) {
      workbookRef.current = null;
      setArquivoNome('');
      setAbas([]);
      setAbaSelecionada('');
      setErroArquivo(error.message || 'Falha ao ler o arquivo selecionado.');
    } finally {
      setCarregandoArquivo(false);
      if (inputArquivoRef.current) inputArquivoRef.current.value = '';
    }
  };

  const alternarLinha = (id) => {
    setLinhasSelecionadas((anterior) => {
      const proxima = new Set(anterior);
      if (proxima.has(id)) proxima.delete(id);
      else proxima.add(id);
      return proxima;
    });
  };

  const alternarSelecaoFiltrada = () => {
    setLinhasSelecionadas((anterior) => {
      const proxima = new Set(anterior);
      if (todosFiltradosSelecionados) {
        linhasFiltradas.forEach((linha) => proxima.delete(linha.id));
      } else {
        linhasFiltradas.forEach((linha) => proxima.add(linha.id));
      }
      return proxima;
    });
  };

  const limparArquivo = () => {
    workbookRef.current = null;
    setArquivoNome('');
    setAbas([]);
    setAbaSelecionada('');
    setCabecalhos([]);
    setLinhas([]);
    setLinhasSelecionadas(new Set());
    setTermoBusca('');
    setPaginaAtual(1);
    setWbsDestino('');
    setProjetoDestino('');
    setErroArquivo('');
  };

  const podeRevisar = linhasSelecionadas.size > 0 && wbsDestino.trim() !== '';

  return (
    <div className="transf-estoque-wrapper wbs-lote-page">
      <header className="transf-estoque-cabecalho wbs-lote-header">
        <div>
          <h1>Transferência de WBS em Lote</h1>
          <p>Selecione os materiais da planilha de estoque e informe a WBS do novo projeto.</p>
        </div>
        <span className="badge-exclusivo wbs-lote-status"><Info size={15} /> Pré-visualização</span>
      </header>

      <div className="wbs-lote-aviso">
        <Info size={19} />
        <div>
          <strong>Preparação do lote</strong>
          <p>Nesta etapa, o Excel é lido no navegador para permitir a conferência e a seleção dos materiais. Nenhuma WBS do estoque será alterada.</p>
        </div>
      </div>

      <section className="wbs-lote-card wbs-lote-upload-card">
        <div className="wbs-lote-section-title">
          <span className="wbs-lote-step">1</span>
          <div>
            <h2>Importar planilha do estoque</h2>
            <p>Carregue o arquivo exportado pelo NexusLog.</p>
          </div>
        </div>

        {!arquivoNome ? (
          <button
            type="button"
            className={`wbs-lote-dropzone ${carregandoArquivo ? 'carregando' : ''}`}
            onClick={() => inputArquivoRef.current?.click()}
            disabled={carregandoArquivo}
          >
            <span className="wbs-lote-upload-icon"><Upload size={22} /></span>
            <strong>{carregandoArquivo ? 'Lendo planilha...' : 'Clique para selecionar o Excel'}</strong>
            <span>Formatos aceitos: .xlsx, .xls e .csv</span>
            <span className="wbs-lote-upload-action">Selecionar arquivo</span>
          </button>
        ) : (
          <div className="wbs-lote-file-loaded">
            <div className="wbs-lote-file-icon"><FileSpreadsheet size={22} /></div>
            <div className="wbs-lote-file-info">
              <strong title={arquivoNome}>{arquivoNome}</strong>
              <span>{abas.length} {abas.length === 1 ? 'aba encontrada' : 'abas encontradas'} · {linhas.length.toLocaleString('pt-BR')} linhas na aba selecionada</span>
            </div>
            <button type="button" className="wbs-lote-icon-button" onClick={limparArquivo} title="Remover planilha" aria-label="Remover planilha">
              <Trash2 size={18} />
            </button>
          </div>
        )}
        <input
          ref={inputArquivoRef}
          className="wbs-lote-hidden-input"
          type="file"
          accept=".xlsx,.xls,.csv"
          onChange={handleArquivo}
        />

        {erroArquivo && <div className="wbs-lote-error"><AlertCircle size={17} /> {erroArquivo}</div>}

        {abas.length > 1 && (
          <div className="wbs-lote-sheet-select">
            <label htmlFor="wbs-lote-sheet">Aba da planilha</label>
            <select
              id="wbs-lote-sheet"
              value={abaSelecionada}
              onChange={(evento) => selecionarAba(evento.target.value)}
            >
              {abas.map((aba) => <option key={aba} value={aba}>{aba}</option>)}
            </select>
          </div>
        )}
      </section>

      <section className="wbs-lote-card">
        <div className="wbs-lote-section-title">
          <span className="wbs-lote-step">2</span>
          <div>
            <h2>Selecionar materiais</h2>
            <p>Os registros e cabeçalhos são exibidos conforme o arquivo importado.</p>
          </div>
          <div className="wbs-lote-counter-group">
            <div className="wbs-lote-counter">
              <strong>{linhas.length.toLocaleString('pt-BR')}</strong>
              <span>Linhas carregadas</span>
            </div>
            <div className="wbs-lote-counter selecionado">
              <strong>{linhasSelecionadas.size.toLocaleString('pt-BR')}</strong>
              <span>Selecionadas</span>
            </div>
          </div>
        </div>

        {linhas.length > 0 ? (
          <>
            <div className="wbs-lote-table-tools">
              <div className="wbs-lote-search">
                <Search size={17} />
                <input
                  value={termoBusca}
                  onChange={(evento) => { setTermoBusca(evento.target.value); setPaginaAtual(1); }}
                  placeholder="Pesquisar em qualquer coluna..."
                  aria-label="Pesquisar materiais da planilha"
                />
                {termoBusca && (
                  <button type="button" onClick={() => setTermoBusca('')} aria-label="Limpar pesquisa"><X size={15} /></button>
                )}
              </div>
              <div className="wbs-lote-selection-actions">
                <button type="button" className="wbs-lote-text-button" onClick={alternarSelecaoFiltrada}>
                  {todosFiltradosSelecionados ? 'Desmarcar filtrados' : 'Selecionar filtrados'}
                </button>
                <button type="button" className="wbs-lote-text-button limpar" onClick={() => setLinhasSelecionadas(new Set())} disabled={linhasSelecionadas.size === 0}>
                  Limpar seleção
                </button>
              </div>
            </div>

            <div className="wbs-lote-table-meta">
              <span>Exibindo {linhasFiltradas.length ? (inicioPagina + 1).toLocaleString('pt-BR') : 0}–{Math.min(inicioPagina + ITENS_POR_PAGINA, linhasFiltradas.length).toLocaleString('pt-BR')} de {linhasFiltradas.length.toLocaleString('pt-BR')} linhas filtradas</span>
              <span>Colunas: {cabecalhos.length}</span>
            </div>

            <div className="wbs-lote-table-scroll">
              <table className="wbs-lote-table">
                <thead>
                  <tr>
                    <th className="wbs-lote-check-column">
                      <input
                        type="checkbox"
                        checked={todosFiltradosSelecionados}
                        onChange={alternarSelecaoFiltrada}
                        aria-label="Selecionar todas as linhas filtradas"
                      />
                    </th>
                    <th className="wbs-lote-row-number">Linha</th>
                    {cabecalhos.map((cabecalho, indice) => (
                      <th key={`${cabecalho}-${indice}`}>{cabecalho}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {linhasPaginadas.map((linha) => (
                    <tr key={linha.id} className={linhasSelecionadas.has(linha.id) ? 'selecionada' : ''}>
                      <td className="wbs-lote-check-column">
                        <input
                          type="checkbox"
                          checked={linhasSelecionadas.has(linha.id)}
                          onChange={() => alternarLinha(linha.id)}
                          aria-label={`Selecionar linha ${linha.numeroLinhaExcel}`}
                        />
                      </td>
                      <td className="wbs-lote-row-number">{linha.numeroLinhaExcel}</td>
                      {cabecalhos.map((cabecalho, indice) => (
                        <td key={`${linha.id}-${indice}`} title={formatarValor(linha.valores[indice])}>
                          {formatarValor(linha.valores[indice])}
                        </td>
                      ))}
                    </tr>
                  ))}
                  {linhasPaginadas.length === 0 && (
                    <tr><td className="wbs-lote-empty" colSpan={cabecalhos.length + 2}>Nenhuma linha encontrada para essa pesquisa.</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            <div className="wbs-lote-pagination">
              <span>Página {paginaSegura} de {totalPaginas}</span>
              <div>
                <button type="button" onClick={() => setPaginaAtual((pagina) => Math.max(1, pagina - 1))} disabled={paginaSegura <= 1} aria-label="Página anterior">
                  <ChevronLeft size={17} />
                </button>
                <button type="button" onClick={() => setPaginaAtual((pagina) => Math.min(totalPaginas, pagina + 1))} disabled={paginaSegura >= totalPaginas} aria-label="Próxima página">
                  <ChevronRight size={17} />
                </button>
              </div>
            </div>
          </>
        ) : (
          <div className="wbs-lote-empty-state">
            <FileSpreadsheet size={30} />
            <strong>Nenhuma planilha carregada</strong>
            <span>Importe o arquivo do estoque para visualizar e selecionar os materiais.</span>
          </div>
        )}
      </section>

      <section className="wbs-lote-card wbs-lote-destination-card">
        <div className="wbs-lote-section-title">
          <span className="wbs-lote-step">3</span>
          <div>
            <h2>Definir projeto de destino</h2>
            <p>Informe a WBS que receberá os materiais selecionados.</p>
          </div>
        </div>
        <div className="wbs-lote-destination-fields">
          <div className="wbs-lote-field">
            <label htmlFor="wbs-lote-destino">WBS de destino <span>*</span></label>
            <Select
              inputId="wbs-lote-destino"
              classNamePrefix="wbs-lote-select"
              options={opcoesWbsDestino}
              value={opcoesWbsDestino.find((opcao) => opcao.value === wbsDestino) || null}
              onChange={(opcao) => setWbsDestino(opcao?.value || '')}
              placeholder={opcoesWbsDestino.length ? 'Pesquise ou selecione a WBS...' : 'Nenhuma WBS encontrada na planilha'}
              noOptionsMessage={({ inputValue }) => (
                inputValue ? 'Nenhuma WBS corresponde à pesquisa.' : 'Nenhuma WBS disponível na planilha.'
              )}
              isSearchable
              isClearable
              isDisabled={!opcoesWbsDestino.length}
              styles={estilosSelectWbs}
            />
          </div>
          <div className="wbs-lote-field">
            <label htmlFor="wbs-lote-projeto">Nome do novo projeto</label>
            <input
              id="wbs-lote-projeto"
              type="text"
              value={projetoDestino}
              onChange={(evento) => setProjetoDestino(evento.target.value)}
              placeholder="Digite o nome do projeto (opcional)"
              maxLength={160}
            />
          </div>
        </div>
      </section>

      <div className="wbs-lote-footer-actions">
        <div className="wbs-lote-footer-summary">
          <CheckCircle2 size={19} />
          <span><strong>{linhasSelecionadas.size.toLocaleString('pt-BR')}</strong> materiais selecionados para revisão</span>
        </div>
        <button
          type="button"
          className="wbs-lote-review-button"
          disabled={!podeRevisar}
          onClick={() => setModalRevisaoAberto(true)}
        >
          Revisar lote <ArrowLeftRight size={17} />
        </button>
      </div>

      {modalRevisaoAberto && (
        <div className="wbs-lote-modal-backdrop" role="presentation" onMouseDown={(evento) => {
          if (evento.target === evento.currentTarget) setModalRevisaoAberto(false);
        }}>
          <div className="wbs-lote-modal" role="dialog" aria-modal="true" aria-labelledby="wbs-lote-modal-title">
            <div className="wbs-lote-modal-header">
              <div className="wbs-lote-modal-icon"><Check size={20} /></div>
              <button type="button" onClick={() => setModalRevisaoAberto(false)} aria-label="Fechar revisão"><X size={20} /></button>
            </div>
            <h2 id="wbs-lote-modal-title">Revisão do lote</h2>
            <p>Confira os dados antes de avançar para a etapa de integração.</p>
            <div className="wbs-lote-review-details">
              <div><span>Arquivo</span><strong>{arquivoNome || '—'}</strong></div>
              <div><span>Aba</span><strong>{abaSelecionada || '—'}</strong></div>
              <div><span>Materiais selecionados</span><strong>{linhasSelecionadas.size.toLocaleString('pt-BR')}</strong></div>
              <div><span>WBS de destino</span><strong>{wbsDestino || '—'}</strong></div>
              <div><span>Projeto de destino</span><strong>{projetoDestino || 'Não informado'}</strong></div>
            </div>
            <div className="wbs-lote-modal-note">
              <Info size={18} />
              <span>Esta revisão é apenas visual. A confirmação e a gravação da transferência serão conectadas ao backend em uma próxima etapa.</span>
            </div>
            <button type="button" className="wbs-lote-modal-close" onClick={() => setModalRevisaoAberto(false)}>Voltar para a planilha</button>
          </div>
        </div>
      )}
    </div>
  );
}


