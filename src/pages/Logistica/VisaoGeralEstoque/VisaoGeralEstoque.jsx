// =================================================================
// ARQUIVO: src/pages/Logistica/VisaoGeralEstoque/VisaoGeralEstoque.jsx
// =================================================================
import React, { useState, useEffect, useContext } from 'react';
import { Search, Loader2, PackageOpen, X, History, Download, DollarSign, ChevronLeft, ChevronRight, Filter, Trash2 } from 'lucide-react';
import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import { apiFetch, urlDoServidor } from '../../../services/api';
import TabelaDemandas from '../../../components/TabelaDemandas/TabelaDemandas';
// ✨ IMPORTAR O NOVO MODAL
import FiltroEstoque from '../../../components/FiltroEstoque/FiltroEstoque'; 
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { io } from 'socket.io-client';
import './VisaoGeralEstoque.css';

export default function VisaoGeralEstoque({ perfil }) {
  const { estoqueAtual, filiaisGlobais, usuario } = useContext(AuthContext);
  const { showAlert, showLoading, closeAlert } = useAlert();

  const [estoque, setEstoque] = useState([]);
  const [carregando, setCarregando] = useState(true);
  const [termoPesquisa, setTermoPesquisa] = useState('');

  // ✨ ESTADOS PARA OS FILTROS AVANÇADOS (Agora com 'referencia' incluída!)
  const [modalFiltroAberto, setModalFiltroAberto] = useState(false);
  const [filtrosAvancados, setFiltrosAvancados] = useState({
    sap: '',
    wbs: '',
    nf: '',
    pedido: '',
    fabricante: '',
    fornecedor: '',
    referencia: '', // ✨ ADICIONADO AQUI
    status_saldo: 'TODOS'
  });

  const [paginaAtual, setPaginaAtual] = useState(1);
  const itensPorPagina = 20;

  const podeEditar = usuario?.cargo === 'ADM' || usuario?.cargo === 'LIDER';
  const podeExcluir = usuario?.cargo === 'ADM';
  const [itemParaExcluir, setItemParaExcluir] = useState(null);
  const [excluindoItem, setExcluindoItem] = useState(false);

  const [modalAberto, setModalAberto] = useState(false);
  const [itemSelecionado, setItemSelecionado] = useState(null);
  const [historicoDemandas, setHistoricoDemandas] = useState([]);
  const [carregandoHistorico, setCarregandoHistorico] = useState(false);
  const [modalHistoricoEntradasAberto, setModalHistoricoEntradasAberto] = useState(false);
  const [itemHistoricoEntradas, setItemHistoricoEntradas] = useState(null);
  const [historicoEntradas, setHistoricoEntradas] = useState([]);
  const [totalHistoricoEntradas, setTotalHistoricoEntradas] = useState(0);
  const [carregandoHistoricoEntradas, setCarregandoHistoricoEntradas] = useState(false);
  const [editCell, setEditCell] = useState({ id: null, field: null });
  const [editValue, setEditValue] = useState("");

  const obterNomeFilialDinamico = (codigo) => {
    if (!codigo || codigo === '-') return 'N/D';
    const codLimpo = String(codigo).toUpperCase().trim();
    if (codLimpo === "TODOS") return "Todas as Filiais";
    const filialEncontrada = filiaisGlobais.find(f => f.id === codLimpo);
    return filialEncontrada ? filialEncontrada.nome : codigo;
  };

  const formatarData = (dataStr) => {
    if (!dataStr || dataStr === '-') return '-';
    if (dataStr.includes('/')) return dataStr;
    try {
      return new Date(dataStr).toLocaleDateString('pt-BR', { timeZone: 'UTC' });
    } catch {
      return dataStr;
    }
  };

  const formatarMoedaLocal = (valor) => {
    if (valor === undefined || valor === null || valor === '-' || String(valor).trim() === 'NaN' || String(valor).trim() === '') return '-';
    if (typeof valor === 'string' && valor.includes('R$')) return valor;

    const numero = parseFloat(String(valor).replace(',', '.'));
    if (!isNaN(numero)) return `R$ ${numero.toFixed(2).replace('.', ',')}`;

    return String(valor);
  };

  useEffect(() => {
    const buscarEstoque = async () => {
      try {
        setCarregando(true);
        const urlEstoque = estoqueAtual === 'TODOS' ? '/estoque/listar' : `/estoque/listar?filial=${estoqueAtual}`;
        const resposta = await apiFetch(urlEstoque);
        if (resposta.sucesso) setEstoque(resposta.dados || []);
      } catch (error) {
        showAlert("Erro", "Não foi possível carregar os dados.", "error");
      } finally {
        setCarregando(false);
      }
    };
    
    buscarEstoque();

    const socket = io(urlDoServidor(), { transports: ['websocket', 'polling'] });
    
    socket.on('estoque_atualizado', () => {
      console.log('⚡ Saldo de estoque alterado! Atualizando números...');
      buscarEstoque();
    });

    return () => socket.disconnect();
  }, [estoqueAtual, showAlert]);

  const handleDuploCliqueItem = async (item) => {
    setItemSelecionado(item);
    setModalAberto(true);
    setCarregandoHistorico(true);
    setHistoricoDemandas([]);

    try {
      const resposta = await apiFetch(`/solicitacoes/demandas/estoque/${item.id}`);

      if (resposta.sucesso && resposta.dados) {
        setHistoricoDemandas(resposta.dados);
      } else {
        showAlert("Erro", resposta.erro || "Falha ao buscar o histórico.", "error");
      }
    } catch (error) {
      console.error(error);
      showAlert("Erro", "Falha ao buscar o histórico de demandas.", "error");
    } finally {
      setCarregandoHistorico(false);
    }
  };

  const fecharModal = () => {
    setModalAberto(false);
    setItemSelecionado(null);
    setHistoricoDemandas([]);
  };


  const abrirHistoricoEntradas = async (item) => {
    setItemHistoricoEntradas(item);
    setHistoricoEntradas([]);
    setTotalHistoricoEntradas(0);
    setModalHistoricoEntradasAberto(true);
    setCarregandoHistoricoEntradas(true);

    try {
      const resposta = await apiFetch(`/estoque/${item.id}/historico-entradas`);
      if (!resposta.sucesso || !resposta.dados) {
        throw new Error(resposta.erro || 'Falha ao consultar o histórico de entradas.');
      }

      setHistoricoEntradas(Array.isArray(resposta.dados.historico) ? resposta.dados.historico : []);
      setTotalHistoricoEntradas(Number(resposta.dados.totalQuantidade) || 0);
    } catch (error) {
      console.error('Falha ao buscar histórico de entradas:', error);
      setModalHistoricoEntradasAberto(false);
      setItemHistoricoEntradas(null);
      showAlert('Erro', error.message || 'Não foi possível carregar o histórico de entradas.', 'error');
    } finally {
      setCarregandoHistoricoEntradas(false);
    }
  };

  const fecharModalHistoricoEntradas = () => {
    if (carregandoHistoricoEntradas) return;
    setModalHistoricoEntradasAberto(false);
    setItemHistoricoEntradas(null);
    setHistoricoEntradas([]);
    setTotalHistoricoEntradas(0);
  };

  const formatarDataHoraHistorico = (valor) => {
    if (!valor) return '-';
    const data = new Date(valor);
    return Number.isNaN(data.getTime()) ? '-' : data.toLocaleString('pt-BR');
  };


  const confirmarExclusaoItem = async () => {
    if (!itemParaExcluir || excluindoItem || !podeExcluir) return;

    setExcluindoItem(true);
    try {
      const resposta = await apiFetch(`/estoque/${encodeURIComponent(itemParaExcluir.id)}`, {
        method: 'DELETE',
      });

      if (!resposta?.sucesso) {
        throw new Error(resposta?.erro || 'O servidor não confirmou a exclusão.');
      }

      setEstoque((itens) => itens.filter((item) => String(item.id) !== String(itemParaExcluir.id)));
      setEditCell((atual) => atual.id === itemParaExcluir.id ? { id: null, field: null } : atual);
      setItemParaExcluir(null);

      if (resposta.auditoriaPendente) {
        showAlert(
          'Item inativado com pendência',
          'O item saiu do estoque operacional e os dados do administrador foram preservados. O fechamento da auditoria precisa ser verificado.',
          'warning'
        );
      } else {
        showAlert('Item inativado', 'O item foi retirado do estoque operacional e registrado no histórico.', 'success');
      }
    } catch (error) {
      showAlert('Não foi possível excluir', error.message || 'A operação foi bloqueada pelo servidor.', 'error');
    } finally {
      setExcluindoItem(false);
    }
  };

  const startEditing = (id, field, value, type) => {
    if (!podeEditar) return; 
    
    setEditCell({ id, field });
    let valFormatado = value || "";
    if (type === 'date' && valFormatado && valFormatado.includes('T')) {
      valFormatado = valFormatado.split('T')[0];
    }
    setEditValue(valFormatado);
  };

  const saveEditing = async (id, field, originalValue) => {
    if (String(editValue) !== String(originalValue || '')) {
      let valorFinal = editValue;
      if (field === 'quantidade_disponivel' || field === 'valor_unitario') {
        if (field === 'valor_unitario' && typeof editValue === 'string') {
           let v = editValue.replace(/[^\d.,-]/g, '');
           if (v.includes('.') && v.includes(',')) v = v.replace(/\./g, '').replace(',', '.');
           else if (v.includes(',')) v = v.replace(',', '.');
           valorFinal = parseFloat(v) || 0;
        } else {
           valorFinal = editValue ? Number(editValue) : 0;
        }
      }

      setEstoque(prev => prev.map(i => i.id === id ? { ...i, [field]: valorFinal } : i));

      try {
        const resposta = await apiFetch(`/estoque/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            [field]: valorFinal,
            usuario_editor: usuario?.nome_completo || usuario?.nome || 'Logística'
          })
        });

        if (resposta.sucesso) {
          showAlert("Sucesso!", "A informação foi atualizada no sistema.", "success");
        } else {
          showAlert("Erro", "Falha ao atualizar o campo no servidor.", "error");
        }
      } catch (error) {
        showAlert("Erro de Conexão", "Não foi possível ligar ao servidor.", "error");
      }
    }
    setEditCell({ id: null, field: null });
  };

  const handleKeyDown = (e, id, field, originalValue) => {
    if (e.key === 'Enter') saveEditing(id, field, originalValue);
    if (e.key === 'Escape') setEditCell({ id: null, field: null });
  };

  const CelulaEditavel = ({ item, field, type = 'text', renderFn, style = {}, placeholder = "" }) => {
    const isEditing = editCell.id === item.id && editCell.field === field;
    
    let val = item[field];
    if (field === 'fabricante' && !val) val = item.fabricante_manual;
    if (field === 'part_number' && !val) val = item.part_number_manual;
    
    const displayVal = renderFn ? renderFn(val) : (val || '-');

    if (!podeEditar) {
      return <span style={{ display: 'inline-block', width: '100%', minHeight: '18px', ...style }}>{displayVal}</span>;
    }

    if (isEditing) {
      return (
        <input
          autoFocus
          type={type}
          value={editValue}
          onChange={(e) => setEditValue(e.target.value)}
          onBlur={() => saveEditing(item.id, field, val)}
          onKeyDown={(e) => handleKeyDown(e, item.id, field, val)}
          onClick={(e) => {
            if (type === 'date' && e.target.showPicker) {
              e.target.showPicker();
            }
          }}
          placeholder={placeholder}
          style={{ width: '100%', padding: '6px 8px', boxSizing: 'border-box', border: '2px solid #3b82f6', borderRadius: '6px', outline: 'none', fontSize: '0.80rem', fontFamily: 'inherit', cursor: type === 'date' ? 'pointer' : 'text' }}
        />
      );
    }

    return (
      <div
        onClick={(e) => { e.stopPropagation(); startEditing(item.id, field, val, type); }}
        style={{ cursor: type === 'date' ? 'pointer' : 'text', border: '1px solid #e2e8f0', backgroundColor: '#f8fafc', borderRadius: '6px', padding: '4px 8px', display: 'inline-block', width: '100%', minHeight: '26px', boxSizing: 'border-box', transition: 'all 0.2s ease', ...style }}
        onMouseOver={(e) => { e.currentTarget.style.borderColor = '#93c5fd'; e.currentTarget.style.backgroundColor = '#ffffff'; e.currentTarget.style.boxShadow = '0 0 0 2px rgba(59, 130, 246, 0.1)'; }}
        onMouseOut={(e) => { e.currentTarget.style.borderColor = '#e2e8f0'; e.currentTarget.style.backgroundColor = '#f8fafc'; e.currentTarget.style.boxShadow = 'none'; }}
        title="Clique para editar este valor manualmente"
      >
        {displayVal}
      </div>
    );
  };

  const verificaFiltroAvancado = (valorItem, valorFiltro) => {
    if (!valorFiltro) return true;
    
    // Se for Intervalo (Range) ex: "123 - 456"
    if (valorFiltro.includes(' - ')) {
      const [de, ate] = valorFiltro.split(' - ');
      const val = String(valorItem).toUpperCase();
      const limiteInf = de ? String(de).toUpperCase() : null;
      const limiteSup = ate ? String(ate).toUpperCase() : null;

      if (limiteInf && limiteSup) return val >= limiteInf && val <= limiteSup;
      if (limiteInf) return val >= limiteInf;
      if (limiteSup) return val <= limiteSup;
    }
    
    // Se forem Múltiplas Tags separadas por vírgula
    const tagsArray = valorFiltro.split(',');
    return tagsArray.includes(String(valorItem));
  };

  // ✨ APLICAÇÃO DE TODOS OS FILTROS AO MESMO TEMPO
  const estoqueFiltrado = estoque.filter(item => {
    // 1. Filtro da Filial Global (Header)
    if (estoqueAtual && estoqueAtual !== 'TODOS') {
      const filialDoItem = item.filial_id || item.filial;
      if (filialDoItem !== estoqueAtual) return false;
    }

    // 2. Filtros Avançados (Modal)
    const fab = item.fabricante || item.fabricante_manual || '';
    if (!verificaFiltroAvancado(item.desenho_sap, filtrosAvancados.sap)) return false;
    if (!verificaFiltroAvancado(item.wbs, filtrosAvancados.wbs)) return false;
    if (!verificaFiltroAvancado(item.nf_entrada, filtrosAvancados.nf)) return false;
    if (!verificaFiltroAvancado(item.documento_compras, filtrosAvancados.pedido)) return false;
    if (!verificaFiltroAvancado(fab, filtrosAvancados.fabricante)) return false;
    if (!verificaFiltroAvancado(item.fornecedor, filtrosAvancados.fornecedor)) return false;
    
    // ✨ NOVO: Aplica a lógica matemática para o filtro da Referência
    if (!verificaFiltroAvancado(item.referencia, filtrosAvancados.referencia)) return false;

    // Status do Saldo (Especial do Modal)
    if (filtrosAvancados.status_saldo !== 'TODOS') {
      const reservado = Number(item.quantidade_reservada) || 0;
      const saldoAtual = Number(item.quantidade_disponivel) || 0;
      const saldoLivre = Math.max(0, saldoAtual - reservado);

      if (filtrosAvancados.status_saldo === 'COM_SALDO' && saldoLivre <= 0) return false;
      if (filtrosAvancados.status_saldo === 'ZERADOS' && saldoLivre > 0) return false;
      if (filtrosAvancados.status_saldo === 'TRANSFERENCIAS' && !item.is_transferencia && !item.isTransferencia) return false;
    }

    // 3. Pesquisa Rápida por Texto
    if (!termoPesquisa) return true;
    const termo = termoPesquisa.toLowerCase();
    return (
      (item.desenho_sap && item.desenho_sap.toLowerCase().includes(termo)) ||
      (item.fabricante && item.fabricante.toLowerCase().includes(termo)) || 
      (item.fabricante_manual && item.fabricante_manual.toLowerCase().includes(termo)) || 
      (item.descricao && item.descricao.toLowerCase().includes(termo)) ||
      (item.wbs && item.wbs.toLowerCase().includes(termo)) ||
      (item.fornecedor && item.fornecedor.toLowerCase().includes(termo)) ||
      (item.nf_entrada && item.nf_entrada.toLowerCase().includes(termo)) ||
      (item.nome_projeto && item.nome_projeto.toLowerCase().includes(termo)) ||
      // ✨ Permite pesquisar por referência na barra de pesquisa rápida também
      (item.referencia && item.referencia.toLowerCase().includes(termo)) 
    );
  });

  const kpiTotalItens = estoqueFiltrado.reduce((acc, item) => acc + (Number(item.quantidade_disponivel) || 0), 0);
  const kpiReservados = estoqueFiltrado.reduce((acc, item) => acc + (Number(item.quantidade_reservada) || 0), 0);
  
  const kpiDisponiveis = Math.max(0, kpiTotalItens - kpiReservados);
  
  const kpiValorTotal = estoqueFiltrado.reduce((acc, item) => {
    const qtd = Number(item.quantidade_disponivel) || 0;
    const valor = Number(item.valor_unitario) || 0;
    return acc + (qtd * valor);
  }, 0);

  const formatarQtd = (num) => new Intl.NumberFormat('pt-BR').format(num);

  useEffect(() => {
    setPaginaAtual(1); 
  }, [termoPesquisa, estoqueAtual, filtrosAvancados]);

  const totalPaginas = Math.max(1, Math.ceil(estoqueFiltrado.length / itensPorPagina));
  const indexPrimeiroItem = (paginaAtual - 1) * itensPorPagina;
  const indexUltimoItem = Math.min(paginaAtual * itensPorPagina, estoqueFiltrado.length);
  const estoquePaginado = estoqueFiltrado.slice(indexPrimeiroItem, paginaAtual * itensPorPagina);

  const handleExportarExcel = async () => {
    showLoading("A Gerar Excel", "Por favor, aguarde enquanto compilamos os dados do estoque...");
    
    try {
      const workbook = new ExcelJS.Workbook();
      const worksheet = workbook.addWorksheet('Visão Geral do Estoque');

      worksheet.columns = [
        { header: 'NUM SAP | DESENHO', key: 'sap', width: 20 },
        { header: 'REFERÊNCIA', key: 'ref', width: 20 },
        { header: 'DESCRIÇÃO', key: 'desc', width: 40 },
        { header: 'FABRICANTE', key: 'fab', width: 25 }, 
        { header: 'QTDE ENTRADA', key: 'qtd', width: 15 },
        { header: 'UNID. MEDIDA', key: 'unid', width: 15 },
        { header: 'NUM DA NOTA FISCAL', key: 'nf', width: 15 },
        { header: 'FORNECEDOR / REGISTRO', key: 'fornecedor', width: 25 },
        { header: 'CENTRO DE CUSTO - WBS', key: 'wbs', width: 25 },
        { header: 'NOME CENTRO DE CUSTO / PROJETO', key: 'projeto', width: 30 },
        { header: 'EMISSÃO NF', key: 'emi', width: 18 },
        { header: 'RECEB. NF', key: 'rec', width: 18 },
        { header: 'Nº PEDIDO DE COMPRA / CPV', key: 'doc', width: 25 },
        { header: 'VLR. UNITÁRIO NOTA FISCAL', key: 'val', width: 20 },
        { header: 'FILIAL', key: 'filial', width: 15 },
        { header: 'DEPÓSITO', key: 'dep', width: 15 },
        { header: 'ALOCAÇÃO', key: 'aloc', width: 20 }
      ];

      worksheet.getRow(1).eachCell((cell) => {
        cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
        cell.alignment = { vertical: 'middle', horizontal: 'center' };
      });

      estoqueFiltrado.forEach(item => {
        worksheet.addRow({
          sap: item.desenho_sap || '-',
          ref: item.referencia || '-',
          desc: item.descricao || '-',
          fab: item.fabricante || item.fabricante_manual || '-', 
          qtd: Number(item.quantidade_disponivel) || 0,
          unid: item.unidade_medida || '-',
          nf: item.nf_entrada || '-',
          fornecedor: item.fornecedor || '-',
          wbs: item.wbs || '-',
          projeto: item.nome_projeto || '-',
          emi: formatarData(item.emissao_nf),
          rec: formatarData(item.receb_nf),
          doc: item.documento_compras || '-',
          val: item.valor_unitario ? `R$ ${Number(item.valor_unitario).toFixed(2)}` : '-',
          filial: obterNomeFilialDinamico(item.filial_id || item.filial),
          dep: item.deposito || '-',
          aloc: item.alocacao || '-'
        });
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      saveAs(blob, `Visao_Geral_Estoque_${new Date().toISOString().split('T')[0]}.xlsx`);
      
    } catch (err) {
      console.error(err);
      showAlert("Erro na Exportação", "Houve um problema ao gerar o arquivo Excel.", "error");
    } finally {
      closeAlert();
    }
  };

  const handleFiltroChange = (e) => {
    const { name, value } = e.target;
    setFiltrosAvancados(prev => ({ ...prev, [name]: value }));
  };

  const handleLimparFiltros = () => {
    // ✨ Reseta todos os campos, incluindo a Referência
    setFiltrosAvancados({ sap: '', wbs: '', nf: '', pedido: '', fabricante: '', fornecedor: '', referencia: '', status_saldo: 'TODOS' });
  };

  return (
    <div className="visao-geral-container">

      <header className="vg-header">
        <div className="vg-header-titulos">
          <h1>Visão Geral do Estoque</h1>
          <p style={{ color: '#64748b', margin: 0 }}>
            {podeEditar ? (
              <>Dê um clique nas <strong style={{color: '#2563eb'}}>caixinhas</strong> para <strong>editar um campo manualmente</strong> ou duplo clique na linha para ver o <strong>histórico de fluxos</strong>.</>
            ) : (
              <>Dê um duplo clique na linha para ver o <strong>histórico de fluxos</strong> detalhado do material.</>
            )}
          </p>
        </div>
        <button className="btn-exportar-excel" onClick={handleExportarExcel}>
          <Download size={18} /> Exportar Excel
        </button>
      </header>

      <div className="vg-dashboard-cartao">
        <div className="vg-dash-esquerda">
          <div className="icone-cifrao">
            <DollarSign size={28} />
          </div>
          <div className="vg-dash-textos">
            <span>VALOR TOTAL DO ESTOQUE</span>
            <strong>
              {new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(kpiValorTotal)}
            </strong>
          </div>
        </div>
        
        <div className="vg-dash-direita">
          <div className="kpi-mini-card">
            <span>Volume Total (Qtd)</span>
            <strong className="kpi-black">{formatarQtd(kpiTotalItens)}</strong>
          </div>
          <div className="kpi-mini-card">
            <span>Saldo Disponível</span>
            <strong className="kpi-green">{formatarQtd(kpiDisponiveis)}</strong>
          </div>
          <div className="kpi-mini-card">
            <span>Total Reservado</span>
            <strong className="kpi-orange">{formatarQtd(kpiReservados)}</strong>
          </div>
        </div>
      </div>

      <div className="tabela-wrapper">
        <div style={{ padding: '16px 24px', borderBottom: '1px solid #f1f5f9', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
          
          <div style={{ position: 'relative', width: '100%', maxWidth: '350px' }}>
            <Search size={16} color="#94a3b8" style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)' }} />
            <input
              type="text"
              placeholder="Buscar por SAP, Fabricante, NF..."
              value={termoPesquisa}
              onChange={(e) => setTermoPesquisa(e.target.value)}
              style={{ width: '100%', padding: '10px 12px 10px 36px', borderRadius: '8px', border: '1px solid #cbd5e1', outline: 'none', backgroundColor: '#f8fafc', transition: 'all 0.2s ease' }}
              onFocus={(e) => { e.target.style.borderColor = '#93c5fd'; e.target.style.boxShadow = '0 0 0 3px rgba(59, 130, 246, 0.1)'; }}
              onBlur={(e) => { e.target.style.borderColor = '#cbd5e1'; e.target.style.boxShadow = 'none'; }}
            />
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button 
              onClick={() => setModalFiltroAberto(true)}
              style={{ 
                display: 'flex', alignItems: 'center', gap: '8px',
                padding: '8px 16px', borderRadius: '8px', border: '1px solid #cbd5e1', 
                backgroundColor: '#ffffff', color: '#334155', fontSize: '0.875rem', 
                fontWeight: '600', cursor: 'pointer', transition: 'background 0.2s' 
              }}
              onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
              onMouseOut={(e) => e.currentTarget.style.backgroundColor = '#ffffff'}
            >
              <Filter size={18} color="#475569" />
              Filtros Avançados
              {/* Mostra um pequeno ponto se algum filtro estiver ativo */}
              {Object.values(filtrosAvancados).some(v => v !== '' && v !== 'TODOS') && (
                <span style={{ width: '8px', height: '8px', backgroundColor: '#3b82f6', borderRadius: '50%', marginLeft: '4px' }}></span>
              )}
            </button>
          </div>

        </div>

        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', minWidth: '2400px' }}>
            <thead>
              <tr style={{ backgroundColor: '#f8fafc', color: '#64748b', fontSize: '0.70rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', width: '40px', textAlign: 'center' }}></th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', width: '80px' }}>ESTOQUE</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>NUM SAP | DESENHO</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>REFERÊNCIA</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', minWidth: '200px' }}>DESCRIÇÃO</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>FABRICANTE</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', textAlign: 'center' }}>QTDE ENTRADA (SALDO)</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', textAlign: 'center', minWidth: '150px' }}>HISTÓRICO DE ENTRADAS</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', textAlign: 'center' }}>UNID. MEDIDA</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>NUM DA NOTA FISCAL</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>FORNECEDOR / REGISTRO</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>CENTRO DE CUSTO - WBS</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>NOME CENTRO DE CUSTO / PROJETO</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>EMISSÃO NF</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>RECEB. NF</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>Nº PEDIDO DE COMPRA / CPV</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>VLR. UNITÁRIO NOTA FISCAL</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>FILIAL</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>DEPÓSITO</th>
                <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0' }}>ALOCAÇÃO</th>
                {podeExcluir && <th style={{ padding: '16px', borderBottom: '1px solid #e2e8f0', width: '100px', textAlign: 'center' }}>AÇÕES</th>}
              </tr>
            </thead>
            <tbody>
              {carregando ? (
                <tr><td colSpan={podeExcluir ? 21 : 20} style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}><Loader2 className="animate-spin" size={28} style={{ margin: '0 auto' }} /></td></tr>
              ) : estoqueFiltrado.length === 0 ? (
                <tr><td colSpan={podeExcluir ? 21 : 20} style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}><PackageOpen size={48} style={{ opacity: 0.3, display: 'block', margin: '0 auto 12px auto' }} /> Nenhum material encontrado com estes filtros.</td></tr>
              ) : (
                estoquePaginado.map(item => {
                  const isTransferido = item.is_transferencia || item.isTransferencia;
                  const corFundo = isTransferido ? '#fefce8' : 'transparent';
                  
                  const estiloBordaInferior = isTransferido 
                    ? '3px solid #eab308' 
                    : '1px solid #f1f5f9';

                  const reservado = Number(item.quantidade_reservada) || 0;
                  const saldoAtual = Number(item.quantidade_disponivel) || 0;
                  const saldoLivre = Math.max(0, saldoAtual - reservado);

                  return (
                    <tr
                      key={item.id}
                      onDoubleClick={() => handleDuploCliqueItem(item)}
                      style={{ 
                        backgroundColor: corFundo, 
                        borderBottom: estiloBordaInferior, 
                        transition: 'background-color 0.2s', 
                        cursor: 'default' 
                      }}
                      onMouseOver={(e) => e.currentTarget.style.backgroundColor = isTransferido ? '#fef9c3' : '#f8fafc'}
                      onMouseOut={(e) => e.currentTarget.style.backgroundColor = corFundo}
                    >
                      <td style={{ padding: '12px 16px', textAlign: 'center' }} title="Duplo clique na linha para ver demandas">
                        <History size={16} color="#94a3b8" />
                      </td>

                      <td style={{ padding: '12px 16px', fontSize: '0.75rem', fontWeight: '600', color: '#64748b' }}>
                        <span style={{ backgroundColor: '#e2e8f0', padding: '4px 8px', borderRadius: '6px', whiteSpace: 'nowrap' }}>
                          {item.filial_id || item.filial || '-'}
                        </span>
                      </td>

                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="desenho_sap" style={{ fontFamily: 'monospace', color: '#2563eb', fontWeight: '600' }} />
                        
                        {isTransferido && (
                          <div style={{ marginTop: '6px' }}>
                            <span style={{ 
                              backgroundColor: '#fef08a', color: '#ca8a04', 
                              padding: '2px 8px', borderRadius: '4px', 
                              fontSize: '0.65rem', fontWeight: 'bold', 
                              textTransform: 'uppercase', letterSpacing: '0.05em',
                              border: '1px solid #fde047'
                            }}>
                              ★ Transferência WBS
                            </span>
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="referencia" style={{ color: '#475569' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="descricao" style={{ color: '#475569' }} />
                      </td>
                      
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="fabricante" style={{ color: '#475569' }} placeholder="Nome do Fabricante..." />
                      </td>

                      <td style={{ padding: '12px 16px', textAlign: 'center', fontSize: '0.85rem' }}>
                        {podeEditar ? (
                           <CelulaEditavel item={item} field="quantidade_disponivel" type="number" style={{ color: '#10b981', fontWeight: '700' }} />
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '4px' }}>
                            <span style={{ backgroundColor: '#ecfdf5', padding: '4px 12px', borderRadius: '999px', border: '1px solid #a7f3d0', display: 'inline-block', color: '#10b981', fontWeight: '700' }}>
                              {saldoLivre} livre
                            </span>
                            {reservado > 0 && (
                              <span style={{ fontSize: '0.70rem', color: '#f59e0b', fontWeight: '600' }}>
                                ({reservado} reservado)
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td style={{ padding: '10px 12px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                        <button
                          type="button"
                          className="btn-historico-entradas-estoque"
                          onClick={(e) => {
                            e.stopPropagation();
                            abrirHistoricoEntradas(item);
                          }}
                          title="Consultar o histórico das quantidades que entraram neste item"
                        >
                          <History size={15} />
                          Ver histórico
                        </button>
                      </td>

                      <td style={{ padding: '12px 16px', fontSize: '0.80rem', textAlign: 'center' }}>
                        <CelulaEditavel item={item} field="unidade_medida" style={{ color: '#64748b' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="nf_entrada" style={{ color: '#475569', fontFamily: 'monospace' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="fornecedor" style={{ color: '#475569', textTransform: 'uppercase' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="wbs" style={{ color: '#2563eb', fontFamily: 'monospace', fontWeight: '500' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="nome_projeto" style={{ color: '#475569' }} placeholder="Nome do Projeto..." />
                      </td>

                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="emissao_nf" type="date" renderFn={formatarData} style={{ color: '#64748b' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="receb_nf" type="date" renderFn={formatarData} style={{ color: '#64748b' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="documento_compras" style={{ color: '#475569' }} />
                      </td>

                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="valor_unitario" type="text" renderFn={formatarMoedaLocal} style={{ color: '#1e293b', fontWeight: '500' }} />
                      </td>

                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <span style={{ backgroundColor: '#f1f5f9', color: '#475569', padding: '4px 8px', borderRadius: '6px', fontWeight: '600', border: '1px solid #e2e8f0', whiteSpace: 'nowrap' }}>
                          <CelulaEditavel item={item} field="filial_id" renderFn={obterNomeFilialDinamico} />
                        </span>
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.80rem' }}>
                        <CelulaEditavel item={item} field="deposito" style={{ color: '#475569' }} />
                      </td>
                      <td style={{ padding: '12px 16px', fontSize: '0.85rem' }}>
                        <CelulaEditavel item={item} field="alocacao" style={{ color: '#3b82f6', fontFamily: 'monospace', fontWeight: '600' }} />
                      </td>
                      {podeExcluir && (
                        <td style={{ padding: '10px 12px', textAlign: 'center' }}>
                          <button
                            type="button"
                            className="btn-excluir-estoque"
                            title="Inativar este item do estoque"
                            aria-label={`Inativar item ${item.part_number || item.desenho_sap || item.id}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setItemParaExcluir(item);
                            }}
                          >
                            <Trash2 size={16} />
                            <span>Excluir</span>
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {totalPaginas > 1 && (
          <div className="paginacao-container" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '16px 24px', backgroundColor: '#ffffff', borderTop: '1px solid #f1f5f9' }}>
            <div className="paginacao-info" style={{ fontSize: '0.875rem', color: '#64748b' }}>
              Página <strong>{paginaAtual}</strong> de <strong>{totalPaginas}</strong> &middot; Exibindo {estoqueFiltrado.length === 0 ? 0 : indexPrimeiroItem + 1} a <strong>{indexUltimoItem}</strong> de <strong>{estoqueFiltrado.length}</strong> itens
            </div>
            <div className="paginacao-botoes" style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <button 
                className="btn-paginacao" 
                onClick={() => setPaginaAtual((prev) => Math.max(prev - 1, 1))} 
                disabled={paginaAtual === 1 || carregando} 
                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '6px 12px', backgroundColor: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '0.875rem', fontWeight: '500', color: '#334155', cursor: (paginaAtual === 1 || carregando) ? 'not-allowed' : 'pointer', opacity: (paginaAtual === 1 || carregando) ? 0.6 : 1 }}
              >
                <ChevronLeft size={16} /> Anterior
              </button>
              
              <button 
                className="btn-paginacao" 
                onClick={() => setPaginaAtual((prev) => Math.min(prev + 1, totalPaginas))} 
                disabled={paginaAtual === totalPaginas || carregando || estoqueFiltrado.length === 0} 
                style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '6px 12px', backgroundColor: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px', fontSize: '0.875rem', fontWeight: '500', color: '#334155', cursor: (paginaAtual === totalPaginas || carregando || estoqueFiltrado.length === 0) ? 'not-allowed' : 'pointer', opacity: (paginaAtual === totalPaginas || carregando || estoqueFiltrado.length === 0) ? 0.6 : 1 }}
              >
                Próxima <ChevronRight size={16} />
              </button>
            </div>
          </div>
        )}
      </div>

      {modalHistoricoEntradasAberto && (
        <div
          className="modal-historico-entradas-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) fecharModalHistoricoEntradas();
          }}
        >
          <section className="modal-historico-entradas" role="dialog" aria-modal="true" aria-labelledby="titulo-historico-entradas">
            <header className="modal-historico-entradas-cabecalho">
              <div>
                <h3 id="titulo-historico-entradas"><History size={20} /> Histórico de entradas do material</h3>
                <p>
                  SAP: <strong>{itemHistoricoEntradas?.desenho_sap || '-'}</strong>
                  {' · '}PN: <strong>{itemHistoricoEntradas?.part_number || '-'}</strong>
                </p>
                <p className="modal-historico-entradas-descricao">{itemHistoricoEntradas?.descricao || 'Sem descrição'}</p>
              </div>
              <button type="button" onClick={fecharModalHistoricoEntradas} aria-label="Fechar histórico" disabled={carregandoHistoricoEntradas}>
                <X size={22} />
              </button>
            </header>

            <div className="modal-historico-entradas-resumo">
              <span>Quantidade total registrada como entrada</span>
              <strong>{new Intl.NumberFormat('pt-BR').format(totalHistoricoEntradas)} {itemHistoricoEntradas?.unidade_medida || 'unid.'}</strong>
              <small>Somatório dos movimentos positivos registrados para este item.</small>
            </div>

            <div className="modal-historico-entradas-conteudo">
              {carregandoHistoricoEntradas ? (
                <div className="modal-historico-entradas-vazio">
                  <Loader2 className="animate-spin" size={28} />
                  <span>Carregando histórico...</span>
                </div>
              ) : historicoEntradas.length === 0 ? (
                <div className="modal-historico-entradas-vazio">
                  <History size={28} />
                  <strong>Nenhuma entrada registrada.</strong>
                  <span>Este histórico começa a ser preenchido a partir desta atualização. As entradas anteriores não podem ser reconstruídas com precisão, pois o sistema ainda não armazenava esses movimentos separadamente.</span>
                </div>
              ) : (
                <div className="tabela-historico-entradas-wrapper">
                  <table className="tabela-historico-entradas">
                    <thead>
                      <tr>
                        <th>DATA</th>
                        <th>TIPO DE MOVIMENTO</th>
                        <th>QUANTIDADE</th>
                        <th>PS</th>
                        <th>NOTA FISCAL</th>
                        <th>PEDIDO DE COMPRA</th>
                        <th>RESPONSÁVEL / OBSERVAÇÃO</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historicoEntradas.map((registro, indice) => (
                        <tr key={`${registro.solicitacao_item_id || registro.solicitacao_id || registro.data_entrada || 'mov'}-${indice}`}>
                          <td>{formatarDataHoraHistorico(registro.data_entrada)}</td>
                          <td>{registro.tipo || 'Entrada'}</td>
                          <td className="quantidade-historico-entrada">+{new Intl.NumberFormat('pt-BR').format(Number(registro.quantidade) || 0)}</td>
                          <td>{registro.ps || '-'}</td>
                          <td>{registro.nf_entrada || '-'}</td>
                          <td>{registro.documento_compras || '-'}</td>
                          <td>{registro.usuario || registro.observacao || '-'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            <footer className="modal-historico-entradas-rodape">
              <button type="button" onClick={fecharModalHistoricoEntradas} disabled={carregandoHistoricoEntradas}>Fechar</button>
            </footer>
          </section>
        </div>
      )}

      {modalAberto && (
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(15, 23, 42, 0.6)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
          <div style={{ backgroundColor: '#fff', borderRadius: '12px', width: '95%', maxWidth: '1400px', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1)', overflow: 'hidden' }}>

            <div style={{ padding: '20px 24px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#f8fafc' }}>
              <div>
                <h3 style={{ margin: 0, color: '#1e293b', fontSize: '1.25rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <PackageOpen size={20} color="#2563eb" /> Demandas Relacionadas
                </h3>
                <p style={{ margin: '4px 0 0 0', color: '#64748b', fontSize: '0.875rem' }}>
                  Histórico de solicitações que contêm o item. (NF: <strong style={{ color: '#1e293b' }}>{itemSelecionado?.nf_entrada}</strong>)
                </p>
              </div>
              <button onClick={fecharModal} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '4px' }}>
                <X size={24} />
              </button>
            </div>

            <div style={{ padding: '24px', overflowY: 'auto', flex: 1, backgroundColor: '#f4f5f7' }}>
              {carregandoHistorico ? (
                <div style={{ textAlign: 'center', padding: '40px', color: '#64748b' }}>
                  <Loader2 className="animate-spin" size={32} style={{ margin: '0 auto 12px auto', color: '#3b82f6' }} />
                  <p>Buscando histórico na base de dados...</p>
                </div>
              ) : historicoDemandas.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '40px', color: '#94a3b8', backgroundColor: '#fff', borderRadius: '8px', border: '1px dashed #cbd5e1' }}>
                  Nenhuma demanda registada para este item específico.
                </div>
              ) : (
                <TabelaDemandas dados={historicoDemandas} />
              )}
            </div>

          </div>
        </div>
      )}

      {itemParaExcluir && (
        <div
          className="modal-exclusao-estoque-overlay"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !excluindoItem) setItemParaExcluir(null);
          }}
        >
          <section className="modal-exclusao-estoque" role="dialog" aria-modal="true" aria-labelledby="titulo-exclusao-estoque">
            <div className="modal-exclusao-estoque-cabecalho">
              <div className="modal-exclusao-estoque-icone"><Trash2 size={21} /></div>
              <div>
                <h3 id="titulo-exclusao-estoque">Confirmar exclusão do item</h3>
                <p>Esta ação ficará registrada no histórico administrativo.</p>
              </div>
              <button
                type="button"
                className="btn-fechar-exclusao-estoque"
                disabled={excluindoItem}
                onClick={() => setItemParaExcluir(null)}
                aria-label="Fechar"
              >
                <X size={21} />
              </button>
            </div>

            <div className="modal-exclusao-estoque-detalhes">
              <div><span>SAP / Desenho</span><strong>{itemParaExcluir.desenho_sap || '-'}</strong></div>
              <div><span>Part Number</span><strong>{itemParaExcluir.part_number || '-'}</strong></div>
              <div className="detalhe-largo"><span>Descrição</span><strong>{itemParaExcluir.descricao || '-'}</strong></div>
              <div><span>Nota fiscal</span><strong>{itemParaExcluir.nf_entrada || '-'}</strong></div>
              <div><span>Pedido de compra</span><strong>{itemParaExcluir.documento_compras || '-'}</strong></div>
            </div>

            <div className="aviso-exclusao-estoque">
              <strong>O registro não será apagado fisicamente.</strong>
              <span>Ele será inativado e deixará de aparecer nas operações do estoque. Se existir qualquer vínculo com uma solicitação, inclusive histórico ou Crossdocking, o servidor bloqueará a operação.</span>
            </div>

            <div className="modal-exclusao-estoque-acoes">
              <button type="button" className="btn-cancelar-exclusao-estoque" disabled={excluindoItem} onClick={() => setItemParaExcluir(null)}>
                Cancelar
              </button>
              <button type="button" className="btn-confirmar-exclusao-estoque" disabled={excluindoItem} onClick={confirmarExclusaoItem}>
                {excluindoItem ? 'Verificando e excluindo...' : 'Confirmar exclusão'}
              </button>
            </div>
          </section>
        </div>
      )}

      {/* ✨ RENDERIZAÇÃO DO NOSSO NOVO MODAL */}
      <FiltroEstoque
        estoque={estoque}
        filtros={filtrosAvancados}
        aberto={modalFiltroAberto}
        onClose={() => setModalFiltroAberto(false)}
        onFiltroChange={handleFiltroChange}
        onLimpar={handleLimparFiltros}
      />

    </div>
  );
}


