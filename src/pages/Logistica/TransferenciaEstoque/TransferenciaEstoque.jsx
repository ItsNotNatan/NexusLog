// =================================================================
// ARQUIVO: src/pages/Logistica/TransferenciaEstoque/TransferenciaEstoque.jsx
// =================================================================
import React, { useState, useEffect, useContext, useMemo } from 'react';
import { Lock, FileText, Search, CheckSquare, Square, Box, Download, ArrowRight, Loader2, Filter, ChevronLeft, ChevronRight, MapPin } from 'lucide-react';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { io } from 'socket.io-client';

import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import { apiFetch, urlDoServidor } from '../../../services/api';
import FiltroTransferenciaModal from '../../../components/FiltroTransferenciaModal/FiltroTransferenciaModal'; // ✨ IMPORTAÇÃO DO NOVO MODAL
import './TransferenciaEstoque.css';

const obterNomeFilialCurto = (codigo) => {
  if (!codigo || codigo === '-') return 'N/D';
  const codLimpo = String(codigo).toUpperCase().trim();
  switch (codLimpo) {
    case "BR02": return "Santo André, SP";
    case "BR04": return "Goiana";
    case "BR06": return "Betim";
    case "TODOS": return "Todas as Filiais";
    default: return codigo;
  }
};

const valorSeguro = (v1, v2) => {
  const isValid = v => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== '-' && String(v).trim() !== 'null';
  if (isValid(v1)) return v1;
  if (isValid(v2)) return v2;
  return '';
};

const passaNoFiltroPreparado = (valorItem, valoresPermitidos) => (
  !valoresPermitidos || valoresPermitidos.has(String(valorItem))
);

export default function TransferenciaEstoque() {
  const { carregandoInicial, filiaisGlobais } = useContext(AuthContext);
  const { showAlert } = useAlert();

  const [solicitacoes, setSolicitacoes] = useState([]);
  const [estoqueGlobal, setEstoqueGlobal] = useState([]);
  const [carregando, setCarregando] = useState(true);
  
  const [termoBusca, setTermoBusca] = useState('');
  const [filtroOrigem, setFiltroOrigem] = useState('TODAS'); 
  
  const [selecionadosIds, setSelecionadosIds] = useState(new Set());

  const [paginaAtual, setPaginaAtual] = useState(1);
  const itensPorPagina = 20;

  // ✨ NOVOS ESTADOS PARA O FILTRO AVANÇADO
  const [modalFiltroAberto, setModalFiltroAberto] = useState(false);
  const [filtrosAvancados, setFiltrosAvancados] = useState({
    filial: '', tipo: '', ps: '', pl: '', solicitante: '', wbs: ''
  });

  const listaDeFiliais = useMemo(() => {
    if (filiaisGlobais && filiaisGlobais.length > 0) {
      return [{ id: 'TODAS', nome: 'Todas' }, ...filiaisGlobais];
    }
    return [
      { id: 'TODAS', nome: 'Todas' },
      { id: 'BR02', nome: 'Santo André' },
      { id: 'BR04', nome: 'Goiana' },
      { id: 'BR06', nome: 'Betim' }
    ];
  }, [filiaisGlobais]);

  useEffect(() => {
    if (carregandoInicial) return undefined;

    let ativo = true;
    let timerAtualizacao = null;
    let buscaEmAndamento = false;
    let buscaPendente = false;

    const buscarTransferencias = async (silencioso = false) => {
      if (!ativo) return;

      // Evita duas consultas completas simultâneas. Uma atualização recebida
      // durante a consulta agenda apenas mais uma leitura ao final.
      if (buscaEmAndamento) {
        buscaPendente = true;
        return;
      }

      buscaEmAndamento = true;
      if (!silencioso) setCarregando(true);

      try {
        do {
          buscaPendente = false;

          const [resultadoSol, resultadoEst] = await Promise.all([
            apiFetch(`/solicitacoes/listar?limit=1000&t=${Date.now()}`),
            apiFetch('/estoque/listar?rastreabilidade=true')
          ]);

          if (!ativo) return;

          if (resultadoEst.sucesso) {
            setEstoqueGlobal(resultadoEst.dados);
          }

          if (resultadoSol.sucesso) {
            const transferencias = resultadoSol.dados.filter(
              s => (
                s.tipo === 'Material' ||
                s.tipo === 'Transferencia WBS' ||
                s.tipo === 'Transfer. WBS' ||
                s.tipo === 'Crossdocking'
              ) &&
              (s.status === 'Em Separação' || s.status === 'Concluído') &&
              (s.pl && s.pl !== '-' && s.pl !== '—')
            );
            setSolicitacoes(transferencias);
          } else {
            showAlert("Erro", resultadoSol.erro || "Falha ao carregar transferências.", "error");
          }
        } while (buscaPendente && ativo);
      } catch (error) {
        if (ativo && !silencioso) {
          showAlert("Erro de Conexão", "Não foi possível ligar ao servidor.", "error");
        }
      } finally {
        buscaEmAndamento = false;
        if (ativo && !silencioso) setCarregando(false);

        // Se chegou um evento enquanto a última leitura terminava, não perde
        // a atualização: executa uma nova leitura silenciosa.
        if (ativo && buscaPendente) {
          buscarTransferencias(true);
        }
      }
    };

    const agendarAtualizacao = () => {
      if (timerAtualizacao) clearTimeout(timerAtualizacao);
      timerAtualizacao = setTimeout(() => {
        timerAtualizacao = null;
        buscarTransferencias(true);
      }, 300);
    };

    buscarTransferencias();

    const SOCKET_URL = urlDoServidor();
    const socket = io(SOCKET_URL, { transports: ['websocket', 'polling'] });
    socket.on('solicitacoes_atualizadas', agendarAtualizacao);

    return () => {
      ativo = false;
      if (timerAtualizacao) clearTimeout(timerAtualizacao);
      socket.disconnect();
    };
  }, [carregandoInicial, showAlert]);

  const handleLimparFiltros = () => {
    setFiltrosAvancados({ filial: '', tipo: '', ps: '', pl: '', solicitante: '', wbs: '' });
  };

  const filtrosAvancadosPreparados = useMemo(() => ({
    filial: filtrosAvancados.filial ? new Set(String(filtrosAvancados.filial).split(',')) : null,
    tipo: filtrosAvancados.tipo ? new Set(String(filtrosAvancados.tipo).split(',')) : null,
    ps: filtrosAvancados.ps ? new Set(String(filtrosAvancados.ps).split(',')) : null,
    pl: filtrosAvancados.pl ? new Set(String(filtrosAvancados.pl).split(',')) : null,
    solicitante: filtrosAvancados.solicitante ? new Set(String(filtrosAvancados.solicitante).split(',')) : null,
    wbs: filtrosAvancados.wbs ? new Set(String(filtrosAvancados.wbs).split(',')) : null
  }), [filtrosAvancados]);

  const transferenciasFiltradas = useMemo(() => {
    const termo = termoBusca ? termoBusca.toLowerCase() : '';

    // Os filtros rápido, textual e avançado são aplicados em uma só passagem.
    return solicitacoes.filter(sol => {
      if (filtroOrigem !== 'TODAS' && sol.filial !== filtroOrigem) return false;

      if (termo && !(
        (sol.ps && sol.ps.toLowerCase().includes(termo)) ||
        (sol.pl && sol.pl.toLowerCase().includes(termo)) ||
        (sol.solicitante && sol.solicitante.toLowerCase().includes(termo)) ||
        (sol.filial && sol.filial.toLowerCase().includes(termo)) ||
        (sol.wbs && sol.wbs.toLowerCase().includes(termo))
      )) return false;

      if (!passaNoFiltroPreparado(sol.filial, filtrosAvancadosPreparados.filial)) return false;
      if (!passaNoFiltroPreparado(sol.tipo, filtrosAvancadosPreparados.tipo)) return false;
      if (!passaNoFiltroPreparado(sol.ps, filtrosAvancadosPreparados.ps)) return false;
      if (!passaNoFiltroPreparado(sol.pl, filtrosAvancadosPreparados.pl)) return false;
      if (!passaNoFiltroPreparado(sol.solicitante, filtrosAvancadosPreparados.solicitante)) return false;
      if (!passaNoFiltroPreparado(sol.wbs, filtrosAvancadosPreparados.wbs)) return false;

      return true;
    });
  }, [solicitacoes, termoBusca, filtroOrigem, filtrosAvancadosPreparados]);

  useEffect(() => {
    setPaginaAtual(1);
    limparSelecao();
  }, [termoBusca, filtroOrigem, filtrosAvancados]);

  const totalPaginas = Math.max(1, Math.ceil(transferenciasFiltradas.length / itensPorPagina));
  
  useEffect(() => {
    if (paginaAtual > totalPaginas) setPaginaAtual(totalPaginas);
  }, [transferenciasFiltradas.length, totalPaginas, paginaAtual]);

  const indexInicio = (paginaAtual - 1) * itensPorPagina;
  const transferenciasPaginadas = useMemo(
    () => transferenciasFiltradas.slice(indexInicio, indexInicio + itensPorPagina),
    [transferenciasFiltradas, indexInicio]
  );

  const toggleSelecao = (idOriginal) => {
    const novoSet = new Set(selecionadosIds);
    if (novoSet.has(idOriginal)) {
      novoSet.delete(idOriginal);
    } else {
      novoSet.add(idOriginal);
    }
    setSelecionadosIds(novoSet);
  };

  const selecionarTodos = () => {
    const ids = transferenciasFiltradas.map(t => t.idOriginal || t.id); 
    setSelecionadosIds(new Set(ids));
  };

  const limparSelecao = () => {
    setSelecionadosIds(new Set());
  };

  // Índice O(1) por ID: evita percorrer todo o estoque para cada item selecionado.
  const estoquePorId = useMemo(() => {
    const indice = new Map();
    estoqueGlobal.forEach(registro => indice.set(registro.id, registro));
    return indice;
  }, [estoqueGlobal]);

  const itensConsolidados = useMemo(() => {
    const itens = [];
    solicitacoes.forEach(sol => {
      const idReal = sol.idOriginal || sol.id;
      if (selecionadosIds.has(idReal) && sol.itens) {
        const partesWBS = sol.wbs && sol.wbs.includes('➔') ? sol.wbs.split('➔') : null;
        const origemWBS = partesWBS ? partesWBS[0]?.trim() : '-';
        const destinoWBS = partesWBS ? partesWBS[1]?.trim() : sol.wbs;

        sol.itens.forEach(item => {
          const itemFisico = item.estoque_id
            ? (estoquePorId.get(item.estoque_id) || null)
            : null;

          itens.push({
            ...item,
            solicitacao_ps: sol.ps,
            solicitacao_bs: sol.pl,
            wbs_origem: origemWBS,
            wbs_destino: destinoWBS,
            filial_origem: sol.filial,
            
            desenho_sap_manual: valorSeguro(item.desenho_sap_manual || item.desenho_sap, itemFisico?.desenho_sap),
            part_number_manual: valorSeguro(item.part_number_manual || item.part_number, itemFisico?.part_number),
            descricao_manual: valorSeguro(item.descricao_manual || item.descricao, itemFisico?.descricao),
            referencia: valorSeguro(item.referencia, itemFisico?.referencia),
            fornecedor: valorSeguro(item.fornecedor, itemFisico?.fornecedor),
            nf_entrada: valorSeguro(item.nf_entrada, itemFisico?.nf_entrada),
            nome_projeto: valorSeguro(item.nome_projeto, itemFisico?.nome_projeto),
            emissao_nf: valorSeguro(item.emissao_nf, itemFisico?.emissao_nf),
            receb_nf: valorSeguro(item.receb_nf, itemFisico?.receb_nf),
            documento_compras: valorSeguro(item.documento_compras, itemFisico?.documento_compras),
            valor_unitario_manual: valorSeguro(item.valor_unitario_manual, itemFisico?.valor_unitario),
            centro: valorSeguro(item.centro, itemFisico?.centro),
            deposito: valorSeguro(item.deposito, itemFisico?.deposito),
            unidade_medida_manual: valorSeguro(item.unidade_medida_manual, itemFisico?.unidade_medida) || 'Unid'
          });
        });
      }
    });
    return itens;
  }, [solicitacoes, selecionadosIds, estoquePorId]);

  const exportarExcel = async () => {
    if (itensConsolidados.length === 0) return;

    try {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Itens Transferidos');

      worksheet.columns = [
        { header: 'NUM SAP | DESENHO', key: 'sap', width: 20 },
        { header: 'REFERÊNCIA', key: 'ref', width: 20 },
        { header: 'DESCRIÇÃO', key: 'desc', width: 40 },
        { header: 'FABRICANTE', key: 'pn', width: 25 },
        { header: 'QTDE ENTRADA', key: 'qtd', width: 15 },
        { header: 'UNID. MEDIDA', key: 'unid', width: 15 },
        { header: 'NUM DA NOTA FISCAL', key: 'nf', width: 20 },
        { header: 'FORNECEDOR / REGISTRO', key: 'fornecedor', width: 25 },
        { header: 'CENTRO DE CUSTO - WBS', key: 'wbs', width: 25 },
        { header: 'NOME CENTRO DE CUSTO / PROJETO', key: 'projeto', width: 35 },
        { header: 'EMISSÃO NF', key: 'emi', width: 15 },
        { header: 'RECEB. NF', key: 'rec', width: 15 },
        { header: 'Nº PEDIDO DE COMPRA / CPV', key: 'doc', width: 25 },
        { header: 'VLR. UNITÁRIO NOTA FISCAL', key: 'val', width: 25 },
        { header: 'FILIAL', key: 'filial', width: 15 },
        { header: 'DEPÓSITO', key: 'dep', width: 15 },
        { header: 'ALOCAÇÃO', key: 'aloc', width: 20 }
      ];

      const linhaCabecalho = worksheet.getRow(1);
      linhaCabecalho.eachCell((cell) => {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
        cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
        cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } };
      });
      linhaCabecalho.height = 25;

      itensConsolidados.forEach(item => {
        const wbsFinal = item.wbs_destino && item.wbs_destino !== '-' ? item.wbs_destino : (item.wbs_element || '-');

        worksheet.addRow({
          sap: item.desenho_sap_manual || '-',
          ref: item.referencia || '-',
          desc: item.descricao_manual || '-',
          pn: item.part_number_manual || '-',
          qtd: item.quantidade_solicitada || 1,
          unid: item.unidade_medida_manual || 'Unid',
          nf: item.nf_entrada || '-',
          fornecedor: item.fornecedor || '-',
          wbs: wbsFinal,
          projeto: item.nome_projeto || '-',
          emi: item.emissao_nf || '-',
          rec: item.receb_nf || '-',
          doc: item.documento_compras || '-',
          val: item.valor_unitario_manual || 0,
          filial: item.centro || '-',
          dep: item.deposito || '20',
          aloc: `[TR] De: ${item.wbs_origem} (${item.solicitacao_ps})`
        });
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      saveAs(blob, `Transferencias_Exportadas_${new Date().toISOString().slice(0, 10)}.xlsx`);

      showAlert("Sucesso!", "Ficheiro Excel gerado com todos os dados resgatados. Pode importá-lo diretamente.", "success");
      limparSelecao();
      
    } catch (error) {
      console.error("Erro ao gerar Excel:", error);
      showAlert("Erro", "Ocorreu um problema ao gerar o ficheiro Excel.", "error");
    }
  };

  return (
    <div className="transf-estoque-wrapper">
      
      <header className="transf-estoque-cabecalho">
        <div>
          <h1>Transferência de Estoque</h1>
          <p>Selecione múltiplas transferências ou saídas aprovadas (com PL) e exporte todos os itens e referências em um único Excel</p>
        </div>
        <div className="badge-exclusivo">
          <Lock size={14} /> Exclusivo Logística
        </div>
      </header>

      <div className="transf-banner-info">
        <FileText size={24} className="transf-banner-icone" />
        <div className="transf-banner-conteudo">
          <h3>Como funciona a exportação?</h3>
          <ol>
            <li>Selecione as operações na lista à esquerda.</li>
            <li>O sistema cruza as informações e resgata todos os detalhes invisíveis (Preços, Fornecedores, etc.).</li>
            <li>Ao Exportar, é gerado o Excel no formato exato da página de <strong>Entrada de Estoque</strong>.</li>
            <li>Na filial de destino, basta importar o Excel e o histórico completo é herdado automaticamente.</li>
          </ol>
        </div>
      </div>

      <div className="transf-grid-colunas">
        
        <div className="transf-cartao" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="transf-cartao-header">
            <h3 className="transf-cartao-titulo">Operações de Saída Aprovadas</h3>
            <span className="badge-contagem-simples">{transferenciasFiltradas.length} registro(s)</span>
          </div>

          <div className="transf-controles">
            
            <div style={{ display: 'flex', gap: '8px', marginBottom: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
              <MapPin size={16} color="#64748b" style={{ marginRight: '4px' }} />
              {listaDeFiliais.map(filial => (
                <button 
                  key={filial.id}
                  onClick={() => setFiltroOrigem(filial.id)}
                  style={{
                    padding: '6px 12px',
                    borderRadius: '999px',
                    border: filtroOrigem === filial.id ? 'none' : '1px solid #cbd5e1',
                    backgroundColor: filtroOrigem === filial.id ? '#3b82f6' : '#ffffff',
                    color: filtroOrigem === filial.id ? '#ffffff' : '#475569',
                    fontSize: '0.75rem',
                    fontWeight: '600',
                    cursor: 'pointer',
                    transition: 'all 0.2s'
                  }}
                >
                  {filial.id === 'TODAS' ? 'Todas as Filiais' : filial.id}
                </button>
              ))}
            </div>

            {/* ✨ MUDANÇA: Barra de Pesquisa + Botão de Filtro Avançado lado a lado */}
            <div style={{ display: 'flex', gap: '12px', height: '42px', alignItems: 'stretch', marginBottom: '16px' }}>
              <div className="transf-pesquisa-wrapper" style={{ flex: 1, margin: 0, height: '100%', position: 'relative' }}>
                <Search size={16} className="icone-busca" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
                <input 
                  type="text" 
                  placeholder="Buscar PS, PL, solicitante, filial..." 
                  value={termoBusca}
                  onChange={(e) => setTermoBusca(e.target.value)}
                  style={{ width: '100%', height: '100%', paddingLeft: '36px', boxSizing: 'border-box' }}
                />
              </div>
              <button 
                onClick={() => setModalFiltroAberto(true)}
                style={{ 
                  display: 'flex', alignItems: 'center', gap: '8px', padding: '0 16px', borderRadius: '8px', 
                  border: '1px solid #cbd5e1', backgroundColor: '#ffffff', color: '#334155', fontSize: '0.875rem', 
                  fontWeight: '600', cursor: 'pointer', transition: 'background 0.2s'
                }}
              >
                <Filter size={18} color="#475569" />
                Filtros
                {Object.values(filtrosAvancados).some(v => v !== '') && (
                  <span style={{ width: '8px', height: '8px', backgroundColor: '#3b82f6', borderRadius: '50%' }}></span>
                )}
              </button>
            </div>
            
            <div className="transf-acoes-selecao">
              <button className="btn-selecao" onClick={selecionarTodos} disabled={transferenciasFiltradas.length === 0}>
                <CheckSquare size={16} /> Selecionar todos
              </button>
              <button 
                className={`btn-selecao ${selecionadosIds.size === 0 ? 'inativo' : ''}`} 
                onClick={limparSelecao}
                disabled={selecionadosIds.size === 0}
              >
                <Square size={16} /> Limpar
              </button>
            </div>
          </div>

          <div className="transf-lista-scroll" style={{ flex: 1 }}>
            {carregando ? (
              <div style={{ display: 'flex', justifyContent: 'center', padding: '40px', color: '#94a3b8' }}>
                <Loader2 size={24} className="animate-spin" />
              </div>
            ) : transferenciasFiltradas.length === 0 ? (
              <div style={{ padding: '32px', textAlign: 'center', color: '#94a3b8', fontSize: '0.875rem' }}>
                Nenhuma operação de saída encontrada para esta filial.
              </div>
            ) : (
              transferenciasPaginadas.map(sol => {
                const idReal = sol.idOriginal || sol.id;
                const isSelected = selecionadosIds.has(idReal);
                
                const filialOrigem = sol.filial || 'N/D';
                const destinoVisivel = sol.wbs && sol.wbs.includes('➔') ? sol.wbs.split('➔')[1]?.trim() : sol.wbs;

                return (
                  <div 
                    key={idReal} 
                    className={`transf-item ${isSelected ? 'selecionado' : ''}`}
                    onClick={() => toggleSelecao(idReal)}
                  >
                    <div className="transf-checkbox-container">
                      <input 
                        type="checkbox" 
                        className="transf-checkbox-custom"
                        checked={isSelected}
                        onChange={() => {}} 
                      />
                    </div>
                    <div className="transf-item-info">
                      <div className="transf-linha-id">
                        {sol.ps}
                        {sol.pl && sol.pl !== '-' && (
                          <span className="badge-bs">{sol.pl.replace('PL #', 'BS ')}</span>
                        )}
                      </div>
                      <div className="transf-nome">{sol.solicitante?.toUpperCase()}</div>
                      <div className="transf-rota">
                        {filialOrigem} — {obterNomeFilialCurto(filialOrigem)} <ArrowRight size={12} /> {destinoVisivel}
                      </div>
                      <div className="transf-linha-badges">
                        <span className="badge-item-count">{sol.itens?.length || 0} item(ns)</span>
                        <span className="badge-status-concluido" style={{ backgroundColor: '#ecfdf5', color: '#10b981', border: '1px solid #a7f3d0', padding: '2px 8px', borderRadius: '4px', fontSize: '0.70rem', fontWeight: '600' }}>{sol.status}</span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {totalPaginas > 1 && (
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '12px 16px', borderTop: '1px solid #f1f5f9', backgroundColor: '#ffffff' }}>
              <div style={{ fontSize: '0.80rem', color: '#64748b' }}>
                Página <strong>{paginaAtual}</strong> de <strong>{totalPaginas}</strong>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button 
                  onClick={() => setPaginaAtual(prev => Math.max(prev - 1, 1))}
                  disabled={paginaAtual === 1}
                  style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 10px', backgroundColor: paginaAtual === 1 ? '#f8fafc' : '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '0.80rem', fontWeight: '500', color: paginaAtual === 1 ? '#94a3b8' : '#334155', cursor: paginaAtual === 1 ? 'not-allowed' : 'pointer', transition: 'all 0.2s' }}
                >
                  <ChevronLeft size={14} /> Anterior
                </button>
                <button 
                  onClick={() => setPaginaAtual(prev => Math.min(prev + 1, totalPaginas))}
                  disabled={paginaAtual === totalPaginas}
                  style={{ display: 'flex', alignItems: 'center', gap: '4px', padding: '4px 10px', backgroundColor: paginaAtual === totalPaginas ? '#f8fafc' : '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '0.80rem', fontWeight: '500', color: paginaAtual === totalPaginas ? '#94a3b8' : '#334155', cursor: paginaAtual === totalPaginas ? 'not-allowed' : 'pointer', transition: 'all 0.2s' }}
                >
                  Próxima <ChevronRight size={14} />
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="transf-cartao">
          <div className="transf-cartao-header">
            <h3 className="transf-cartao-titulo">
              <FileText size={18} color="#3b82f6" />
              Itens Consolidados
              <span className="badge-contagem-simples" style={{ marginLeft: '8px' }}>{itensConsolidados.length} item(ns)</span>
            </h3>
            
            <button 
              className="btn-exportar" 
              onClick={exportarExcel}
              disabled={itensConsolidados.length === 0}
            >
              <Download size={16} /> Exportar Excel
            </button>
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {itensConsolidados.length === 0 ? (
              <div className="estado-vazio-consolidado">
                <Box size={48} strokeWidth={1} style={{ opacity: 0.5 }} />
                <p>Selecione envios à esquerda para ver os itens consolidados</p>
              </div>
            ) : (
              <table className="tabela-consolidada">
                <thead>
                  <tr>
                    <th>Part Number</th>
                    <th>Descrição</th>
                    <th style={{ textAlign: 'center' }}>Qtd</th>
                    <th>Referência</th>
                  </tr>
                </thead>
                <tbody>
                  {itensConsolidados.map((item, idx) => (
                    <tr key={idx}>
                      <td style={{ fontWeight: '600', fontFamily: 'monospace' }}>
                        {item.part_number_manual || item.part_number || '-'}
                      </td>
                      <td>{item.descricao_manual || item.descricao || '-'}</td>
                      <td style={{ textAlign: 'center', color: '#2563eb', fontWeight: '600' }}>
                        {item.quantidade_solicitada} <span style={{fontSize: '0.7rem', color: '#64748b'}}>{item.unidade_medida_manual || 'Unid'}</span>
                      </td>
                      <td style={{ fontSize: '0.75rem', color: '#64748b' }}>
                        {item.referencia || '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

      </div>

      {/* ✨ RENDERIZAÇÃO DO MODAL DE FILTRO */}
      <FiltroTransferenciaModal
        aberto={modalFiltroAberto}
        onClose={() => setModalFiltroAberto(false)}
        dadosTabela={solicitacoes}
        filtros={filtrosAvancados}
        setFiltros={setFiltrosAvancados} 
        onLimpar={handleLimparFiltros}
      />
    </div>
  );
}
