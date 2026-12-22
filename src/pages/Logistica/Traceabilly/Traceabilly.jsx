// =================================================================
// ARQUIVO: src/pages/Logistica/Traceabilly/Traceabilly.jsx
// DESCRIÇÃO: Histórico de Movimentações com Cruzamento de Dados e Exportação Excel
// =================================================================
import React, { useState, useEffect, useContext, useMemo } from 'react';
import { Search, Loader2, Archive, Calendar, User, Box, ArrowUpRight, ArrowRightLeft, ArrowDownLeft, XCircle, FileText, X, ChevronLeft, ChevronRight, Filter, RotateCcw, Activity, Download } from 'lucide-react';
import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import { apiFetch } from '../../../services/api';
import PaginacaoTabela from "../../../components/PaginacaoTabela/PaginacaoTabela";
import FiltroTraceabillyModal from "../../../components/FiltroTraceabillyModal/FiltroTraceabillyModal";
import './Traceabilly.css';

// A biblioteca ExcelJS é carregada sob demanda, somente quando a exportação é solicitada.
import { saveAs } from 'file-saver';

// ✨ FUNÇÃO "LIMPA-NEVE" (Destrói traços e "null", forçando a busca do valor correto)
const obterValorSeguroTexto = (valItem, valEstoque) => {
  const validar = (v) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== '-' && String(v).trim() !== '—' && String(v).trim() !== 'null';
  if (validar(valItem)) return valItem;
  if (validar(valEstoque)) return valEstoque;
  return '-';
};

export default function Traceabilly({ perfil }) {
  const { estoqueAtual, usuario } = useContext(AuthContext);
  const { showAlert } = useAlert();

  const [itensArquivados, setItensArquivados] = useState([]);
  const [carregando, setCarregando] = useState(true);
  const [termoPesquisa, setTermoPesquisa] = useState('');
  
  const [recarregar, setRecarregar] = useState(0);

  const [modalReverter, setModalReverter] = useState(false);
  const [itemReverter, setItemReverter] = useState(null);
  const [qtdReverter, setQtdReverter] = useState(1);

  const [modalCicloVida, setModalCicloVida] = useState(false);
  const [detalhesCicloVida, setDetalhesCicloVida] = useState(null);
  const [movimentosCicloVida, setMovimentosCicloVida] = useState([]);

  const [paginaAtual, setPaginaAtual] = useState(1);
  const [itensPorPagina, setItensPorPagina] = useState(10);

  const [modalFiltroAberto, setModalFiltroAberto] = useState(false);
  const [filtrosAvancados, setFiltrosAvancados] = useState({
    // ✨ ATENÇÃO: Se quiseres filtrar por Fornecedor no futuro, terás de mudar a chave aqui e no FiltroTraceabillyModal
    tipoOriginal: '', desenhoSAP: '', partNumber: '', nfEntrada: '', bsSaida: '', solicitante: '', wbs: '', alocacao: ''
  });

  const isAdminOuLider = perfil !== 'cliente' && (usuario?.cargo === 'ADM' || usuario?.cargo === 'LIDER');

  useEffect(() => {
    setPaginaAtual(1);
  }, [termoPesquisa, filtrosAvancados]);

  const formatarData = (dataISO) => {
    if (!dataISO) return '-';
    const d = new Date(dataISO);
    if (isNaN(d.getTime())) return '-';
    const dia = String(d.getDate()).padStart(2, '0');
    const mes = String(d.getMonth() + 1).padStart(2, '0');
    const ano = d.getFullYear();
    const hora = String(d.getHours()).padStart(2, '0');
    const min = String(d.getMinutes()).padStart(2, '0');
    return `${dia}/${mes}/${ano} ${hora}:${min}`;
  };

  const getIniciais = (nome) => {
    if (!nome) return '?';
    return nome.charAt(0).toUpperCase();
  };

  const renderFluxo = (tipo) => {
    switch(tipo) {
      case 'Material': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#fef2f2', color: '#dc2626', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #fecaca', whiteSpace: 'nowrap' }}><ArrowUpRight size={14}/> Retirada de Material</span>;
      case 'Transferencia WBS':
      case 'Transfer. WBS': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#fefce8', color: '#ca8a04', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #fde047', whiteSpace: 'nowrap' }}><ArrowRightLeft size={14}/> Transferência WBS</span>;
      case 'Reintegracao':
      case 'Reintegração': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#ecfdf5', color: '#059669', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #a7f3d0', whiteSpace: 'nowrap' }}><RotateCcw size={14}/> Reintegração de Item</span>;
      case 'Entrada': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#ecfdf5', color: '#059669', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #a7f3d0', whiteSpace: 'nowrap' }}><ArrowDownLeft size={14}/> Entrada de Estoque</span>;
      case 'Crossdocking': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#faf5ff', color: '#9333ea', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #e9d5ff', whiteSpace: 'nowrap' }}><ArrowUpRight size={14}/> Saída Crossdocking</span>;
      case 'Cancelado': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#f1f5f9', color: '#475569', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #cbd5e1', whiteSpace: 'nowrap' }}><XCircle size={14}/> Estorno / Cancelado</span>;
      case 'Nota Fiscal': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#eff6ff', color: '#2563eb', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #bfdbfe', whiteSpace: 'nowrap' }}><FileText size={14}/> Nota Fiscal</span>;
      case 'Robótica': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#f0fdfa', color: '#0f766e', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #ccfbf1', whiteSpace: 'nowrap' }}><ArrowUpRight size={14}/> Robótica</span>;
      case 'General Stock': 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#ffedd5', color: '#7c2d12', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: '1px solid #fed7aa', whiteSpace: 'nowrap' }}><ArrowUpRight size={14}/> General Stock</span>;
      default: 
        return <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', backgroundColor: '#f1f5f9', color: '#64748b', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', whiteSpace: 'nowrap' }}>{tipo || 'Operação Padrão'}</span>;
    }
  };

  useEffect(() => {
    let ativo = true;

    const buscarHistorico = async () => {
      try {
        setCarregando(true);

        const urlEstoque = estoqueAtual === 'TODOS'
          ? '/estoque/listar?rastreabilidade=true'
          : `/estoque/listar?filial_id=${estoqueAtual}&rastreabilidade=true`;

        const urlSol = estoqueAtual === 'TODOS'
          ? '?limit=1000'
          : `?filial=${estoqueAtual}&limit=1000`;

        // As duas fontes são independentes; buscar em paralelo reduz a espera inicial.
        const [resEstoque, resSol] = await Promise.all([
          apiFetch(urlEstoque),
          apiFetch(`/solicitacoes/listar${urlSol}`)
        ]);

        if (!ativo) return;

        if (
          resEstoque?.sucesso &&
          resSol?.sucesso &&
          Array.isArray(resEstoque.dados) &&
          Array.isArray(resSol.dados)
        ) {
          const mapEstoque = new Map();
          const setIdsZerados = new Set();

          // Monta o índice e identifica saldos zerados em uma única passagem.
          for (const registro of resEstoque.dados) {
            mapEstoque.set(registro.id, registro);
            if (registro.status === 'Zerado' || registro.quantidade_disponivel <= 0) {
              setIdsZerados.add(registro.id);
            }
          }

          const itemsList = [];
          const statusHistorico = new Set([
            'Em Separação',
            'Concluído',
            'Reintegrado',
            'Cancelado'
          ]);

          // Evita criar um array intermediário com todos os movimentos aprovados.
          for (const sol of resSol.dados) {
            if (!statusHistorico.has(sol.status) || !Array.isArray(sol.itens) || sol.itens.length === 0) {
              continue;
            }

            for (const it of sol.itens) {
              if (!it.estoque_id || !setIdsZerados.has(it.estoque_id)) continue;

              // Consulta O(1) à raiz física já indexada.
              const itemFisico = mapEstoque.get(it.estoque_id) || {};
              const isEntrada = sol.tipo === 'Entrada' || sol.tipo === 'Reintegracao' || sol.tipo === 'Reintegração';

              const notaFiscalItem = it.nf_entrada || it.nfEntrada || it.nf;
              const notaFiscalBase = obterValorSeguroTexto(notaFiscalItem, itemFisico.nf_entrada);
              const notaFiscalFinal = notaFiscalBase === '-' && sol.nfCrossdocking
                ? sol.nfCrossdocking
                : notaFiscalBase;

              const refFinal = obterValorSeguroTexto(it.referencia, itemFisico.referencia);
              const fornecedorFinal = obterValorSeguroTexto(it.fornecedor, itemFisico.fornecedor);
              const sapFinal = obterValorSeguroTexto(it.desenho_sap_manual || it.desenho_sap, itemFisico.desenho_sap);
              const pnFinal = obterValorSeguroTexto(it.part_number_manual || it.part_number, itemFisico.part_number);

              let descFinal = obterValorSeguroTexto(it.descricao_manual || it.descricao, itemFisico.descricao);
              if (descFinal === '-') descFinal = 'Sem descrição';

              const unidadeBase = obterValorSeguroTexto(it.unidade_medida_manual, itemFisico.unidade_medida);
              const unidFinal = unidadeBase === '-' ? 'Un' : unidadeBase;

              const alocacaoBase = obterValorSeguroTexto(it.alocacao, itemFisico.alocacao);
              const alocFinal = alocacaoBase !== '-' ? alocacaoBase : (sol.tipo || '-');

              const solicitacao = sol.ps || '-';
              const bsSaida = sol.pl || '-';
              const wbs = sol.wbs || '-';
              const solicitante = sol.solicitante || '-';
              const dataOperacao = sol.dataFinalizacaoISO || sol.dataCriacaoISO;

              const itemHistorico = {
                idUnico: `${sol.id}-${it.id}`,
                idItem: it.id,
                estoqueId: it.estoque_id,
                tipoOriginal: sol.tipo,
                desenhoSAP: sapFinal,
                partNumber: pnFinal,
                fornecedor: fornecedorFinal,
                descricao: descFinal,
                referencia: refFinal,
                nfEntrada: notaFiscalFinal,
                bsSaida,
                solicitacao,
                solicitante,
                alocacao: alocFinal,
                isEntrada,
                qtdMovimentada: Number(it.quantidade_solicitada || 0),
                unidadeMedida: unidFinal,
                wbs,
                dataSaida: formatarData(dataOperacao),
                dataSort: new Date(dataOperacao).getTime()
              };

              // Texto normalizado uma vez, em vez de concatenar e converter a cada filtro.
              itemHistorico.textoBusca = `${fornecedorFinal} ${pnFinal} ${notaFiscalFinal} ${bsSaida} ${wbs} ${solicitante} ${solicitacao} ${sapFinal} ${refFinal}`.toLowerCase();
              itemsList.push(itemHistorico);
            }
          }

          itemsList.sort((a, b) => b.dataSort - a.dataSort);
          setItensArquivados(itemsList);
        } else {
          showAlert("Erro", resSol?.erro || resEstoque?.erro || 'Não foi possível carregar os dados de rastreabilidade.', "error");
        }
      } catch (error) {
        if (ativo) {
          showAlert("Erro de Conexão", "Não foi possível carregar o histórico de movimentações.", "error");
        }
      } finally {
        if (ativo) setCarregando(false);
      }
    };

    if (estoqueAtual) {
      buscarHistorico();
    }

    return () => {
      ativo = false;
    };
  }, [estoqueAtual, showAlert, recarregar]);

  // Índice do ciclo de vida por registro físico: abre o modal sem filtrar
  // e ordenar todo o histórico a cada duplo clique.
  const movimentosPorEstoqueId = useMemo(() => {
    const agrupados = new Map();

    for (const movimento of itensArquivados) {
      if (!movimento.estoqueId) continue;
      const grupo = agrupados.get(movimento.estoqueId);
      if (grupo) grupo.push(movimento);
      else agrupados.set(movimento.estoqueId, [movimento]);
    }

    for (const grupo of agrupados.values()) {
      grupo.sort((a, b) => a.dataSort - b.dataSort);
    }

    return agrupados;
  }, [itensArquivados]);

  const handleDoubleClickRow = (item) => {
    if (!item.estoqueId) return;
    
    const historicoCompleto = movimentosPorEstoqueId.get(item.estoqueId) || [];

    setMovimentosCicloVida(historicoCompleto);
    setDetalhesCicloVida({
      fornecedor: item.fornecedor, // ✨ Exibe o Fornecedor no Header do Modal (Substituindo PN)
      desenhoSAP: item.desenhoSAP,
      descricao: item.descricao,
      referencia: item.referencia, 
      nfEntrada: item.nfEntrada
    });
    setModalCicloVida(true);
  };

  const abrirModalReverter = (item) => {
    setItemReverter(item);
    setQtdReverter(item.qtdMovimentada); 
    setModalReverter(true);
  };

  const confirmarReversao = async () => {
    const qtdNum = Number(qtdReverter);
    if (!qtdNum || qtdNum <= 0 || qtdNum > itemReverter.qtdMovimentada) {
      showAlert("Quantidade Inválida", `A quantidade a devolver deve ser maior que 0 e no máximo ${itemReverter.qtdMovimentada}.`, "warning");
      return;
    }

    try {
      setCarregando(true);
      const resposta = await apiFetch('/solicitacoes/reverter', {
        method: 'POST',
        body: JSON.stringify({ id_item: itemReverter.idItem, quantidade: qtdNum })
      });

      if (resposta.sucesso) {
        showAlert("Sucesso", "A quantidade foi revertida para o estoque com sucesso!", "success");
        setModalReverter(false);
        setRecarregar(prev => prev + 1); 
      } else {
        showAlert("Erro de Servidor", resposta.erro, "error");
      }
    } catch (error) {
      showAlert("Falha de Conexão", "Não foi possível comunicar com o servidor ao reverter o item.", "error");
    } finally {
      setCarregando(false);
    }
  };

  const handleLimparFiltros = () => {
    setFiltrosAvancados({ tipoOriginal: '', desenhoSAP: '', partNumber: '', nfEntrada: '', bsSaida: '', solicitante: '', wbs: '', alocacao: '' });
  };

  const passaNoFiltro = (valorItem, valorFiltro) => {
    if (!valorFiltro) return true;
    const tagsArray = String(valorFiltro).split(',');
    return tagsArray.includes(String(valorItem));
  };

  const historicoFiltrado = useMemo(() => {
    const termo = termoPesquisa ? termoPesquisa.toLowerCase() : '';

    // Converte filtros com múltiplas tags em Sets uma única vez por alteração.
    // Mantém a mesma comparação exata usada pelo filtro original.
    const filtrosPreparados = Object.fromEntries(
      Object.entries(filtrosAvancados).map(([chave, valor]) => [
        chave,
        valor ? new Set(String(valor).split(',')) : null
      ])
    );

    const passaNoFiltro = (valorItem, chaveFiltro) => {
      const valores = filtrosPreparados[chaveFiltro];
      return !valores || valores.has(String(valorItem));
    };

    return itensArquivados.filter((item) => {
      if (termo && !item.textoBusca.includes(termo)) return false;

      if (!passaNoFiltro(item.tipoOriginal, 'tipoOriginal')) return false;
      if (!passaNoFiltro(item.desenhoSAP, 'desenhoSAP')) return false;
      if (!passaNoFiltro(item.partNumber, 'partNumber')) return false;
      if (!passaNoFiltro(item.nfEntrada, 'nfEntrada')) return false;
      if (!passaNoFiltro(item.solicitante, 'solicitante')) return false;
      if (!passaNoFiltro(item.wbs, 'wbs')) return false;
      if (!passaNoFiltro(item.alocacao, 'alocacao')) return false;

      if (filtrosPreparados.bsSaida) {
        const bsOuSolicitacao = item.bsSaida !== '-' ? item.bsSaida : item.solicitacao;
        if (!passaNoFiltro(bsOuSolicitacao, 'bsSaida')) return false;
      }

      return true;
    });
  }, [itensArquivados, termoPesquisa, filtrosAvancados]);

  const totalRegistrosFiltrados = historicoFiltrado.length;
  const totalPaginas = Math.max(1, Math.ceil(totalRegistrosFiltrados / itensPorPagina));
  const indexPrimeiroItem = (paginaAtual - 1) * itensPorPagina;
  const indexUltimoItem = Math.min(paginaAtual * itensPorPagina, totalRegistrosFiltrados);
  const dadosPaginados = useMemo(
    () => historicoFiltrado.slice(indexPrimeiroItem, indexUltimoItem),
    [historicoFiltrado, indexPrimeiroItem, indexUltimoItem]
  );

  // ✨ NOVA FUNÇÃO DE EXPORTAÇÃO PARA EXCEL (CABEÇALHO FORNECEDOR)
  const exportarParaExcel = async () => {
    if (historicoFiltrado.length === 0) {
      showAlert("Vazio", "Não existem dados filtrados para exportar.", "warning");
      return;
    }

    try {
      const moduloExcelJS = await import('exceljs');
      const ExcelJS = moduloExcelJS.default || moduloExcelJS;
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Histórico Traceabilly');

      // Colunas formatadas
      worksheet.columns = [
        { header: 'DESENHO SAP', key: 'sap', width: 20 },
        { header: 'FORNECEDOR', key: 'fornecedor', width: 25 }, // ✨ TROCADO PARA FORNECEDOR
        { header: 'DESCRIÇÃO', key: 'desc', width: 45 },
        { header: 'REFERÊNCIA', key: 'ref', width: 25 },
        { header: 'NF ENTRADA', key: 'nf', width: 25 },
        { header: 'BS / SOLICITAÇÃO', key: 'bs', width: 25 },
        { header: 'SOLICITANTE', key: 'solicitante', width: 25 },
        { header: 'FLUXO', key: 'fluxo', width: 20 },
        { header: 'QTD', key: 'qtd', width: 15 },
        { header: 'UNIDADE', key: 'unid', width: 15 },
        { header: 'WBS / DESTINO', key: 'wbs', width: 25 },
        { header: 'ALOCAÇÃO', key: 'aloc', width: 25 },
        { header: 'DATA DA OPERAÇÃO', key: 'data', width: 20 },
      ];

      // Aplica estilo ao Cabeçalho
      const linhaCabecalho = worksheet.getRow(1);
      linhaCabecalho.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } }; // Azul NexusLog
        cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
      });
      linhaCabecalho.height = 25;

      // Insere as linhas baseadas no array filtrado visualmente
      historicoFiltrado.forEach(item => {
        const bsCompleto = item.bsSaida !== '-' ? item.bsSaida : item.solicitacao;
        const operacaoSinal = item.isEntrada ? '+' : '-';
        
        worksheet.addRow({
          sap: item.desenhoSAP,
          fornecedor: item.fornecedor, // ✨ INSERINDO FORNECEDOR
          desc: item.descricao,
          ref: item.referencia,
          nf: item.nfEntrada,
          bs: bsCompleto,
          solicitante: item.solicitante,
          fluxo: item.tipoOriginal,
          qtd: `${operacaoSinal}${item.qtdMovimentada}`,
          unid: item.unidadeMedida,
          wbs: item.wbs,
          aloc: item.alocacao,
          data: item.dataSaida
        });
      });

      // Gera e Baixa
      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      saveAs(blob, `Relatorio_Historico_${new Date().toISOString().slice(0, 10)}.xlsx`);
      
    } catch (error) {
      console.error("Erro na exportação Excel:", error);
      showAlert("Erro na Exportação", "Houve um problema ao gerar o documento Excel.", "error");
    }
  };

  return (
    <div className="traceabilly-wrapper">
      <div className="traceabilly-card" style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
        
        <div className="traceabilly-header">
          <div className="header-esquerda">
            <Archive size={20} className="icone-azul" />
            <h2>Itens Arquivados</h2>
            <span className="badge-contador">{totalRegistrosFiltrados}</span>
          </div>
          <div className="header-direita" style={{ display: 'flex', gap: '12px', height: '42px', alignItems: 'stretch' }}>
            
            <button 
              onClick={exportarParaExcel}
              style={{
                display: 'flex', alignItems: 'center', gap: '8px', padding: '0 16px', borderRadius: '8px', 
                border: '1px solid #a7f3d0', backgroundColor: '#ecfdf5', color: '#059669', fontSize: '0.875rem', 
                fontWeight: '600', cursor: 'pointer', transition: 'all 0.2s', height: '100%'
              }}
              title="Baixar lista filtrada em formato XLSX"
              onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#d1fae5'}
              onMouseOut={(e) => e.currentTarget.style.backgroundColor = '#ecfdf5'}
            >
              <Download size={18} />
              Exportar
            </button>

            <div style={{ position: 'relative', height: '100%', width: '350px' }}>
              <Search size={16} className="icone-pesquisa" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
              <input 
                type="text" 
                placeholder="Buscar por Fornecedor, NF, Referência, BS, WBS..." 
                value={termoPesquisa}
                onChange={(e) => setTermoPesquisa(e.target.value)}
                style={{ height: '100%', width: '100%', boxSizing: 'border-box', paddingLeft: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', outlineColor: '#3b82f6' }}
              />
            </div>
            
            <button 
              onClick={() => setModalFiltroAberto(true)}
              style={{ 
                display: 'flex', alignItems: 'center', gap: '8px', padding: '0 16px', borderRadius: '8px', 
                border: '1px solid #cbd5e1', backgroundColor: '#ffffff', color: '#334155', fontSize: '0.875rem', 
                fontWeight: '600', cursor: 'pointer', transition: 'background 0.2s', height: '100%'
              }}
              onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f8fafc'}
              onMouseOut={(e) => e.currentTarget.style.backgroundColor = '#ffffff'}
            >
              <Filter size={18} color="#475569" />
              Filtros
              {Object.values(filtrosAvancados).some(v => v !== '') && (
                <span style={{ width: '8px', height: '8px', backgroundColor: '#3b82f6', borderRadius: '50%' }}></span>
              )}
            </button>
          </div>
        </div>

        <div className="traceabilly-subheader">
          <div className="subheader-item"><User size={14} /> Duplo clique numa linha para ver a vida útil do item</div>
          <div className="subheader-item"><Calendar size={14} /> Quando foi a movimentação</div>
          <div className="subheader-item"><Box size={14} /> Qual BS/Solicitação</div>
        </div>

        <div className="tabela-container" style={{ flex: 1, overflowY: 'auto' }}>
          {carregando ? (
            <div className="estado-vazio"><Loader2 className="animate-spin" size={32} /> A analisar o ciclo de vida dos materiais...</div>
          ) : dadosPaginados.length === 0 ? (
            <div className="estado-vazio"><Archive size={48} className="icone-vazio" /> Nenhum fluxo encontrado.</div>
          ) : (
            <table className="tabela-rastreabilidade">
              <thead>
                <tr>
                  <th>DESENHO SAP</th>
                  {/* ✨ TROCADO PARA FORNECEDOR */}
                  <th>FORNECEDOR</th>
                  <th>DESCRIÇÃO / REFERÊNCIA</th>
                  <th>NF ENTRADA</th>
                  <th>BS / SOLICITAÇÃO</th>
                  <th>SOLICITANTE</th>
                  <th>FLUXO DA OPERAÇÃO</th>
                  <th style={{ textAlign: 'center' }}>QUANTIDADE</th>
                  <th>WBS / ALOCAÇÃO</th>
                  <th>DATA DA OPERAÇÃO</th>
                  {isAdminOuLider && <th style={{ textAlign: 'center' }}>AÇÃO</th>}
                </tr>
              </thead>
              <tbody>
                {dadosPaginados.map(item => (
                  <tr 
                    key={item.idUnico} 
                    onDoubleClick={() => handleDoubleClickRow(item)}
                    style={{ cursor: 'pointer' }}
                    title="Dê um duplo clique para ver o histórico completo de entradas e saídas deste material"
                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f8fafc'}
                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                  >
                    <td className="texto-azul">{item.desenhoSAP}</td>
                    {/* ✨ EXIBE O FORNECEDOR */}
                    <td className="texto-negrito">{item.fornecedor}</td>
                    
                    <td className="texto-truncado" title={`${item.descricao} | Ref: ${item.referencia}`}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                        <span>{item.descricao}</span>
                        {item.referencia !== '-' && (
                          <span style={{ fontSize: '0.75rem', color: '#64748b' }}>Ref: <strong>{item.referencia}</strong></span>
                        )}
                      </div>
                    </td>

                    <td>{item.nfEntrada !== '-' ? <span className="badge-nf">{item.nfEntrada}</span> : '-'}</td>
                    <td>
                      <div className="flex-centro" style={{ flexDirection: 'column', alignItems: 'flex-start', gap: '4px' }}>
                         <span className="badge-bs" style={{ fontSize: '0.75rem' }}>{item.bsSaida !== '-' ? item.bsSaida : 'S/ PL'}</span>
                         <span className="badge-solicitacao" style={{ fontSize: '0.7rem' }}>{item.solicitacao}</span>
                      </div>
                    </td>
                    <td>
                      <div className="flex-centro-gap" title={item.solicitante}>
                        <div className="avatar-solicitante">{getIniciais(item.solicitante)}</div>
                        <span className="texto-truncado-pequeno">{item.solicitante.split(' ')[0]}</span>
                      </div>
                    </td>
                    
                    <td>{renderFluxo(item.tipoOriginal)}</td>

                    <td style={{ textAlign: 'center' }}>
                      <span style={{
                        display: 'inline-block', padding: '4px 10px', borderRadius: '6px', fontWeight: '700', fontSize: '0.8rem',
                        fontFamily: 'monospace, sans-serif', minWidth: '60px',
                        backgroundColor: item.isEntrada ? '#ecfdf5' : '#fef2f2', color: item.isEntrada ? '#059669' : '#dc2626',
                        border: `1px solid ${item.isEntrada ? '#a7f3d0' : '#fecaca'}`
                      }}>
                        {item.isEntrada ? '+' : '-'}{item.qtdMovimentada} <span style={{ fontSize: '0.65rem', fontWeight: 'normal' }}>{item.unidadeMedida}</span>
                      </span>
                    </td>

                    <td>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                        <span className="texto-azul" title={item.wbs} style={{ fontSize: '0.75rem' }}>{item.wbs}</span>
                        <span style={{ fontSize: '0.7rem', color: '#64748b' }}>{item.alocacao}</span>
                      </div>
                    </td>
                    
                    <td>{item.dataSaida}</td>
                    
                    {isAdminOuLider && (
                      <td style={{ textAlign: 'center' }}>
                        {['Material', 'Transferencia WBS', 'Crossdocking'].includes(item.tipoOriginal) ? (
                          <button onClick={(e) => { e.stopPropagation(); abrirModalReverter(item); }} className="btn-reverter" title="Devolver quantidade ao estoque"><RotateCcw size={18} /></button>
                        ) : (<span style={{ color: '#cbd5e1', fontWeight: 'bold' }}>-</span>)}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <PaginacaoTabela 
          paginaAtual={paginaAtual}
          totalPaginas={totalPaginas}
          totalRegistrosFiltrados={totalRegistrosFiltrados}
          indexPrimeiroItem={indexPrimeiroItem}
          indexUltimoItem={indexUltimoItem}
          dadosPaginadosLength={dadosPaginados.length}
          itensPorPagina={itensPorPagina}
          setItensPorPagina={setItensPorPagina}
          setPaginaAtual={setPaginaAtual}
          carregando={carregando}
        />
      </div>

      {modalCicloVida && detalhesCicloVida && (
        <div style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', backgroundColor: 'rgba(15, 23, 42, 0.7)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1050, backdropFilter: 'blur(3px)' }}>
          <div style={{ background: '#fff', borderRadius: '12px', width: '900px', maxWidth: '95%', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)' }}>
            
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', padding: '20px 24px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ backgroundColor: '#eff6ff', padding: '8px', borderRadius: '8px', color: '#2563eb' }}><Activity size={24} /></div>
                <div>
                  <h3 style={{ margin: 0, color: '#1e293b', fontSize: '1.25rem', fontWeight: '700' }}>Ciclo de Vida do Material</h3>
                  <span style={{ fontSize: '0.875rem', color: '#64748b' }}>Rastreabilidade de Entradas e Saídas até zerar no estoque</span>
                </div>
              </div>
              <button onClick={() => setModalCicloVida(false)} style={{ background: '#f1f5f9', border: 'none', cursor: 'pointer', color: '#64748b', padding: '8px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><X size={20} /></button>
            </div>

            <div style={{ padding: '16px 24px', backgroundColor: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' }}>
              <div>
                <span style={{ display: 'block', fontSize: '0.75rem', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '4px' }}>Fornecedor</span>
                <strong style={{ color: '#0f172a', fontSize: '0.9rem' }}>{detalhesCicloVida.fornecedor}</strong>
              </div>
              <div>
                <span style={{ display: 'block', fontSize: '0.75rem', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '4px' }}>Desenho SAP</span>
                <strong style={{ color: '#0f172a', fontSize: '0.9rem' }}>{detalhesCicloVida.desenhoSAP}</strong>
              </div>
              <div>
                <span style={{ display: 'block', fontSize: '0.75rem', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '4px' }}>Referência</span>
                <strong style={{ color: '#0f172a', fontSize: '0.9rem' }}>{detalhesCicloVida.referencia}</strong>
              </div>
              <div>
                <span style={{ display: 'block', fontSize: '0.75rem', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '4px' }}>NF Principal</span>
                <strong style={{ color: '#0f172a', fontSize: '0.9rem' }}>{detalhesCicloVida.nfEntrada}</strong>
              </div>
              <div style={{ gridColumn: 'span 4' }}>
                <span style={{ display: 'block', fontSize: '0.75rem', fontWeight: '700', color: '#94a3b8', textTransform: 'uppercase', marginBottom: '4px' }}>Descrição</span>
                <span style={{ color: '#334155', fontSize: '0.9rem' }}>{detalhesCicloVida.descricao}</span>
              </div>
            </div>

            <div style={{ overflowY: 'auto', padding: '24px', flex: 1, backgroundColor: '#ffffff' }}>
              <div style={{ position: 'relative', paddingLeft: '16px', borderLeft: '2px solid #e2e8f0' }}>
                {movimentosCicloVida.map((mov, index) => (
                  <div key={mov.idUnico} style={{ position: 'relative', marginBottom: index === movimentosCicloVida.length - 1 ? '0' : '24px' }}>
                    
                    <div style={{ position: 'absolute', left: '-21px', top: '4px', width: '10px', height: '10px', borderRadius: '50%', backgroundColor: mov.isEntrada ? '#10b981' : '#ef4444', border: '2px solid #fff', boxShadow: '0 0 0 1px #e2e8f0' }}></div>
                    
                    <div style={{ backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '16px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '12px' }}>
                        <div>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '4px' }}>
                            {renderFluxo(mov.tipoOriginal)}
                            <span style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: '500' }}>{mov.dataSaida}</span>
                          </div>
                          <div style={{ fontSize: '0.875rem', color: '#334155', display: 'flex', gap: '16px' }}>
                            <span><strong>PL/BS:</strong> {mov.bsSaida !== '-' ? mov.bsSaida : 'S/ PL'}</span>
                            <span><strong>PS:</strong> {mov.solicitacao}</span>
                          </div>
                        </div>
                        
                        <div style={{ 
                          backgroundColor: mov.isEntrada ? '#ecfdf5' : '#fef2f2', color: mov.isEntrada ? '#059669' : '#dc2626', 
                          border: `1px solid ${mov.isEntrada ? '#a7f3d0' : '#fecaca'}`, padding: '6px 12px', borderRadius: '8px', 
                          fontWeight: '700', fontSize: '1rem', fontFamily: 'monospace' 
                        }}>
                          {mov.isEntrada ? '+' : '-'}{mov.qtdMovimentada} <span style={{ fontSize: '0.75rem', fontWeight: 'normal' }}>{mov.unidadeMedida}</span>
                        </div>
                      </div>
                      
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', borderTop: '1px solid #e2e8f0', paddingTop: '12px', marginTop: '8px' }}>
                        <div className="avatar-solicitante" style={{ width: '24px', height: '24px', fontSize: '0.7rem' }}>{getIniciais(mov.solicitante)}</div>
                        <span style={{ fontSize: '0.875rem', color: '#475569' }}>Solicitado por <strong>{mov.solicitante}</strong></span>
                        <span style={{ color: '#cbd5e1' }}>•</span>
                        <span style={{ fontSize: '0.875rem', color: '#475569' }}>Destino/WBS: <strong>{mov.wbs}</strong></span>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
            
          </div>
        </div>
      )}

      <FiltroTraceabillyModal
        aberto={modalFiltroAberto}
        onClose={() => setModalFiltroAberto(false)}
        dadosTabela={itensArquivados}
        filtros={filtrosAvancados}
        setFiltros={setFiltrosAvancados} 
        onLimpar={handleLimparFiltros}
      />

      {modalReverter && itemReverter && (
        <div style={{ position: 'fixed', top: 0, left: 0, width: '100vw', height: '100vh', backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 1000, animation: 'fadeIn 0.2s ease-out' }}>
          <div style={{ background: '#fff', padding: '24px', borderRadius: '12px', width: '450px', maxWidth: '90%', boxShadow: '0 10px 25px rgba(0,0,0,0.1)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #e2e8f0', paddingBottom: '12px', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: '8px', color: '#1e293b', fontSize: '1.125rem' }}><RotateCcw size={20} color="#2563eb" /> Reverter ao Estoque</h3>
              <button onClick={() => setModalReverter(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}><X size={20} /></button>
            </div>
            <div style={{ marginBottom: '20px', backgroundColor: '#f8fafc', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <p style={{ margin: '0 0 4px 0', fontSize: '0.875rem', color: '#475569' }}>Vai devolver itens retirados pela solicitação <strong>{itemReverter.solicitacao}</strong>.</p>
              <p style={{ margin: 0, fontSize: '0.875rem', fontWeight: '600', color: '#1e293b' }}>{itemReverter.fornecedor} — {itemReverter.descricao}</p>
            </div>
            <div style={{ marginBottom: '24px' }}>
              <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: '700', color: '#64748b', marginBottom: '8px' }}>QUANTIDADE A DEVOLVER (MÁX: {itemReverter.qtdMovimentada})</label>
              <input type="number" min="1" max={itemReverter.qtdMovimentada} value={qtdReverter} onChange={(e) => setQtdReverter(e.target.value)} style={{ width: '100%', padding: '12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '1rem', outline: 'none', boxSizing: 'border-box', color: '#2563eb', fontWeight: 'bold' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
              <button onClick={() => setModalReverter(false)} style={{ background: '#f1f5f9', color: '#475569', border: '1px solid #cbd5e1', padding: '8px 16px', borderRadius: '8px', cursor: 'pointer', fontWeight: '600' }}>Cancelar</button>
              <button onClick={confirmarReversao} style={{ background: '#2563eb', color: '#fff', border: 'none', padding: '8px 16px', borderRadius: '8px', cursor: 'pointer', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '6px' }}><RotateCcw size={16} /> Confirmar Devolução</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}


