// =================================================================
// ARQUIVO: src/pages/Logistica/VisaoGeralEstoque/VisaoGeralEstoque.jsx
// =================================================================
import React, { useState, useEffect, useContext, useMemo } from 'react';
import { Search, Loader2, PackageOpen, X, History, Download, DollarSign, ChevronLeft, ChevronRight, Filter } from 'lucide-react';
import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import { apiFetch } from '../../../services/api';
import TabelaDemandas from '../../../components/TabelaDemandas/TabelaDemandas';
// ✨ IMPORTAR O NOVO MODAL
import FiltroEstoque from '../../../components/FiltroEstoque/FiltroEstoque'; 
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { io } from 'socket.io-client';
import './VisaoGeralEstoque.css';

// Função pura compartilhada pela filtragem memoizada da Visão Geral.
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

export default function VisaoGeralEstoque({ perfil }) {
  const { estoqueAtual, filiaisGlobais, usuario } = useContext(AuthContext);
  const { showAlert, showLoading, closeAlert } = useAlert();

  const [estoque, setEstoque] = useState([]);
  const [carregando, setCarregando] = useState(true);
  const [termoPesquisa, setTermoPesquisa] = useState('');
  const [termoPesquisaAplicado, setTermoPesquisaAplicado] = useState('');

  // Aguarda uma pausa curta na digitacao para evitar filtrar todos os materiais
  // repetidamente a cada tecla. O campo continua respondendo imediatamente.
  useEffect(() => {
    const timer = setTimeout(() => setTermoPesquisaAplicado(termoPesquisa), 150);
    return () => clearTimeout(timer);
  }, [termoPesquisa]);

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

  const [modalAberto, setModalAberto] = useState(false);
  const [itemSelecionado, setItemSelecionado] = useState(null);
  const [historicoDemandas, setHistoricoDemandas] = useState([]);
  const [carregandoHistorico, setCarregandoHistorico] = useState(false);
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
    let efeitoAtivo = true;
    let timerAtualizacao = null;
    let buscaEmAndamento = false;
    let atualizacaoPendente = false;

    const buscarEstoque = async (silencioso = false) => {
      // Evita que uma segunda listagem pesada comece enquanto a anterior
      // ainda esta sendo processada. Guarda apenas uma atualizacao pendente.
      if (buscaEmAndamento) {
        atualizacaoPendente = true;
        return;
      }

      buscaEmAndamento = true;
      try {
        if (!silencioso && efeitoAtivo) setCarregando(true);
        const urlEstoque = estoqueAtual === 'TODOS' ? '/estoque/listar' : `/estoque/listar?filial=${estoqueAtual}`;
        const resposta = await apiFetch(urlEstoque);
        if (efeitoAtivo && resposta?.sucesso) setEstoque(resposta.dados || []);
      } catch (error) {
        if (efeitoAtivo) showAlert("Erro", "Não foi possível carregar os dados.", "error");
      } finally {
        buscaEmAndamento = false;
        if (!silencioso && efeitoAtivo) setCarregando(false);

        if (efeitoAtivo && atualizacaoPendente) {
          atualizacaoPendente = false;
          if (!timerAtualizacao) {
            timerAtualizacao = setTimeout(() => {
              timerAtualizacao = null;
              buscarEstoque(true);
            }, 100);
          }
        }
      }
    };

    buscarEstoque();

    const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:3001';
    const SOCKET_URL = API_URL.replace(/\/api\/?$/, ''); 
    const socket = io(SOCKET_URL, { transports: ['websocket', 'polling'] });

    socket.on('estoque_atualizado', () => {
      console.log('⚡ Saldo de estoque alterado! Atualizando números...');
      // Janela fixa de 1,2 s: coalesce eventos do mesmo lote sem reiniciar
      // o timer a cada notificacao recebida.
      if (timerAtualizacao) return;
      timerAtualizacao = setTimeout(() => {
        timerAtualizacao = null;
        buscarEstoque(true);
      }, 1200);
    });

    return () => {
      efeitoAtivo = false;
      if (timerAtualizacao) clearTimeout(timerAtualizacao);
      socket.disconnect();
    };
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

  const startEditing = (id, field, value, type) => {
    if (!podeEditar) return;

    setEditCell({ id, field });
    let valFormatado = value ?? "";
    if (type === 'date' && valFormatado && String(valFormatado).includes('T')) {
      valFormatado = String(valFormatado).split('T')[0];
    }
    setEditValue(String(valFormatado));
  };

  const saveEditing = async (id, field, originalValue) => {
    if (String(editValue) !== String(originalValue ?? '')) {
      let valorFinal = editValue;

      if (field === 'quantidade_disponivel') {
        const textoQuantidade = String(editValue).trim();
        const quantidade = Number(textoQuantidade);
        if (!/^\d+$/.test(textoQuantidade) || !Number.isSafeInteger(quantidade)) {
          showAlert(
            "Quantidade inválida",
            "Informe somente números inteiros, sem letras, pontos, vírgulas ou símbolos.",
            "error"
          );
          setEditCell({ id: null, field: null });
          return;
        }
        valorFinal = quantidade;
      } else if (field === 'valor_unitario') {
        if (typeof editValue === 'string') {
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
          showAlert(
            "Erro",
            resposta.erro || "Falha ao atualizar o campo no servidor.",
            "error"
          );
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
          type={field === 'quantidade_disponivel' ? 'text' : type}
          inputMode={field === 'quantidade_disponivel' ? 'numeric' : undefined}
          pattern={field === 'quantidade_disponivel' ? '[0-9]*' : undefined}
          value={editValue}
          onFocus={(e) => {
            if (field === 'quantidade_disponivel') e.target.select();
          }}
          onChange={(e) => {
            const novoValor = e.target.value;
            if (field === 'quantidade_disponivel') {
              if (/^\d*$/.test(novoValor)) setEditValue(novoValor);
              return;
            }
            setEditValue(novoValor);
          }}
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

  // Índice de texto calculado apenas quando os dados do estoque mudam.
  // Evita executar toLowerCase em vários campos de todos os materiais a cada tecla.
  const estoqueIndexado = useMemo(() => estoque.map((item) => ({
    item,
    textoPesquisa: [
      item.desenho_sap,
      item.fabricante,
      item.fabricante_manual,
      item.descricao,
      item.wbs,
      item.fornecedor,
      item.nf_entrada,
      item.nome_projeto,
      item.referencia,
    ]
      .filter(Boolean)
      .map((valor) => String(valor).toLowerCase())
      .join('\u0000'),
  })), [estoque]);

  // Filtragem e indicadores são calculados juntos e só quando um dado relevante
  // muda. Abrir modais, editar uma célula ou mudar de página não percorre os
  // aproximadamente 22 mil registros novamente.
  const {
    estoqueFiltrado,
    kpiTotalItens,
    kpiReservados,
    kpiDisponiveis,
    kpiValorTotal,
  } = useMemo(() => {
    const filtrados = [];
    let totalItens = 0;
    let totalReservados = 0;
    let valorTotal = 0;
    const termo = termoPesquisaAplicado.toLowerCase();
    const filtros = filtrosAvancados;

    for (const registro of estoqueIndexado) {
      const item = registro.item;

      // 1. Filtro da Filial Global (Header)
      if (estoqueAtual && estoqueAtual !== 'TODOS') {
        const filialDoItem = item.filial_id || item.filial;
        if (filialDoItem !== estoqueAtual) continue;
      }

      // 2. Filtros Avançados (Modal)
      const fab = item.fabricante || item.fabricante_manual || '';
      if (!verificaFiltroAvancado(item.desenho_sap, filtros.sap)) continue;
      if (!verificaFiltroAvancado(item.wbs, filtros.wbs)) continue;
      if (!verificaFiltroAvancado(item.nf_entrada, filtros.nf)) continue;
      if (!verificaFiltroAvancado(item.documento_compras, filtros.pedido)) continue;
      if (!verificaFiltroAvancado(fab, filtros.fabricante)) continue;
      if (!verificaFiltroAvancado(item.fornecedor, filtros.fornecedor)) continue;
      if (!verificaFiltroAvancado(item.referencia, filtros.referencia)) continue;

      // Status do Saldo (Especial do Modal)
      if (filtros.status_saldo !== 'TODOS') {
        const reservado = Number(item.quantidade_reservada) || 0;
        const saldoAtual = Number(item.quantidade_disponivel) || 0;
        const saldoLivre = Math.max(0, saldoAtual - reservado);

        if (filtros.status_saldo === 'COM_SALDO' && saldoLivre <= 0) continue;
        if (filtros.status_saldo === 'ZERADOS' && saldoLivre > 0) continue;
        if (filtros.status_saldo === 'TRANSFERENCIAS' && !item.is_transferencia && !item.isTransferencia) continue;
      }

      // 3. Pesquisa Rápida por Texto
      if (termo && !registro.textoPesquisa.includes(termo)) continue;

      filtrados.push(item);
      const quantidade = Number(item.quantidade_disponivel) || 0;
      const reservado = Number(item.quantidade_reservada) || 0;
      totalItens += quantidade;
      totalReservados += reservado;
      valorTotal += quantidade * (Number(item.valor_unitario) || 0);
    }

    return {
      estoqueFiltrado: filtrados,
      kpiTotalItens: totalItens,
      kpiReservados: totalReservados,
      kpiDisponiveis: Math.max(0, totalItens - totalReservados),
      kpiValorTotal: valorTotal,
    };
  }, [estoqueIndexado, estoqueAtual, filtrosAvancados, termoPesquisaAplicado]);

  const formatarQtd = (num) => new Intl.NumberFormat('pt-BR').format(num);

  useEffect(() => {
    setPaginaAtual(1); 
  }, [termoPesquisaAplicado, estoqueAtual, filtrosAvancados]);

  const totalPaginas = Math.max(1, Math.ceil(estoqueFiltrado.length / itensPorPagina));
  const indexPrimeiroItem = (paginaAtual - 1) * itensPorPagina;
  const indexUltimoItem = Math.min(paginaAtual * itensPorPagina, estoqueFiltrado.length);
  const estoquePaginado = useMemo(
    () => estoqueFiltrado.slice(indexPrimeiroItem, paginaAtual * itensPorPagina),
    [estoqueFiltrado, indexPrimeiroItem, paginaAtual, itensPorPagina]
  );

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
              </tr>
            </thead>
            <tbody>
              {carregando ? (
                <tr><td colSpan="19" style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}><Loader2 className="animate-spin" size={28} style={{ margin: '0 auto' }} /></td></tr>
              ) : estoqueFiltrado.length === 0 ? (
                <tr><td colSpan="19" style={{ textAlign: 'center', padding: '40px', color: '#94a3b8' }}><PackageOpen size={48} style={{ opacity: 0.3, display: 'block', margin: '0 auto 12px auto' }} /> Nenhum material encontrado com estes filtros.</td></tr>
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
