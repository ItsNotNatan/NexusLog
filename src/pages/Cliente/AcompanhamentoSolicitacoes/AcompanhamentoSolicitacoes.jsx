// =================================================================
// ARQUIVO: src/pages/Cliente/AcompanhamentoSolicitacoes/AcompanhamentoSolicitacoes.jsx
// DESCRIÇÃO: Tabela principal com Data de Necessidade apenas para o tipo "Material"
// =================================================================
import React, { useState, useEffect, useContext, useMemo, useRef, useCallback } from "react";
import { useNavigate } from "react-router-dom";
import "./AcompanhamentoSolicitacoes.css";
import {
  Search, ChevronRight, GitBranch, FileText,
  RefreshCw, CheckCircle2, XCircle, Zap, Upload, AlertCircle, MapPin, 
  Filter, Check, X, ChevronUp, ChevronDown, MessageSquare
} from "lucide-react";

import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import DetalhesSolicitacao from "./Detalhes/DetalhesSolicitacao";
import GerenciadorAnexos from "../../../components/GerenciadorAnexos/GerenciadorAnexos";
import BotaoGerarPDF from "../../../components/BotaoGerarPDF/BotaoGerarPDF";
import ScrollDuplo from "../../../components/ScrollDuplo/ScrollDuplo";
import PaginacaoTabela from "../../../components/PaginacaoTabela/PaginacaoTabela";
import { apiFetch, urlDoServidor, enviarArquivos } from '../../../services/api';
import { io } from 'socket.io-client';

import FiltroSolicitacoesModal from "../../../components/FiltroSolicitacoesModal/FiltroSolicitacoesModal";

const renderBadgeStatus = (status) => {
  switch (status) {
    case "Pendente":
    case "Em Separação":
    case "Em Andamento":
      return <span className="badge-status status-separacao"><RefreshCw size={14} className="animate-spin" /> {status}</span>;
    case "Concluído":
    case "Reintegrado":
      return <span className="badge-status status-concluido"><CheckCircle2 size={14} /> {status}</span>;
    case "Cancelado":
    case "Recusado":
      return <span className="badge-status status-cancelado"><XCircle size={14} /> {status}</span>;
    default:
      return <span className="badge-status">{status}</span>;
  }
};

const obterClasseBadgeTipo = (tipo) => {
  switch (tipo) {
    case "Transfer. WBS":
    case "Transferencia WBS":
    case "General Stock": return "badge-tipo-amarelo";
    case "Nota Fiscal":
    case "Robótica": return "badge-tipo-roxo";
    case "Entrada": return "badge-tipo-verde";
    case "Crossdocking": return "badge-tipo-ciano";
    case "Reintegração":
    case "Reintegracao": return "badge-tipo-laranja";
    case "Cancelado": return "badge-tipo-vermelho";
    case "Material":
    default: return "badge-tipo-azul";
  }
};

const converterParaInputDateTime = (dataString) => {
  if (!dataString || dataString === '-' || dataString === '—' || dataString === 'Disponível') return '';
  
  const partes = dataString.split(' ');
  if (partes[0].includes('/')) {
    const [dia, mes, ano] = partes[0].split('/');
    let hora = '00:00';
    
    if (partes.length >= 3 && partes[2].includes(':')) {
       hora = partes[2]; 
    } else if (partes.length === 2 && partes[1].includes(':')) {
       hora = partes[1]; 
    }
    
    return `${ano}-${mes}-${dia}T${hora}`;
  }
  return '';
};

const formatarDataSimples = (dataIso) => {
  if (!dataIso || dataIso === '-' || dataIso === '—' || dataIso === 'null') return "—";
  
  try {
    if (dataIso.includes('/')) return dataIso;
    const data = new Date(dataIso);
    if (isNaN(data.getTime())) return "—";
    
    return data.toLocaleDateString('pt-BR', { timeZone: 'UTC' });
  } catch (error) {
    return "—";
  }
};

// -----------------------------------------------------------------
// MODELO DE RISCO DE PRAZO (CÁLCULO DIFERENCIAL)
// Usa a janela real entre aprovação e prazo final registrada pelo servidor.
// U(t) = 100 * (t / L)^2; U'(t) = 200 * t / L².
// t e L são medidos em dias; a derivada fica em pontos de urgência por dia.
// -----------------------------------------------------------------
const MILISSEGUNDOS_POR_DIA = 24 * 60 * 60 * 1000;
const NIVEL_URGENCIA_CRITICA = 80;

const obterTimestampValido = (valor) => {
  if (!valor) return null;
  const timestamp = valor instanceof Date ? valor.getTime() : new Date(valor).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};

const formatarTempoCurto = (horas) => {
  if (!Number.isFinite(horas) || horas < 0) return null;
  const minutosTotais = Math.max(1, Math.round(horas * 60));
  if (minutosTotais < 60) return `${minutosTotais} min`;

  const dias = Math.floor(minutosTotais / 1440);
  const horasRestantes = Math.floor((minutosTotais % 1440) / 60);
  const minutosRestantes = minutosTotais % 60;

  if (dias > 0) {
    return minutosRestantes > 0
      ? `${dias}d ${horasRestantes}h ${minutosRestantes}min`
      : `${dias}d ${horasRestantes}h`;
  }

  return minutosRestantes > 0 ? `${horasRestantes}h ${minutosRestantes}min` : `${horasRestantes}h`;
};

const calcularRiscoPrazo = (solicitacao, agora = Date.now()) => {
  const status = String(solicitacao?.status || '').trim();
  if (status !== 'Em Separação' && status !== 'Em Andamento') return null;

  // O servidor informa explicitamente se a data veio de updated_at (estimativa).
  // Sem confirmação de uma data real, não exibimos um risco potencialmente enganoso.
  if (solicitacao.dataAprovacaoInferida !== false) return null;

  // Estes dois campos são gerados no servidor ao aprovar a solicitação.
  // Sem ambos, não há base temporal suficiente para calcular o risco.
  const inicio = obterTimestampValido(
    solicitacao.dataAprovacaoPL || solicitacao.data_aprovacao_pl
  );
  const prazo = obterTimestampValido(
    solicitacao.prazoFinalizacao || solicitacao.prazo_finalizacao_pl
  );

  if (inicio === null || prazo === null || prazo <= inicio) return null;

  const duracaoDias = (prazo - inicio) / MILISSEGUNDOS_POR_DIA;
  const tempoDecorridoDias = Math.max(0, (agora - inicio) / MILISSEGUNDOS_POR_DIA);
  const prazoVencido = agora >= prazo;

  const urgenciaBruta = 100 * Math.pow(tempoDecorridoDias / duracaoDias, 2);
  const urgencia = Math.max(0, Math.min(100, urgenciaBruta));

  // Derivada da função de urgência. Depois do prazo, a urgência fica saturada em 100.
  const taxaCrescimento = prazoVencido
    ? 0
    : (200 * tempoDecorridoDias) / Math.pow(duracaoDias, 2);

  let nivel;
  let classe;
  if (prazoVencido) {
    nivel = 'Prazo vencido';
    classe = 'atrasado';
  } else if (urgencia >= NIVEL_URGENCIA_CRITICA) {
    nivel = 'Crítico';
    classe = 'critico';
  } else if (urgencia >= 60) {
    nivel = 'Alto';
    classe = 'alto';
  } else if (urgencia >= 40) {
    nivel = 'Atenção';
    classe = 'atencao';
  } else {
    nivel = 'Normal';
    classe = 'normal';
  }

  // Aproximação linear local: Δt ≈ (80 - U) / U'(t).
  // Só exibimos a previsão quando o risco já está alto, reduzindo extrapolações longas.
  const horasAteCritico = !prazoVencido && urgencia >= 60 && urgencia < NIVEL_URGENCIA_CRITICA && taxaCrescimento > 0
    ? ((NIVEL_URGENCIA_CRITICA - urgencia) / taxaCrescimento) * 24
    : null;

  return {
    urgencia: Math.round(urgencia),
    taxaCrescimento,
    nivel,
    classe,
    prazoVencido,
    horasAteCritico,
    inicio,
    prazo,
  };
};

const renderIndicadorRisco = (risco) => {
  if (!risco) return null;

  const taxaFormatada = risco.taxaCrescimento.toLocaleString('pt-BR', {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  });
  const previsaoFormatada = risco.horasAteCritico !== null
    ? formatarTempoCurto(risco.horasAteCritico)
    : null;
  const prazoFormatado = new Date(risco.prazo).toLocaleString('pt-BR');
  const titulo = [
    `Urgência estimada: ${risco.urgencia}/100`,
    `Crescimento instantâneo: +${taxaFormatada} pontos/dia (derivada)`,
    `Prazo final registrado: ${prazoFormatado}`,
    previsaoFormatada ? `Estimativa local para nível crítico: aproximadamente ${previsaoFormatada}` : null,
    'A estimativa é baseada no prazo cadastrado e na taxa instantânea de crescimento.',
  ].filter(Boolean).join('\n');

  return (
    <span
      className={`indicador-risco-prazo risco-prazo-${risco.classe}`}
      title={titulo}
      aria-label={`${risco.nivel}, urgência ${risco.urgencia} de 100`}
    >
      <AlertCircle size={12} />
      <span>{risco.nivel} · {risco.urgencia}/100</span>
      {previsaoFormatada && <small>Crítico em ~{previsaoFormatada}</small>}
    </span>
  );
};

const obterDataNecessidade = (item) => {
  if (item.data_necessidade) return item.data_necessidade;
  if (item.dataNecessidade) return item.dataNecessidade;
  
  if (item.itens && item.itens.length > 0) {
    const primeiroItem = item.itens[0];
    if (primeiroItem.data_necessidade) return primeiroItem.data_necessidade;
    if (primeiroItem.dataNecessidade) return primeiroItem.dataNecessidade;
  }
  
  return null;
};

const obterValorSeguroNumero = (valItem, valEstoque) => {
  const processarNumero = (valor) => {
    if (valor === undefined || valor === null || valor === '-' || valor === '') return 0;
    
    let limpo = String(valor).replace(/[^\d.,-]/g, '');
    if (limpo.includes('.') && limpo.includes(',')) limpo = limpo.replace(/\./g, '').replace(',', '.');
    else if (limpo.includes(',')) limpo = limpo.replace(',', '.');
    
    const numeroFinal = parseFloat(limpo);
    return isNaN(numeroFinal) ? 0 : numeroFinal;
  };

  const num1 = processarNumero(valItem);
  if (num1 > 0) return num1;
  
  const num2 = processarNumero(valEstoque);
  if (num2 > 0) return num2;

  return 0;
};

const obterValorSeguroTexto = (valItem, valEstoque) => {
  const validar = (v) => v !== undefined && v !== null && String(v).trim() !== '' && String(v).trim() !== '-' && String(v).trim() !== 'null';
  if (validar(valItem)) return valItem;
  if (validar(valEstoque)) return valEstoque;
  return '-';
};

export default function AcompanhamentoSolicitacoes({ perfil = "cliente" }) {
  const { estoqueAtual, carregandoInicial, filiaisGlobais } = useContext(AuthContext);
  const { showAlert, showConfirm, showLoading, closeAlert } = useAlert();
  const navigate = useNavigate();
  const [agoraRisco, setAgoraRisco] = useState(() => Date.now());

  // Atualiza somente o relógio local a cada minuto; não faz chamadas à API.
  useEffect(() => {
    const intervalo = setInterval(() => setAgoraRisco(Date.now()), 60_000);
    return () => clearInterval(intervalo);
  }, []);

  const obterNomeFilialDinamico = (codigo) => {
    if (!codigo) return 'N/D';
    if (codigo === 'TODOS') return 'Todas as Filiais';
    const filial = filiaisGlobais.find(f => f.id === codigo);
    return filial ? filial.nome : codigo;
  };

  useEffect(() => {
    if (!carregandoInicial) {
      if (perfil === 'cliente' && estoqueAtual === 'TODOS') {
        showAlert("Ação Restrita", "Para visualizar o acompanhamento, selecione uma filial específica no topo da página.", "warning");
        navigate('/cliente/consulta-estoque');
      }
    }
  }, [estoqueAtual, perfil, navigate, showAlert, carregandoInicial]);

  const [dadosTabela, setDadosTabela] = useState([]);
  const dadosTabelaRef = useRef([]);
  useEffect(() => { dadosTabelaRef.current = dadosTabela; }, [dadosTabela]);
  const [estoque, setEstoque] = useState([]);
  // Total real informado pelo backend (sem depender do limite de registros carregados).
  const [totalSolicitacoesBackend, setTotalSolicitacoesBackend] = useState(0);
  const [filtroAtivo, setFiltroAtivo] = useState("Todos");
  const [carregando, setCarregando] = useState(true);
  const [carregandoDetalhes, setCarregandoDetalhes] = useState(null); 
  const [filtroStatus, setFiltroStatus] = useState("Todos");
  const [somentePrecisamAprovar, setSomentePrecisamAprovar] = useState(false);
  const [linhaExpandida, setLinhaExpandida] = useState(null);
  const [anexosNovos, setAnexosNovos] = useState([]);
  
  const [observacaoTemp, setObservacaoTemp] = useState('');

  const [ordenacao, setOrdenacao] = useState({ coluna: 'dataCriacaoISO', direcao: 'desc' });
  const [paginaAtual, setPaginaAtual] = useState(1);
  // O Cliente inicia com 2.000; a Logística mantém 10 como padrão, mas ambos podem selecionar até 2.000.
  const [itensPorPagina, setItensPorPagina] = useState(perfil === 'cliente' ? 2000 : 10);

  const [termoPesquisaInput, setTermoPesquisaInput] = useState("");
  const [termoPesquisaFiltro, setTermoPesquisaFiltro] = useState("");

  useEffect(() => {
    const atraso = setTimeout(() => {
      setTermoPesquisaFiltro(termoPesquisaInput);
    }, 350);
    return () => clearTimeout(atraso);
  }, [termoPesquisaInput]);

  const [modalFiltroAberto, setModalFiltroAberto] = useState(false);
  const [filtrosAvancados, setFiltrosAvancados] = useState({
    tipo: '', id: '', solicitante: '', wbs: '', sap: '', nf: '', pl: '', filial: '', destino: '', statusExibicao: ''
  });

  // Limpa somente os filtros avançados do modal, preservando a busca,
  // a aba de operação e os filtros de status que ficam fora do modal.
  const handleLimparFiltros = () => {
    setFiltrosAvancados({
      tipo: '',
      id: '',
      solicitante: '',
      wbs: '',
      sap: '',
      nf: '',
      pl: '',
      filial: '',
      destino: '',
      statusExibicao: '',
    });
    setPaginaAtual(1);
  };

  const [editandoDataId, setEditandoDataId] = useState(null);
  const [dataTemporaria, setDataTemporaria] = useState("");

  let usuarioLogado = {};
  try {
    const dadosUsuario = localStorage.getItem('@NexusLog:usuario');
    if (dadosUsuario && dadosUsuario !== 'undefined') {
      usuarioLogado = JSON.parse(dadosUsuario);
    }
  } catch (erro) { }

  const isOperador = String(usuarioLogado.cargo || '').toLowerCase().trim().includes('operador');
  const listaFiltros = ["Todos", "Material", "Transfer. WBS", "Nota Fiscal", "Entrada", "Crossdocking", "Reintegração", "Robótica", "General Stock"];

  const mapEstoque = useMemo(() => {
    const map = {};
    estoque.forEach(e => { map[e.id] = e; });
    return map;
  }, [estoque]);

  // Índice das NFs recebidas: evita percorrer todo o estoque para cada Crossdocking.
  const notasFiscaisNoEstoque = useMemo(() => {
    const notas = new Set();
    estoque.forEach((itemEstoque) => {
      const nf = String(itemEstoque.nf_entrada || '').trim();
      if (nf) notas.add(nf);
    });
    return notas;
  }, [estoque]);

  useEffect(() => {
    if (perfil === 'cliente' && estoqueAtual === 'TODOS') return;

    const processarESetarSolicitacoes = (novasSolicitacoes, opcoes = {}) => {
      const mesclar = opcoes.mesclar === true;
      const detalhesCompletosNovos = opcoes.detalhesCompletos === true;
      const idsCanceladosSet = new Set();
      novasSolicitacoes.forEach(sol => {
        if (sol.tipo === 'Cancelado' && sol.status !== 'Recusado' && sol.observacoes) {
          const matches = sol.observacoes.match(/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/);
          if (matches) idsCanceladosSet.add(matches[0]);
        }
      });

      const dadosFormatados = novasSolicitacoes.map((item) => {
        let acaoTipo = "select";
        let acaoValor = item.status;
        let statusDestinoAprovacao = item.tipo === "Entrada" ? "Concluído" : "Em Separação";

        if (item.status === "Pendente") {
          acaoTipo = "botao";
          acaoValor = "Aprovar";
        } else if (item.status === "Em Separação" || item.status === "Em Andamento") {
          acaoValor = "Em Separação";
        }

        let numeroPL = "-";
        if (item.status !== "Pendente" && item.status !== "Cancelado" && item.status !== "Recusado") {
          numeroPL = item.pl || item.bs || "-";
        }

        let statusFinalVisual = item.status;
        if (item.tipo !== 'Cancelado' && idsCanceladosSet.has(item.id)) {
          statusFinalVisual = 'Cancelado';
        }

        const wbsProcura = item.wbs || '—';
        const destinoProcura = item.destino || 'Não informado';
        const idProcura = item.ps || item.id;
        const solicitanteProcura = item.solicitante || '';
        const textoBuscavel = `${idProcura} ${solicitanteProcura} ${wbsProcura} ${destinoProcura} ${numeroPL}`.toLowerCase();

        const necessidadeCrua = obterDataNecessidade(item);

        // ✨ INTEGRAÇÃO DAS "LINHAS" PARA ROBÓTICA E GENERAL STOCK
        const isRoboticaOuGeneral = item.tipo === 'Robótica' || item.tipo === 'General Stock';
        let detalhesQuantidade = item.itens?.length || 0;
        
        if (isRoboticaOuGeneral && item.observacoes && item.observacoes !== 'null') {
          const obsLimpa = String(item.observacoes).split('[RECUSADO]:')[0].trim();
          if (!isNaN(Number(obsLimpa))) {
            detalhesQuantidade = Number(obsLimpa);
          }
        }

        return {
          ...item,
          idOriginal: item.idOriginal || item.id,
          id: idProcura,
          statusExibicao: statusFinalVisual,
          statusDestinoAprovacao: statusDestinoAprovacao,
          acaoTipo: acaoTipo,
          acaoValor: acaoValor,
          dataSolicitacao: item.dataSolicitacao || "-",
          dataCriacaoISO: item.created_at || item.dataCriacaoISO || item.dataSolicitacao,
          dataEntrega: item.dataEntrega || "-",
          dataAprovacaoPL: item.dataAprovacaoPL || item.data_aprovacao_pl || null,
          dataAprovacaoInferida: item.dataAprovacaoInferida === true ? true : item.dataAprovacaoInferida === false ? false : null,
          prazoFinalizacao: item.prazoFinalizacao || item.prazo_finalizacao_pl || null,
          
          dataNecessidadeOriginal: necessidadeCrua,
          dataNecessidadeFormatada: formatarDataSimples(necessidadeCrua),

          pl: numeroPL,
          wbs: wbsProcura, 
          destino: destinoProcura,
          filial: item.filial_origem_id || item.filial || '-',
          observacoes_logistica: item.observacoes_logistica || '',
          textoBuscavel: textoBuscavel,
          itensRaw: item.itens || [],
          anexos: item.anexos || [],
          detalhesCompletos: detalhesCompletosNovos,
          
          // ✨ EXPORTANDO O VALOR DE LINHAS PARA A TABELA VISUAL
          qtdMovimentada: detalhesQuantidade,
          unidadeMedida: isRoboticaOuGeneral ? 'linhas' : 'itens'
        };
      });

      setDadosTabela(prevTabela => {
        const tabelaMapa = new Map(prevTabela.map(t => [t.idOriginal, t]));
        const dadosComPreservacao = dadosFormatados.map(novo => {
          const antigo = tabelaMapa.get(novo.idOriginal);
          // Uma atualização resumida não deve apagar detalhes que o usuário
          // já abriu. Quando a atualização vem do endpoint de detalhes, porém,
          // os dados novos substituem os detalhes antigos.
          if (antigo && antigo.detalhesCompletos && !detalhesCompletosNovos) {
            return {
              ...novo,
              itensRaw: antigo.itensRaw,
              anexos: antigo.anexos,
              observacoes_logistica: antigo.observacoes_logistica,
              detalhesCompletos: true
            };
          }
          return novo;
        });

        if (mesclar) {
          dadosComPreservacao.forEach(novo => tabelaMapa.set(novo.idOriginal, novo));
          const resultadoMesclado = Array.from(tabelaMapa.values());
          dadosTabelaRef.current = resultadoMesclado;
          return resultadoMesclado;
        }

        dadosTabelaRef.current = dadosComPreservacao;
        return dadosComPreservacao;
      });
    };

    // Cada consulta busca 500 registros para respeitar o limite do PocketBase.
    // Nesta tela, tanto Cliente quanto Logística podem carregar até 2.000
    // solicitações, permitindo selecionar esse valor em "Itens por página".
    const buscarSolicitacoesAcompanhamento = async () => {
      const limitePorConsulta = 500;
      const limiteTotal = 2000;
      const urlBase = `/solicitacoes/listar?limit=${limitePorConsulta}&filial=${encodeURIComponent(estoqueAtual)}&resumido=true`;

      const primeiraResposta = await apiFetch(`${urlBase}&page=1`);
      if (!primeiraResposta?.sucesso) return primeiraResposta;

      const primeiraPagina = Array.isArray(primeiraResposta.dados) ? primeiraResposta.dados : [];
      const totalDisponivel = Number(primeiraResposta.total) || primeiraPagina.length;
      const paginasNecessarias = Math.min(
        limiteTotal / limitePorConsulta,
        Math.ceil(totalDisponivel / limitePorConsulta)
      );

      if (paginasNecessarias <= 1) {
        return { ...primeiraResposta, dados: primeiraPagina };
      }

      const respostasRestantes = await Promise.all(
        Array.from({ length: paginasNecessarias - 1 }, (_, indice) =>
          apiFetch(`${urlBase}&page=${indice + 2}`)
        )
      );

      const respostaComFalha = respostasRestantes.find((resposta) => !resposta?.sucesso);
      if (respostaComFalha) return respostaComFalha;

      const dadosCombinados = [
        ...primeiraPagina,
        ...respostasRestantes.flatMap((resposta) =>
          Array.isArray(resposta.dados) ? resposta.dados : []
        ),
      ].slice(0, limiteTotal);

      return { ...primeiraResposta, dados: dadosCombinados };
    };

    // Serializa as consultas e junta eventos próximos do Socket.IO em uma única atualização.
    let efeitoAtivo = true;
    let timerAtualizacaoSolicitacoes = null;
    let buscaSolicitacoesEmAndamento = false;
    let atualizacaoSolicitacoesPendente = false;

    const aplicarResultadoSolicitacoes = (resultadoSol) => {
      if (!efeitoAtivo || !resultadoSol?.sucesso) return;

      // No Painel da Logística, usa a contagem completa retornada pelo backend.
      // O total retornado pelo backend não é limitado ao número de linhas carregadas nesta tela.
      if (perfil === 'logistica' && resultadoSol.total !== undefined && resultadoSol.total !== null) {
        const totalRecebido = Number(resultadoSol.total);
        if (Number.isFinite(totalRecebido)) {
          setTotalSolicitacoesBackend(totalRecebido);
        }
      }

      processarESetarSolicitacoes(resultadoSol.dados);
    };

    const atualizarSolicitacoes = async () => {
      if (!efeitoAtivo) return null;

      // Se uma consulta já estiver em andamento, marca apenas uma nova passada.
      if (buscaSolicitacoesEmAndamento) {
        atualizacaoSolicitacoesPendente = true;
        return null;
      }

      buscaSolicitacoesEmAndamento = true;
      let resultadoFinal = null;
      try {
        do {
          atualizacaoSolicitacoesPendente = false;
          try {
            resultadoFinal = await buscarSolicitacoesAcompanhamento();
          } catch (error) {
            // Se chegou uma nova atualização durante a falha, tenta novamente uma vez.
            if (efeitoAtivo && atualizacaoSolicitacoesPendente) continue;
            throw error;
          }

          if (!efeitoAtivo) break;
          aplicarResultadoSolicitacoes(resultadoFinal);
        } while (atualizacaoSolicitacoesPendente && efeitoAtivo);

        return resultadoFinal;
      } finally {
        buscaSolicitacoesEmAndamento = false;
      }
    };

    // Quando o Socket.IO informa um único ID que já está na tabela,
    // atualiza somente essa solicitação. Se o ID não estiver carregado
    // (ou for de um anexo/item), a tela usa a atualização completa como fallback.
    const atualizarSolicitacaoPontual = async (id) => {
      const idNormalizado = String(id || '').trim();
      if (!idNormalizado) return false;

      const linhaExistente = dadosTabelaRef.current.find(
        linha => String(linha.idOriginal) === idNormalizado
      );
      if (!linhaExistente) return false;

      try {
        const resposta = await apiFetch(`/solicitacoes/${encodeURIComponent(idNormalizado)}/detalhes`);
        if (!efeitoAtivo || !resposta?.sucesso || !resposta.dados) return false;

        // Cancelamentos possuem vínculo visual com outra solicitação; nesse
        // caso, a listagem completa preserva a lógica de associação entre elas.
        if (resposta.dados.tipo === 'Cancelado' || resposta.dados.status === 'Cancelado') {
          return false;
        }

        processarESetarSolicitacoes([resposta.dados], {
          mesclar: true,
          detalhesCompletos: true,
        });
        return true;
      } catch (error) {
        if (efeitoAtivo) console.warn('Falha ao atualizar solicitação pontual; será feita atualização completa.', error);
        return false;
      }
    };

    const buscarDadosIniciais = async () => {
      try {
        setCarregando(true);

        const [resultadoSol, resultadoEst] = await Promise.all([
          atualizarSolicitacoes(),
          apiFetch(`/estoque/listar?filial=${estoqueAtual}`)
        ]);

        if (!efeitoAtivo) return;

        if (resultadoEst?.sucesso) {
          setEstoque(Array.isArray(resultadoEst.dados) ? resultadoEst.dados : []);
        }

        if (!resultadoSol?.sucesso) {
          showAlert("Erro Operacional", resultadoSol?.erro || 'Falha ao buscar dados.', "error");
        }
      } catch (error) {
        if (efeitoAtivo) {
          showAlert("Falha de Conexão", `Verifique se o servidor está ativo. Erro: ${error.message}`, "error");
        }
      } finally {
        if (efeitoAtivo) setCarregando(false);
      }
    };

    buscarDadosIniciais();

    const SOCKET_URL = urlDoServidor();
    const socket = io(SOCKET_URL, { transports: ['websocket', 'polling'] });

    let payloadAtualizacaoPendente = null;

    const combinarPayloadAtualizacao = (anterior, atual) => {
      if (!anterior) return atual || null;
      if (!atual) return { ...anterior, id: null, filialOrigem: null };

      const idAnterior = anterior.id ? String(anterior.id) : null;
      const idAtual = atual.id ? String(atual.id) : null;
      const filialAnterior = anterior.filialOrigem ? String(anterior.filialOrigem) : null;
      const filialAtual = atual.filialOrigem ? String(atual.filialOrigem) : null;

      return {
        id: idAnterior && idAtual && idAnterior === idAtual ? idAnterior : null,
        filialOrigem: filialAnterior && filialAtual && filialAnterior === filialAtual
          ? filialAnterior
          : null,
      };
    };

    socket.on('solicitacoes_atualizadas', (payload) => {
      if (payload && payload.filialOrigem && payload.filialOrigem !== estoqueAtual && estoqueAtual !== 'TODOS') return;

      // Mantém a identificação do registro quando todos os eventos da janela
      // apontam para o mesmo ID. IDs diferentes exigem atualização completa.
      payloadAtualizacaoPendente = combinarPayloadAtualizacao(payloadAtualizacaoPendente, payload);
      if (timerAtualizacaoSolicitacoes) return;

      timerAtualizacaoSolicitacoes = setTimeout(async () => {
        timerAtualizacaoSolicitacoes = null;
        const payloadProcessado = payloadAtualizacaoPendente;
        payloadAtualizacaoPendente = null;

        try {
          const atualizouPontualmente = payloadProcessado?.id
            ? await atualizarSolicitacaoPontual(payloadProcessado.id)
            : false;

          if (!atualizouPontualmente && efeitoAtivo) {
            await atualizarSolicitacoes();
          }
        } catch (error) {
          if (efeitoAtivo) console.warn("Falha na atualização silenciosa via socket.", error);
        }
      }, 1200);
    });

    return () => {
      efeitoAtivo = false;
      if (timerAtualizacaoSolicitacoes) clearTimeout(timerAtualizacaoSolicitacoes);
      socket.disconnect();
    };
  }, [estoqueAtual, perfil, showAlert]);

  useEffect(() => { setPaginaAtual(1); }, [filtroAtivo, filtroStatus, somentePrecisamAprovar, termoPesquisaFiltro, filtrosAvancados, ordenacao]);

  const getItensEnriquecidos = (linha) => {
    if (!linha.itensRaw) return [];
    return linha.itensRaw.map(it => {
      const itemFisico = it.estoque_id ? mapEstoque[it.estoque_id] : null;
      return {
        ...it,
        desenho_sap_manual: obterValorSeguroTexto(it.desenho_sap_manual || it.desenho_sap, itemFisico?.desenho_sap),
        part_number_manual: obterValorSeguroTexto(it.part_number_manual || it.part_number, itemFisico?.part_number),
        descricao_manual: obterValorSeguroTexto(it.descricao_manual || it.descricao, itemFisico?.descricao),
        fabricante_enriquecido: obterValorSeguroTexto(it.fabricante || it.fabricante_manual, itemFisico?.fabricante),
        valor_unitario_enriquecido: obterValorSeguroNumero(it.valor_unitario_manual || it.valor_unitario || it.poNetPrice, itemFisico?.valor_unitario),
        referencia: obterValorSeguroTexto(it.referencia, itemFisico?.referencia),
        fornecedor: obterValorSeguroTexto(it.fornecedor, itemFisico?.fornecedor),
        nf_entrada: obterValorSeguroTexto(it.nf_entrada, itemFisico?.nf_entrada),
        wbs_element: obterValorSeguroTexto(it.wbs_element || it.wbs, itemFisico?.wbs),
        nome_projeto: obterValorSeguroTexto(it.nome_projeto, itemFisico?.nome_projeto),
        emissao_nf: obterValorSeguroTexto(it.emissao_nf, itemFisico?.emissao_nf),
        receb_nf: obterValorSeguroTexto(it.receb_nf, itemFisico?.receb_nf),
        documento_compras: obterValorSeguroTexto(it.documento_compras, itemFisico?.documento_compras),
        centro: obterValorSeguroTexto(it.centro, itemFisico?.centro),
        deposito: obterValorSeguroTexto(it.deposito, itemFisico?.deposito),
        alocacao: obterValorSeguroTexto(it.alocacao, itemFisico?.alocacao),
        unidade_medida_manual: obterValorSeguroTexto(it.unidade_medida_manual, itemFisico?.unidade_medida)
      };
    });
  };

  // O filtro e a ordenação podem exigir várias passagens pelos registros e materiais.
  // Essa parte é executada em um Web Worker para não bloquear a thread da interface.
  const registrosParaWorker = useMemo(() => dadosTabela.map((item, indice) => ({
    indice,
    filial: item.filial,
    status: item.status,
    statusExibicao: item.statusExibicao,
    tipo: item.tipo,
    id: item.id,
    solicitante: item.solicitante,
    pl: item.pl,
    destino: item.destino,
    textoBuscavel: item.textoBuscavel,
    wbs: item.wbs,
    nfCrossdocking: item.nfCrossdocking,
    dataCriacaoISO: item.dataCriacaoISO,
    dataEntrega: item.dataEntrega,
    dataNecessidadeOriginal: item.dataNecessidadeOriginal,
    itensRaw: (item.itensRaw || []).map((material) => ({
      wbs: material.wbs_element || material.wbs,
      sap: material.desenho_sap_manual || material.desenho_sap,
      nf: material.nf_entrada || material.nfEntrada || material.nf,
    })),
  })), [dadosTabela]);

  const filtrosWorker = useMemo(() => ({
    filial: estoqueAtual && estoqueAtual !== 'TODOS' ? String(estoqueAtual) : '',
    somentePrecisamAprovar,
    filtroStatus,
    filtroAtivo,
    filtrosAvancados: {
      tipo: filtrosAvancados.tipo,
      id: filtrosAvancados.id,
      solicitante: filtrosAvancados.solicitante,
      wbs: filtrosAvancados.wbs,
      sap: filtrosAvancados.sap,
      nf: filtrosAvancados.nf,
      pl: filtrosAvancados.pl,
      filial: filtrosAvancados.filial,
      destino: filtrosAvancados.destino,
      statusExibicao: filtrosAvancados.statusExibicao,
    },
    termoPesquisa: termoPesquisaFiltro,
  }), [
    estoqueAtual,
    somentePrecisamAprovar,
    filtroStatus,
    filtroAtivo,
    filtrosAvancados,
    termoPesquisaFiltro,
  ]);

  const workerRef = useRef(null);
  const workerProntoRef = useRef(false);
  const versaoDadosWorkerRef = useRef(0);
  const contadorRequisicaoWorkerRef = useRef(0);
  const requisicaoAtualWorkerRef = useRef(0);
  const configuracaoWorkerAtualRef = useRef({ filtros: filtrosWorker, ordenacao });
  const [workerInicializado, setWorkerInicializado] = useState(false);
  const [processandoWorker, setProcessandoWorker] = useState(false);
  const [resultadoWorker, setResultadoWorker] = useState(null);
  const [quantidadePrecisamAprovar, setQuantidadePrecisamAprovar] = useState(0);

  // Atualiza a configuração pendente mesmo durante uma atualização do conjunto de dados.
  configuracaoWorkerAtualRef.current = { filtros: filtrosWorker, ordenacao };

  const solicitarProcessamentoWorker = useCallback((filtros, criterioOrdenacao) => {
    configuracaoWorkerAtualRef.current = { filtros, ordenacao: criterioOrdenacao };

    const worker = workerRef.current;
    if (!worker || !workerProntoRef.current) return;

    const requestId = ++contadorRequisicaoWorkerRef.current;
    requisicaoAtualWorkerRef.current = requestId;
    setProcessandoWorker(true);
    worker.postMessage({
      type: 'filter',
      version: versaoDadosWorkerRef.current,
      requestId,
      filtros,
      ordenacao: criterioOrdenacao,
    });
  }, []);

  useEffect(() => {
    let worker;

    try {
      worker = new Worker(
        new URL('./AcompanhamentoSolicitacoes.worker.js', import.meta.url),
        { type: 'module' }
      );
    } catch (erro) {
      console.error('Não foi possível inicializar o Web Worker do Acompanhamento.', erro);
      return undefined;
    }

    workerRef.current = worker;
    setWorkerInicializado(true);

    worker.onmessage = (evento) => {
      const resposta = evento.data || {};

      if (resposta.type === 'ready') {
        if (resposta.version !== versaoDadosWorkerRef.current) return;

        workerProntoRef.current = true;
        setQuantidadePrecisamAprovar(Number(resposta.approvalCount) || 0);

        const configuracaoAtual = configuracaoWorkerAtualRef.current;
        solicitarProcessamentoWorker(configuracaoAtual.filtros, configuracaoAtual.ordenacao);
        return;
      }

      if (resposta.type === 'result') {
        if (resposta.version !== versaoDadosWorkerRef.current) return;
        if (resposta.requestId !== requisicaoAtualWorkerRef.current) return;

        setResultadoWorker({
          version: resposta.version,
          indices: Array.isArray(resposta.indices) ? resposta.indices : [],
        });
        setQuantidadePrecisamAprovar(Number(resposta.approvalCount) || 0);
        setProcessandoWorker(false);
      }

      if (resposta.type === 'error') {
        console.error('Erro ao processar filtros do Acompanhamento no Worker:', resposta.message);
        if (resposta.requestId === requisicaoAtualWorkerRef.current) {
          setProcessandoWorker(false);
        }
      }
    };

    worker.onerror = (erro) => {
      console.error('Falha no Web Worker do Acompanhamento:', erro);
      workerProntoRef.current = false;
      setProcessandoWorker(false);
    };

    return () => {
      workerProntoRef.current = false;
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
    };
  }, [solicitarProcessamentoWorker]);

  useEffect(() => {
    const worker = workerRef.current;
    if (!workerInicializado || !worker) return;

    const version = versaoDadosWorkerRef.current + 1;
    versaoDadosWorkerRef.current = version;
    workerProntoRef.current = false;
    setProcessandoWorker(true);
    setResultadoWorker(null);

    worker.postMessage({
      type: 'set-data',
      version,
      registros: registrosParaWorker,
      notasFiscaisNoEstoque: Array.from(notasFiscaisNoEstoque),
    });
  }, [workerInicializado, registrosParaWorker, notasFiscaisNoEstoque]);

  useEffect(() => {
    solicitarProcessamentoWorker(filtrosWorker, ordenacao);
  }, [filtrosWorker, ordenacao, workerInicializado, solicitarProcessamentoWorker]);

  const dadosOrdenados = useMemo(() => {
    if (!resultadoWorker || resultadoWorker.version !== versaoDadosWorkerRef.current) return [];
    return resultadoWorker.indices
      .map((indice) => dadosTabela[indice])
      .filter(Boolean);
  }, [resultadoWorker, dadosTabela]);

  const kpis = useMemo(() => {
    let pendentes = 0;
    let andamento = 0;
    let concluidos = 0;
    let recusados = 0;
    let cancelados = 0;

    // Calcula os cinco indicadores em uma única passagem pelos registros filtrados.
    for (const item of dadosOrdenados) {
      if (item.status === "Pendente") pendentes++;
      if (item.status === "Em Separação" || item.status === "Em Andamento") andamento++;
      if (item.status === "Concluído" || item.statusExibicao === "Reintegrado") concluidos++;
      if (item.status === "Recusado") recusados++;
      if (item.status === "Cancelado" || item.statusExibicao === "Cancelado") cancelados++;
    }

    return {
      // Na Logística, mostra todas as solicitações da filial, mesmo que a
      // consulta de registros tenha retornado somente os primeiros 2.000.
      // No perfil Cliente, preserva o cálculo anterior.
      total: perfil === 'logistica' ? totalSolicitacoesBackend : dadosOrdenados.length,
      pendentes,
      andamento,
      concluidos,
      recusados,
      cancelados,
    };
  }, [dadosOrdenados, perfil, totalSolicitacoesBackend]);

  const { dadosPaginados, totalPaginas, totalRegistrosFiltrados, indexPrimeiroItem, indexUltimoItem } = useMemo(() => {
    const totalRegistros = dadosOrdenados.length;
    const paginas = Math.max(1, Math.ceil(totalRegistros / itensPorPagina));
    const start = (paginaAtual - 1) * itensPorPagina;
    const end = paginaAtual * itensPorPagina;
    return {
      dadosPaginados: dadosOrdenados.slice(start, end),
      totalPaginas: paginas,
      totalRegistrosFiltrados: totalRegistros,
      indexPrimeiroItem: start,
      indexUltimoItem: end
    };
  }, [dadosOrdenados, paginaAtual, itensPorPagina]);

  // -----------------------------------------------------------------
  // VIRTUALIZAÇÃO COM ALTURAS VARIÁVEIS
  // Mantém no DOM somente as linhas próximas à área visível da página.
  // A altura de cada grupo inclui a linha principal e os detalhes expandidos.
  // -----------------------------------------------------------------
  const tabelaVirtualRef = useRef(null);
  const refsLinhasVirtuais = useRef(new Map());
  const alturasLinhasVirtuais = useRef(new Map());
  const janelaVirtualRef = useRef({ inicio: 0, fim: 20 });
  const [revisaoAlturasVirtuais, setRevisaoAlturasVirtuais] = useState(0);
  const [janelaVirtual, setJanelaVirtual] = useState({ inicio: 0, fim: 20 });

  const assinaturaPaginaVirtual = useMemo(
    () => dadosPaginados.map((linha, index) => `${linha.idOriginal ?? linha.id ?? 'sem-id'}-${index}`).join('|'),
    [dadosPaginados]
  );

  useEffect(() => {
    alturasLinhasVirtuais.current.clear();
    const janelaInicial = { inicio: 0, fim: Math.min(20, dadosPaginados.length) };
    janelaVirtualRef.current = janelaInicial;
    setJanelaVirtual(janelaInicial);
    setRevisaoAlturasVirtuais((valor) => valor + 1);
  }, [assinaturaPaginaVirtual, dadosPaginados.length]);

  const medirGrupoVirtual = useCallback((chave) => {
    const linhaPrincipal = refsLinhasVirtuais.current.get(chave);
    if (!linhaPrincipal) return;

    let altura = linhaPrincipal.getBoundingClientRect().height;
    const proximaLinha = linhaPrincipal.nextElementSibling;
    if (proximaLinha?.dataset?.virtualExpanded === 'true') {
      altura += proximaLinha.getBoundingClientRect().height;
    }

    if (!Number.isFinite(altura) || altura <= 0) return;
    const anterior = alturasLinhasVirtuais.current.get(chave);
    if (anterior === undefined || Math.abs(anterior - altura) > 1) {
      alturasLinhasVirtuais.current.set(chave, altura);
      setRevisaoAlturasVirtuais((valor) => valor + 1);
    }
  }, []);

  const prefixosVirtuais = useMemo(() => {
    const total = dadosPaginados.length;
    const alturaPadrao = 88;
    const alturaExpandidaPadrao = 520;
    const prefixos = new Array(total + 1);
    prefixos[0] = 0;

    for (let indice = 0; indice < total; indice++) {
      const linha = dadosPaginados[indice];
      const chave = `${linha.idOriginal}-${indice}`;
      const alturaMedida = alturasLinhasVirtuais.current.get(chave);
      const estaExpandida = linhaExpandida === chave;
      const alturaEstimada = estaExpandida ? alturaExpandidaPadrao : alturaPadrao;
      prefixos[indice + 1] = prefixos[indice] + (alturaMedida || alturaEstimada);
    }
    return prefixos;
  }, [dadosPaginados, linhaExpandida, revisaoAlturasVirtuais]);

  const calcularFaixaVirtual = useCallback((alturaViewport, topoCorpoViewport) => {
    const total = dadosPaginados.length;
    if (total === 0) return { inicio: 0, fim: 0 };

    const alturaTotal = prefixosVirtuais[total];
    // getBoundingClientRect já considera rolagem da página e de contêineres internos.
    const deslocamentoLocal = -topoCorpoViewport;
    const overscan = Math.max(500, alturaViewport * 0.75);
    const inicioVisivel = deslocamentoLocal - overscan;
    const fimVisivel = deslocamentoLocal + alturaViewport + overscan;

    // A tabela está inteiramente fora da janela de visualização.
    if (fimVisivel <= 0) return { inicio: 0, fim: 0 };
    if (inicioVisivel >= alturaTotal) return { inicio: total, fim: total };

    const localizarIndice = (deslocamento) => {
      let esquerda = 0;
      let direita = total;
      while (esquerda < direita) {
        const meio = Math.floor((esquerda + direita) / 2);
        if (prefixosVirtuais[meio + 1] <= deslocamento) esquerda = meio + 1;
        else direita = meio;
      }
      return esquerda;
    };

    const inicio = Math.min(total, localizarIndice(Math.max(0, inicioVisivel)));
    const fim = Math.max(
      inicio,
      Math.min(total, localizarIndice(Math.max(0, fimVisivel)) + 1)
    );
    return { inicio, fim };
  }, [dadosPaginados.length, prefixosVirtuais]);

  useEffect(() => {
    let frame = 0;

    const atualizarJanela = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const tabela = tabelaVirtualRef.current;
        if (!tabela) return;

        const retanguloTabela = tabela.getBoundingClientRect();
        const alturaCabecalho = tabela.tHead?.getBoundingClientRect().height || 0;
        const topoCorpoViewport = retanguloTabela.top + alturaCabecalho;
        const faixa = calcularFaixaVirtual(window.innerHeight || 800, topoCorpoViewport);
        const anterior = janelaVirtualRef.current;

        // Não força uma renderização em cada pixel de rolagem. Só atualiza
        // quando a janela de linhas efetivamente muda.
        if (faixa.inicio !== anterior.inicio || faixa.fim !== anterior.fim) {
          janelaVirtualRef.current = faixa;
          setJanelaVirtual(faixa);
        }
      });
    };

    atualizarJanela();
    // Captura também a rolagem de possíveis contêineres internos do layout.
    window.addEventListener('scroll', atualizarJanela, { passive: true, capture: true });
    window.addEventListener('resize', atualizarJanela);

    return () => {
      window.removeEventListener('scroll', atualizarJanela, true);
      window.removeEventListener('resize', atualizarJanela);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [calcularFaixaVirtual, assinaturaPaginaVirtual]);

  const calculoVirtual = useMemo(() => {
    const total = dadosPaginados.length;
    const inicio = Math.max(0, Math.min(total, janelaVirtual.inicio));
    const fim = Math.max(inicio, Math.min(total, janelaVirtual.fim));
    return {
      inicio,
      fim,
      alturaSuperior: prefixosVirtuais[inicio] || 0,
      alturaInferior: Math.max(0, prefixosVirtuais[total] - (prefixosVirtuais[fim] || 0)),
    };
  }, [dadosPaginados.length, janelaVirtual, prefixosVirtuais]);

  const dadosVirtuais = useMemo(
    () => dadosPaginados.slice(calculoVirtual.inicio, calculoVirtual.fim),
    [dadosPaginados, calculoVirtual.inicio, calculoVirtual.fim]
  );

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return undefined;

    const observador = new ResizeObserver((entradas) => {
      const chaves = new Set();
      for (const entrada of entradas) {
        const chave = entrada.target?.dataset?.virtualKey;
        if (chave) chaves.add(chave);
      }
      chaves.forEach(medirGrupoVirtual);
    });

    refsLinhasVirtuais.current.forEach((linhaPrincipal, chave) => {
      observador.observe(linhaPrincipal);
      const linhaExpandidaElemento = linhaPrincipal.nextElementSibling;
      if (linhaExpandidaElemento?.dataset?.virtualExpanded === 'true') {
        observador.observe(linhaExpandidaElemento);
      }
      medirGrupoVirtual(chave);
    });

    return () => observador.disconnect();
  }, [dadosVirtuais, linhaExpandida, medirGrupoVirtual]);

  const lidarComMudancaStatus = async (idSolicitacao, novoStatus) => {
    const confirmar = await showConfirm("Alterar Status", `Tem certeza que deseja mudar o status para "${novoStatus}"?`, "warning", "Sim, Mudar");
    if (!confirmar) return;

    let motivo = null;
    if (novoStatus === 'Recusado' || novoStatus === 'Cancelado') {
      motivo = window.prompt("Por favor, informe o motivo da recusa/cancelamento:");
      if (!motivo) return;
    }

    try {
      const dados = await apiFetch(`/solicitacoes/${idSolicitacao}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: novoStatus, motivo_recusa: motivo })
      });

      if (dados.sucesso) {
        const solAlterada = dadosTabela.find(s => s.idOriginal === idSolicitacao);
        if (solAlterada && solAlterada.tipo === 'Cancelado' && (novoStatus === 'Em Separação' || novoStatus === 'Concluído')) {
          showAlert("Cancelamento Aprovado", "O pedido original foi cancelado e o estoque devolvido com sucesso.", "success");
          setTimeout(() => window.location.reload(), 1500);
          return;
        }

        setDadosTabela(prev => prev.map(sol => {
          if (sol.idOriginal === idSolicitacao) {
            let novoPl = sol.pl;
            if (dados.numeroPL) novoPl = `PL #${dados.numeroPL}`;
            else if ((novoStatus === 'Em Separação' || novoStatus === 'Concluído') && sol.pl === '-') novoPl = `PL-${sol.idOriginal}`;
            return {
              ...sol,
              status: novoStatus, statusExibicao: novoStatus, acaoValor: novoStatus,
              pl: (novoStatus === 'Pendente' || novoStatus === 'Recusado' || novoStatus === 'Cancelado') ? '-' : novoPl,
              acaoTipo: novoStatus === 'Pendente' ? 'botao' : 'select',
              textoBuscavel: `${sol.id} ${sol.solicitante} ${sol.wbs} ${sol.destino} ${novoPl}`.toLowerCase()
            };
          }
          return sol;
        }));
        // A aprovação grava data_aprovacao_pl e prazo_finalizacao_pl no servidor.
        // Busca esses valores oficiais para o indicador matemático aparecer imediatamente.
        if (novoStatus === 'Em Separação') {
          try {
            const respostaPrazo = await apiFetch(`/solicitacoes/${encodeURIComponent(idSolicitacao)}/detalhes`);
            if (respostaPrazo?.sucesso && respostaPrazo.dados) {
              setDadosTabela(prev => prev.map(sol => sol.idOriginal === idSolicitacao ? {
                ...sol,
                dataAprovacaoPL: respostaPrazo.dados.dataAprovacaoPL || respostaPrazo.dados.data_aprovacao_pl || sol.dataAprovacaoPL,
                dataAprovacaoInferida: respostaPrazo.dados.dataAprovacaoInferida === true ? true : respostaPrazo.dados.dataAprovacaoInferida === false ? false : sol.dataAprovacaoInferida,
                prazoFinalizacao: respostaPrazo.dados.prazoFinalizacao || respostaPrazo.dados.prazo_finalizacao_pl || sol.prazoFinalizacao,
              } : sol));
            }
          } catch (erroPrazo) {
            console.warn('Não foi possível atualizar as datas para o cálculo de risco; a atualização normal da solicitação continuará.', erroPrazo);
          }
        }

        showAlert("Status Atualizado", `A solicitação foi atualizada para ${novoStatus} com sucesso!`, "success");
      } else {
        showAlert("Erro de Servidor", `Erro ao atualizar o status: ${dados.erro || 'Desconhecido'}`, "error");
      }
    } catch (error) {
      showAlert("Falha de Conexão", "Não foi possível ligar ao servidor ao atualizar o status.", "error");
    }
  };

  const lidarComMudancaDataEntrega = async (idSolicitacao, novaData) => {
    try {
      const dados = await apiFetch(`/solicitacoes/${idSolicitacao}/local`, {
        method: 'PATCH',
        body: JSON.stringify({ data_entrega: novaData ? new Date(novaData).toISOString() : null })
      });

      if (dados.sucesso) {
        let dataFormatada = '—';
        if (novaData) {
          const dataObj = new Date(novaData);
          const dia = String(dataObj.getDate()).padStart(2, '0');
          const mes = String(dataObj.getMonth() + 1).padStart(2, '0');
          const ano = dataObj.getFullYear();
          const hora = String(dataObj.getHours()).padStart(2, '0');
          const min = String(dataObj.getMinutes()).padStart(2, '0');
          dataFormatada = `${dia}/${mes}/${ano} às ${hora}:${min}`;
        }

        setDadosTabela(prev => prev.map(sol => {
          if (sol.idOriginal === idSolicitacao) return { ...sol, dataEntrega: dataFormatada };
          return sol;
        }));
        showAlert("Data Atualizada", "A data e hora de entrega foram atualizadas com sucesso!", "success");
      } else {
        showAlert("Erro", dados.erro || "Falha ao salvar a data de entrega.", "error");
      }
    } catch (error) {
      showAlert("Erro de Conexão", "Não foi possível conectar ao servidor.", "error");
    }
  };

  const toggleLinha = async (idUnico, idOriginal) => {
    if (linhaExpandida === idUnico) {
      setLinhaExpandida(null);
      setAnexosNovos([]);
      setObservacaoTemp('');
      return;
    }

    const linhaAtual = dadosTabela.find(s => s.idOriginal === idOriginal);
    
    if (linhaAtual) {
      setObservacaoTemp(linhaAtual.observacoes_logistica || '');
    }

    if (linhaAtual && !linhaAtual.detalhesCompletos) {
      setCarregandoDetalhes(idUnico);
      try {
        const res = await apiFetch(`/solicitacoes/${idOriginal}/detalhes`);
        if (res.sucesso) {
          
          setObservacaoTemp(res.dados.observacoes_logistica || '');

          setDadosTabela(prev => prev.map(sol => {
            if (sol.idOriginal === idOriginal) {
              return {
                ...sol,
                itensRaw: res.dados.itens || [],
                anexos: res.dados.anexos || [],
                observacoes_logistica: res.dados.observacoes_logistica || '',
                statusExibicao: res.dados.status === 'Concluído' && res.dados.itens?.every(i => Number(i.quantidade_solicitada) === 0) ? 'Reintegrado' : sol.statusExibicao,
                detalhesCompletos: true
              };
            }
            return sol;
          }));
        }
      } catch (err) {
        showAlert("Erro", "Não foi possível transferir os detalhes desta solicitação.", "error");
        setCarregandoDetalhes(null);
        return;
      }
      setCarregandoDetalhes(null);
    }

    setLinhaExpandida(idUnico);
    setAnexosNovos([]);
  };

  const handleSalvarObservacaoLogistica = async (idSolicitacao) => {
    try {
      const dados = await apiFetch(`/solicitacoes/${idSolicitacao}/observacoes-logistica`, {
        method: 'PATCH',
        body: JSON.stringify({ observacoes_logistica: observacaoTemp })
      });

      if (dados.sucesso) {
        showAlert("Sucesso!", "Observações internas salvas na base de dados.", "success");
        setDadosTabela(prev => prev.map(sol => 
          sol.idOriginal === idSolicitacao 
            ? { ...sol, observacoes_logistica: observacaoTemp } 
            : sol
        ));
      } else {
        showAlert("Erro", dados.erro || "Falha ao gravar as observações.", "error");
      }
    } catch (error) {
      showAlert("Erro de Conexão", "Falha ao conectar com o servidor.", "error");
    }
  };

  const handleDeletarAnexo = async (idSolicitacao, anexo) => {
    const confirmar = await showConfirm("Excluir Anexo", `Tem a certeza que deseja apagar o ficheiro "${anexo.nome_arquivo}"?`, "error", "Sim, Apagar");
    if (!confirmar) return;

    try {
      const dados = await apiFetch(`/solicitacoes/anexo/${anexo.id}`, { method: "DELETE" });
      if (dados.sucesso) {
        setDadosTabela((prev) => prev.map((sol) => {
          if (sol.idOriginal === idSolicitacao) return { ...sol, anexos: sol.anexos.filter((a) => a.id !== anexo.id) };
          return sol;
        }));
      } else {
        showAlert("Erro", "Não foi possível apagar o anexo.", "error");
      }
    } catch (error) {
      showAlert("Erro de Conexão", "Falha ao comunicar com o servidor.", "error");
    }
  };

  const handleEnviarAnexosExtras = async (idSolicitacao) => {
    if (anexosNovos.length === 0) return;

    try {
      setCarregando(true);
      let anexosProcessados = [];
      try {
        anexosProcessados = await enviarArquivos(anexosNovos);
      } catch (erroUpload) {
        showAlert("Erro no Anexo", erroUpload.message || "Falha ao anexar os ficheiros.", "error");
        setCarregando(false);
        return;
      }

      const dados = await apiFetch(`/solicitacoes/${idSolicitacao}/anexos`, { method: "POST", body: JSON.stringify({ anexos: anexosProcessados }) });

      if (dados.sucesso) {
        showAlert("Sucesso!", "Novos anexos integrados na base de dados com sucesso.", "success");
        setAnexosNovos([]);
        setLinhaExpandida(null);
        window.location.reload();
      } else {
        showAlert("Erro do Servidor", dados.erro, "error");
      }
    } catch (error) {
      showAlert("Erro de Conexão", "Falha ao conectar com o servidor.", "error");
    } finally {
      setCarregando(false);
    }
  };

  const HeaderOrdenavel = ({ coluna, label, estiloAdicional = {} }) => {
    const isAtiva = ordenacao.coluna === coluna;
    
    const handleOrdenar = () => {
      setOrdenacao(prev => ({
        coluna,
        direcao: prev.coluna === coluna && prev.direcao === 'asc' ? 'desc' : 'asc'
      }));
    };

    return (
      <th onClick={handleOrdenar} style={{ cursor: 'pointer', userSelect: 'none', transition: 'background-color 0.2s', ...estiloAdicional }} 
          onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
          onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'transparent'}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
          {label}
          <div style={{ display: 'flex', flexDirection: 'column', color: isAtiva ? '#2563eb' : '#cbd5e1' }}>
            {isAtiva ? (
              ordenacao.direcao === 'asc' ? <ChevronUp size={14} strokeWidth={3} /> : <ChevronDown size={14} strokeWidth={3} />
            ) : (
              <ChevronDown size={14} />
            )}
          </div>
        </div>
      </th>
    );
  };

  if (carregandoInicial || (perfil === 'cliente' && estoqueAtual === 'TODOS')) return null;

  return (
    <div className="acompanhamento-wrapper">
      <header className="acompanhamento-cabecalho">
        <h1>{perfil === "logistica" ? "Painel Geral de Solicitações" : "Acompanhamento de Solicitações"}</h1>
        <p>{perfil === "logistica" ? "Gerencie todas as solicitações — materiais, WBS, NFs, entradas, crossdocking e reintegrações" : "Visualize todas as solicitações abertas do sistema"}</p>
      </header>

      <div className="kpis-linha">
        <div className={`kpi-card-resumo kpi-total ${filtroStatus === "Todos" ? "ativo" : ""}`} onClick={() => setFiltroStatus("Todos")}>
          <span>Total</span><strong>{kpis.total}</strong>
        </div>
        <div className={`kpi-card-resumo kpi-pendentes ${filtroStatus === "Pendente" ? "ativo" : ""}`} onClick={() => setFiltroStatus("Pendente")}>
          <span>Pendentes</span><strong>{kpis.pendentes}</strong>
        </div>
        <div className={`kpi-card-resumo kpi-andamento ${filtroStatus === "Em Andamento" ? "ativo" : ""}`} onClick={() => setFiltroStatus("Em Andamento")}>
          <span>Em Separação</span><strong>{kpis.andamento}</strong>
        </div>
        <div className={`kpi-card-resumo kpi-concluidos ${filtroStatus === "Concluído" ? "ativo" : ""}`} onClick={() => setFiltroStatus("Concluído")}>
          <span>Concluídos</span><strong>{kpis.concluidos}</strong>
        </div>
        <div className={`kpi-card-resumo kpi-recusados ${filtroStatus === "Recusado" ? "ativo" : ""}`} onClick={() => setFiltroStatus("Recusado")}>
          <span>Recusados</span><strong>{kpis.recusados}</strong>
        </div>
        <div className={`kpi-card-resumo kpi-cancelados ${filtroStatus === "Cancelado" ? "ativo" : ""}`} onClick={() => setFiltroStatus("Cancelado")}>
          <span>Cancelados</span><strong>{kpis.cancelados}</strong>
        </div>
      </div>

      <div className="tabela-cartao-container">
        
        <div className="tabela-controlos-topo">
          <div className="filtros-botoes">
            {perfil === 'logistica' && !isOperador && (
              <button
                type="button"
                className={`btn-aba btn-aba-aprovacao ${somentePrecisamAprovar ? 'ativo' : ''}`}
                onClick={() => {
                  const ativarFiltro = !somentePrecisamAprovar;
                  setSomentePrecisamAprovar(ativarFiltro);
                  if (ativarFiltro) setFiltroStatus('Todos');
                }}
                aria-pressed={somentePrecisamAprovar}
                title="Mostrar somente solicitações com aprovação disponível"
              >
                <AlertCircle size={15} />
                Precisam aprovar
                <span className="contador-filtro-aprovacao">{quantidadePrecisamAprovar}</span>
              </button>
            )}
            {listaFiltros.map((filtro) => (
              <button key={filtro} className={`btn-aba ${filtroAtivo === filtro ? "ativo" : ""}`} onClick={() => setFiltroAtivo(filtro)}>{filtro}</button>
            ))}
          </div>
          
          <div style={{ display: 'flex', alignItems: 'stretch', gap: '12px', height: '42px' }}>
            <div className="pesquisa-wrapper-direita" style={{ height: '100%', width: '350px' }}>
              <Search className="icone-pesquisa-dir" size={18} />
              <input 
                type="text" 
                placeholder="Buscar por ID, solicitante, WBS..." 
                value={termoPesquisaInput} 
                onChange={(e) => setTermoPesquisaInput(e.target.value)} 
                style={{ height: '100%', boxSizing: 'border-box', margin: 0 }} 
              />
            </div>

            <button 
              onClick={() => setModalFiltroAberto(true)}
              style={{ 
                display: 'flex', alignItems: 'center', gap: '8px',
                padding: '0 16px', borderRadius: '8px', border: '1px solid #cbd5e1', 
                backgroundColor: '#ffffff', color: '#334155', fontSize: '0.875rem', 
                fontWeight: '600', cursor: 'pointer', transition: 'background 0.2s',
                height: '100%', boxSizing: 'border-box'
              }}
              onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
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

        <ScrollDuplo larguraConteudo="1250px">
          <table ref={tabelaVirtualRef} className="tabela-solicitacoes" style={{ width: '100%', minWidth: '1250px' }}>
            <thead>
              <tr>
                <th className="col-chevron"></th>
                <HeaderOrdenavel coluna="tipo" label="TIPO / ID (PS)" />
                <HeaderOrdenavel coluna="solicitante" label="SOLICITANTE / WBS" />
                <HeaderOrdenavel coluna="pl" label="Nº DA PL" />
                
                <HeaderOrdenavel coluna="dataNecessidadeOriginal" label="DATA NECESSIDADE" />
                
                <HeaderOrdenavel coluna="destino" label="DE ➔ PARA" />
                <HeaderOrdenavel coluna="dataCriacaoISO" label="DATA CRIAÇÃO" />
                <HeaderOrdenavel coluna="dataEntrega" label="DATA ENTREGA" />
                <HeaderOrdenavel coluna="statusExibicao" label={`STATUS ${perfil === "logistica" ? "/ AÇÃO" : ""}`} />
              </tr>
            </thead>
            <tbody>
              {(carregando || processandoWorker) ? (
                Array.from({ length: 5 }).map((_, i) => (
                  <tr key={`skeleton-${i}`} style={{ borderBottom: '1px solid #f1f5f9' }}>
                    <td style={{ padding: '16px' }}><div className="skeleton-box" style={{ width: '20px', height: '20px', borderRadius: '50%' }}></div></td>
                    <td style={{ padding: '16px' }}>
                      <div className="skeleton-box" style={{ width: '80px', marginBottom: '8px', height: '16px' }}></div>
                      <div className="skeleton-box" style={{ width: '120px', height: '14px' }}></div>
                    </td>
                    <td style={{ padding: '16px' }}>
                      <div className="skeleton-box" style={{ width: '100px', marginBottom: '8px', height: '14px' }}></div>
                      <div className="skeleton-box" style={{ width: '60px', height: '14px' }}></div>
                    </td>
                    <td style={{ padding: '16px' }}><div className="skeleton-box" style={{ width: '70px', height: '20px' }}></div></td>
                    <td style={{ padding: '16px' }}><div className="skeleton-box" style={{ width: '70px', height: '14px' }}></div></td>
                    <td style={{ padding: '16px' }}>
                      <div className="skeleton-box" style={{ width: '90px', marginBottom: '8px', height: '20px' }}></div>
                      <div className="skeleton-box" style={{ width: '90px', height: '20px' }}></div>
                    </td>
                    <td style={{ padding: '16px' }}><div className="skeleton-box" style={{ width: '80px', height: '14px' }}></div></td>
                    <td style={{ padding: '16px' }}><div className="skeleton-box" style={{ width: '80px', height: '14px' }}></div></td>
                    <td style={{ padding: '16px' }}><div className="skeleton-box" style={{ width: '100px', height: '28px', borderRadius: '999px' }}></div></td>
                  </tr>
                ))
              ) : dadosPaginados.length === 0 ? (
                <tr><td colSpan="9" style={{ padding: "40px", textAlign: "center", color: "#94a3b8" }}>Nenhuma solicitação encontrada.</td></tr>
              ) : (
                <>
                  {calculoVirtual.alturaSuperior > 0 && (
                    <tr aria-hidden="true" className="linha-virtual-espacadora">
                      <td colSpan={9} style={{ padding: 0, border: 0, height: calculoVirtual.alturaSuperior, lineHeight: 0 }}>
                        <div style={{ height: calculoVirtual.alturaSuperior }} />
                      </td>
                    </tr>
                  )}
                  {dadosVirtuais.map((linha, indiceVisivel) => {
                  const index = calculoVirtual.inicio + indiceVisivel;
                  const idUnico = `${linha.idOriginal}-${index}`;
                  const isExpandida = linhaExpandida === idUnico;
                  const isCrossdocking = linha.tipo === 'Crossdocking';
                  let nfNoEstoque = true;

                  if (isCrossdocking && linha.nfCrossdocking) {
                    nfNoEstoque = notasFiscaisNoEstoque.has(String(linha.nfCrossdocking || '').trim());
                  }
                  const statusBloqueado = isCrossdocking && !nfNoEstoque;
                  
                  const isRecusadoOuCancelado = linha.statusExibicao === 'Recusado' || linha.statusExibicao === 'Cancelado' || linha.tipo === 'Cancelado';
                  
                  const esconderPL = linha.tipo === 'Nota Fiscal' || linha.tipo === 'Entrada';
                  
                  const corTextoForte = isRecusadoOuCancelado ? "#991b1b" : "#1e293b";
                  const corTextoMedio = isRecusadoOuCancelado ? "#dc2626" : "#475569";
                  const corTextoFraco = isRecusadoOuCancelado ? "#ef4444" : "#64748b";
                  const corDestaque = isRecusadoOuCancelado ? "#dc2626" : "#2563eb";
                  const classeBadgeTipoAtual = isRecusadoOuCancelado ? "badge-tipo-vermelho" : obterClasseBadgeTipo(linha.tipo);
                  const riscoPrazo = calcularRiscoPrazo(linha, agoraRisco);

                  return (
                    <React.Fragment key={idUnico}>
                      <tr
                        ref={(elemento) => {
                          if (elemento) refsLinhasVirtuais.current.set(idUnico, elemento);
                          else refsLinhasVirtuais.current.delete(idUnico);
                        }}
                        data-virtual-key={idUnico}
                        data-virtual-main="true"
                        className={isExpandida ? "tr-expandida" : ""}
                        style={{
                          backgroundColor: isRecusadoOuCancelado ? '#fef2f2' : '',
                          borderBottom: isRecusadoOuCancelado ? '1px solid #fecaca' : '1px solid #f1f5f9',
                          transition: 'background-color 0.2s'
                        }}
                      >
                        <td className="col-chevron" onClick={() => toggleLinha(idUnico, linha.idOriginal)}>
                          {carregandoDetalhes === idUnico ? (
                            <RefreshCw size={18} className="animate-spin" style={{ color: corTextoFraco }} />
                          ) : (
                            <ChevronRight size={18} className={isExpandida ? "icone-rotacionado" : "icone-normal"} style={{ color: corTextoFraco }} />
                          )}
                        </td>
                        <td>
                          <div className="bloco-tipo-id">
                            <span className={`badge-tipo ${classeBadgeTipoAtual} ${linha.entregaUrgente ? "badge-urgente-critico" : ""}`}>
                              {linha.entregaUrgente ? <Zap size={13} color="#ef4444" fill="#ef4444" /> : (isRecusadoOuCancelado ? <XCircle size={13} /> : <GitBranch size={13} />)}
                              {linha.tipo}
                            </span>
                            <span style={{ fontSize: "0.875rem", fontWeight: "700", color: corTextoForte, marginTop: "4px", display: "block", fontFamily: "monospace" }}>{linha.id}</span>
                            
                            {/* ✨ EXIBE A QUANTIDADE DE LINHAS PARA ROBÓTICA E GENERAL STOCK NA TABELA VISUAL */}
                            {(linha.tipo === 'Robótica' || linha.tipo === 'General Stock') && linha.qtdMovimentada > 0 && (
                              <span style={{ fontSize: "0.75rem", fontWeight: "600", color: corTextoMedio, marginTop: "2px", display: "block" }}>
                                Linhas: {linha.qtdMovimentada}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                            <span style={{ fontSize: "0.75rem", color: corTextoMedio, textTransform: "uppercase", fontWeight: "600" }}>{linha.solicitante}</span>
                            {linha.wbs && <span style={{ fontSize: "0.75rem", color: corDestaque, fontWeight: "500" }}>{linha.wbs}</span>}
                          </div>
                        </td>

                        <td>
                          {!esconderPL && linha.pl && linha.pl !== "-" && linha.pl !== "—" ? (
                            <div onClickCapture={async (e) => {
                              if (!linha.detalhesCompletos) {
                                e.stopPropagation();
                                e.preventDefault();
                                showLoading("Baixando dados completos para o PDF...");
                                const res = await apiFetch(`/solicitacoes/${linha.idOriginal}/detalhes`);
                                if (res.sucesso) {
                                  setDadosTabela(prev => prev.map(s => s.idOriginal === linha.idOriginal ? { ...s, itensRaw: res.dados.itens, anexos: res.dados.anexos, observacoes_logistica: res.dados.observacoes_logistica, detalhesCompletos: true } : s));
                                  closeAlert();
                                  showAlert("Dados Transferidos", "Clique novamente no botão de PDF para o gerar com os detalhes completos.", "info");
                                } else {
                                  closeAlert();
                                  showAlert("Erro", "Falha ao preparar os dados do PDF.", "error");
                                }
                              }
                            }}>
                              <BotaoGerarPDF
                                linha={{ ...linha, itens: getItensEnriquecidos(linha) }}
                                nomeFilial={obterNomeFilialDinamico(linha.filial || linha.estoque)}
                                showAlert={showAlert}
                                showLoading={showLoading}
                                closeAlert={closeAlert}
                              />
                            </div>
                          ) : (
                            <span className="traco-vazio" style={{ color: corTextoFraco }}>—</span>
                          )}
                        </td>

                        <td className="texto-data" style={{ color: corTextoForte, fontWeight: '500' }}>
                          {linha.tipo === 'Material' 
                            ? (linha.dataNecessidadeFormatada !== "—" ? linha.dataNecessidadeFormatada : <span style={{ color: '#94a3b8' }}>Não informada</span>)
                            : <span style={{ color: corTextoFraco }}>—</span>
                          }
                        </td>

                        <td>
                          <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                            <span style={{ display: 'inline-block', backgroundColor: isRecusadoOuCancelado ? '#fef2f2' : '#f8fafc', color: corTextoMedio, padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: `1px solid ${isRecusadoOuCancelado ? '#fca5a5' : '#e2e8f0'}`, whiteSpace: 'nowrap' }}>
                              De: {obterNomeFilialDinamico(linha.filial || linha.estoque)}
                            </span>

                            <span style={{ display: 'inline-block', backgroundColor: isRecusadoOuCancelado ? '#fef2f2' : '#eff6ff', color: isRecusadoOuCancelado ? '#dc2626' : '#2563eb', padding: '4px 8px', borderRadius: '6px', fontSize: '0.75rem', fontWeight: '600', border: `1px solid ${isRecusadoOuCancelado ? '#fca5a5' : '#bfdbfe'}`, whiteSpace: 'nowrap' }}>
                              Para: {linha.destino}
                            </span>
                          </div>
                        </td>
                        
                        <td className="texto-data" style={{ color: corTextoFraco }}>{linha.dataSolicitacao}</td>
                        
                        <td>
                          {perfil === "logistica" && !isOperador && !isRecusadoOuCancelado && linha.status !== 'Pendente' ? (
                            <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              <input
                                type="datetime-local"
                                value={editandoDataId === linha.idOriginal ? dataTemporaria : converterParaInputDateTime(linha.dataEntrega)}
                                onChange={(e) => {
                                  if (editandoDataId !== linha.idOriginal) {
                                    setEditandoDataId(linha.idOriginal);
                                  }
                                  setDataTemporaria(e.target.value);
                                }}
                                style={{
                                  padding: '4px 8px', fontSize: '0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1',
                                  backgroundColor: '#ffffff', color: '#059669', fontWeight: '600', outline: 'none', cursor: 'pointer'
                                }}
                                title="Altere a data e hora de entrega"
                              />
                              {editandoDataId === linha.idOriginal && (
                                <>
                                  <button
                                    onClick={() => {
                                      lidarComMudancaDataEntrega(linha.idOriginal, dataTemporaria);
                                      setEditandoDataId(null);
                                    }}
                                    title="Confirmar alteração"
                                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4px', backgroundColor: '#10b981', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                                  >
                                    <Check size={14} strokeWidth={3} />
                                  </button>
                                  <button
                                    onClick={() => setEditandoDataId(null)}
                                    title="Cancelar"
                                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '4px', backgroundColor: '#ef4444', color: 'white', border: 'none', borderRadius: '4px', cursor: 'pointer' }}
                                  >
                                    <X size={14} strokeWidth={3} />
                                  </button>
                                </>
                              )}
                            </div>
                          ) : (
                            <span style={{ color: linha.dataEntrega && linha.dataEntrega !== "-" && linha.dataEntrega !== "—" ? (isRecusadoOuCancelado ? "#dc2626" : "#10b981") : corTextoFraco }}>
                              {linha.dataEntrega && linha.dataEntrega !== "-" && linha.dataEntrega !== "—" ? linha.dataEntrega : "—"}
                            </span>
                          )}
                        </td>

                        <td>
                          <div className="status-com-risco">
                            {perfil === "logistica" && !isOperador ? (
                              linha.statusExibicao === 'Reintegrado' ? (
                                <span className="badge-status status-concluido"><CheckCircle2 size={14} /> Resolvido</span>
                              ) : linha.statusExibicao === 'Cancelado' && linha.tipo !== 'Cancelado' ? (
                                <span className="badge-status status-cancelado"><AlertCircle size={14} /> Cancelamento Solicitado</span>
                              ) : linha.status === 'Pendente' ? (
                                <div style={{ display: 'flex', gap: '6px' }}>
                                  {statusBloqueado ? (
                                    <div title={`Aguardando NF ${linha.nfCrossdocking || ''} dar entrada no estoque`} style={{ color: '#d97706', backgroundColor: '#fefce8', border: '1px solid #fde047', padding: '4px 10px', borderRadius: '999px', display: 'inline-flex', alignItems: 'center', gap: '6px', fontSize: '0.75rem', fontWeight: '600' }}><AlertCircle size={14} /> Aguardando NF</div>
                                  ) : (
                                    <button className="btn-aprovar-acao" style={{ backgroundColor: '#10b981', color: '#fff', border: 'none', borderRadius: '999px', padding: '4px 12px', fontSize: '0.75rem', fontWeight: '600', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }} onClick={(e) => { e.stopPropagation(); lidarComMudancaStatus(linha.idOriginal || linha.id, linha.statusDestinoAprovacao); }}>
                                      <Check size={14} /> Aprovar
                                    </button>
                                  )}
                                  
                                  <button style={{ backgroundColor: '#ef4444', color: '#fff', border: 'none', borderRadius: '999px', padding: '4px 12px', fontSize: '0.75rem', fontWeight: '600', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }} onClick={(e) => { e.stopPropagation(); lidarComMudancaStatus(linha.idOriginal || linha.id, 'Recusado'); }}>
                                    <X size={14} /> Recusar
                                  </button>
                                </div>
                              ) : (
                                <select className="select-acao" value={linha.status} onChange={(e) => { e.stopPropagation(); lidarComMudancaStatus(linha.idOriginal || linha.id, e.target.value); }} style={{ padding: '4px 10px', border: '1px solid #bfdbfe', borderRadius: '999px', backgroundColor: '#eff6ff', fontSize: '0.75rem', color: '#2563eb', fontWeight: '600', outline: 'none', cursor: 'pointer' }}>
                                  <option value="Pendente" disabled>Pendente</option>
                                  <option value="Em Separação">Em Separação</option>
                                  <option value="Concluído">Concluído</option>
                                  <option value="Cancelado">Cancelado</option>
                                  <option value="Recusado">Recusado</option>
                                </select>
                              )
                            ) : (
                              renderBadgeStatus(linha.statusExibicao)
                            )}
                            {renderIndicadorRisco(riscoPrazo)}
                          </div>
                        </td>
                      </tr>

                      {isExpandida && linha.detalhesCompletos && (
                        <tr data-virtual-key={idUnico} data-virtual-expanded="true">
                          <td colSpan="9" className="td-expandida" style={{ padding: 0 }}>
                            
                            {linha.tipo === 'Crossdocking' && (
                              <div style={{ padding: '24px 32px 12px 32px', backgroundColor: '#f8fafc' }}>
                                <div style={{
                                  display: 'flex', alignItems: 'center', gap: '16px',
                                  backgroundColor: '#eff6ff', border: '1px solid #bfdbfe',
                                  padding: '16px 24px', borderRadius: '12px', color: '#1e40af',
                                  boxShadow: '0 4px 6px -1px rgba(37, 99, 235, 0.1)'
                                }}>
                                  <div style={{ backgroundColor: '#dbeafe', padding: '12px', borderRadius: '8px' }}>
                                    <FileText size={28} color="#2563eb" />
                                  </div>
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                                    <span style={{ fontSize: '0.9rem', fontWeight: '600', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                                      Nota Fiscal Vinculada ao Crossdocking
                                    </span>
                                    <span style={{ fontSize: '0.85rem', color: '#3b82f6' }}>
                                      Valide se a NF física confere com o registo abaixo antes de aprovar a saída.
                                    </span>
                                  </div>
                                  <div style={{ marginLeft: 'auto' }}>
                                    <strong style={{ 
                                      fontSize: '1.5rem', fontFamily: 'monospace', letterSpacing: '0.05em', 
                                      backgroundColor: '#ffffff', padding: '8px 24px', borderRadius: '8px', 
                                      border: '2px dashed #3b82f6', color: '#1d4ed8', display: 'inline-block' 
                                    }}>
                                      {linha.nfCrossdocking || linha.itensRaw?.[0]?.nf_entrada || 'SEM-NF'}
                                    </strong>
                                  </div>
                                </div>
                              </div>
                            )}

                            <DetalhesSolicitacao item={{ ...linha, itens: getItensEnriquecidos(linha) }} perfil={perfil} onDeleteAnexo={!isOperador ? ((anexo) => handleDeletarAnexo(linha.idOriginal, anexo)) : undefined} />

                            {perfil === "logistica" && !isOperador && linha.statusExibicao !== 'Reintegrado' && linha.statusExibicao !== 'Cancelado' && (
                              <div style={{ padding: "0 32px 24px 32px", backgroundColor: "#f8fafc", display: 'flex', flexDirection: 'column', gap: '24px' }}>
                                
                                <div style={{ borderTop: "1px dashed #cbd5e1", paddingTop: "24px" }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px' }}>
                                    <MessageSquare size={18} color="#0f172a" />
                                    <h4 style={{ margin: 0, fontSize: '1rem', color: '#0f172a' }}>Observações Internas (Logística)</h4>
                                  </div>
                                  
                                  <textarea 
                                    placeholder="Adicione notas, instruções ou observações internas sobre a separação deste material..."
                                    value={observacaoTemp}
                                    onChange={(e) => setObservacaoTemp(e.target.value)}
                                    style={{ width: '100%', height: '100px', padding: '12px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.875rem', resize: 'vertical', fontFamily: 'inherit' }}
                                  />
                                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '12px' }}>
                                    <button 
                                      onClick={() => handleSalvarObservacaoLogistica(linha.idOriginal)} 
                                      style={{ display: "flex", alignItems: "center", gap: "6px", padding: "8px 16px", backgroundColor: "#0f172a", color: "#fff", border: "none", borderRadius: "8px", fontWeight: "600", cursor: "pointer", fontSize: "0.875rem", transition: 'background-color 0.2s' }}
                                      onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#1e293b'}
                                      onMouseOut={(e) => e.currentTarget.style.backgroundColor = '#0f172a'}
                                    >
                                      <Check size={14} /> Salvar Observação
                                    </button>
                                  </div>
                                </div>

                                <div style={{ borderTop: "1px dashed #cbd5e1", paddingTop: "24px" }}>
                                  <GerenciadorAnexos anexos={anexosNovos} setAnexos={setAnexosNovos} titulo="ADICIONAR NOVOS ANEXOS A ESTA SOLICITAÇÃO" />
                                  {anexosNovos.length > 0 && (
                                    <div style={{ display: "flex", justifyContent: "flex-end", marginTop: "16px" }}>
                                      <button onClick={() => handleEnviarAnexosExtras(linha.idOriginal)} disabled={carregando} style={{ display: "flex", alignItems: "center", gap: "8px", padding: "10px 20px", backgroundColor: carregando ? "#94a3b8" : "#2563eb", color: "#fff", border: "none", borderRadius: "8px", fontWeight: "600", cursor: carregando ? "not-allowed" : "pointer" }}><Upload size={16} />{carregando ? "A salvar..." : "Salvar Novos Anexos"}</button>
                                    </div>
                                  )}
                                </div>

                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                  })}
                  {calculoVirtual.alturaInferior > 0 && (
                    <tr aria-hidden="true" className="linha-virtual-espacadora">
                      <td colSpan={9} style={{ padding: 0, border: 0, height: calculoVirtual.alturaInferior, lineHeight: 0 }}>
                        <div style={{ height: calculoVirtual.alturaInferior }} />
                      </td>
                    </tr>
                  )}
                </>
              )}
            </tbody>
          </table>
        </ScrollDuplo>

        <PaginacaoTabela 
          paginaAtual={paginaAtual}
          totalPaginas={totalPaginas}
          totalRegistrosFiltrados={totalRegistrosFiltrados}
          indexPrimeiroItem={indexPrimeiroItem}
          indexUltimoItem={indexUltimoItem}
          dadosPaginadosLength={dadosPaginados.length}
          itensPorPagina={itensPorPagina}
          opcoesItensPorPagina={[10, 25, 50, 100, 200, 500, 1000, 2000]}
          setItensPorPagina={setItensPorPagina}
          setPaginaAtual={setPaginaAtual}
          carregando={carregando || processandoWorker}
        />

      </div>

      <FiltroSolicitacoesModal
        aberto={modalFiltroAberto}
        onClose={() => setModalFiltroAberto(false)}
        dadosTabela={dadosTabela}
        filtros={filtrosAvancados}
        setFiltros={setFiltrosAvancados} 
        onLimpar={handleLimparFiltros}
      />

    </div>
  );
}
