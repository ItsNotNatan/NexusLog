import React, { useState, useEffect, useContext, useMemo, useCallback } from 'react';
import {
  Lock, FileText, Search, CheckSquare, Square, Download,
  ArrowRight, Loader2, Filter, ChevronLeft, ChevronRight, MapPin, CalendarDays, Box
} from 'lucide-react';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import { io } from 'socket.io-client';

import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import { apiFetch, urlDoServidor } from '../../../services/api';
import FiltroMesAproveitamentoModal from '../../../components/FiltroMesAproveitamentoModal/FiltroMesAproveitamentoModal';
import TabelaItensAproveitamento from '../../../components/TabelaItensAproveitamento/TabelaItensAproveitamento';
import '../TransferenciaEstoque/TransferenciaEstoque.css';
import './AproveitamentoEstoque.css';

const LIMITE_POR_PAGINA = 200;
const PAGINAS_POR_LOTE = 4;
const ITENS_POR_PAGINA = 20;

const obterNomeFilialCurto = (codigo) => {
  if (!codigo || codigo === '-') return 'N/D';
  const codLimpo = String(codigo).toUpperCase().trim();
  switch (codLimpo) {
    case 'BR02': return 'Santo André, SP';
    case 'BR04': return 'Goiana';
    case 'BR06': return 'Betim';
    case 'TODOS': return 'Todas as Filiais';
    default: return codigo;
  }
};

const obterChaveMesSaoPaulo = (valor) => {
  if (!valor) return '';
  const data = valor instanceof Date ? valor : new Date(valor);
  if (Number.isNaN(data.getTime())) return '';

  const partes = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit'
  }).formatToParts(data);

  const ano = partes.find((parte) => parte.type === 'year')?.value;
  const mes = partes.find((parte) => parte.type === 'month')?.value;
  return ano && mes ? `${ano}-${mes}` : '';
};

const obterValorValido = (...valores) => {
  for (const valor of valores) {
    if (valor !== undefined && valor !== null) {
      const texto = String(valor).trim();
      if (texto !== '' && texto !== '-' && texto !== '—' && texto.toLowerCase() !== 'null') {
        return valor;
      }
    }
  }
  return '';
};

const converterNumero = (valor) => {
  if (typeof valor === 'number') return Number.isFinite(valor) ? valor : null;
  if (valor === undefined || valor === null || String(valor).trim() === '') return null;

  let texto = String(valor).trim().replace(/[^\d,.-]/g, '');
  if (texto.includes('.') && texto.includes(',')) {
    texto = texto.replace(/\./g, '').replace(',', '.');
  } else if (texto.includes(',')) {
    texto = texto.replace(',', '.');
  }

  const numero = Number(texto);
  return Number.isFinite(numero) ? numero : null;
};


const obterPrecoConsolidado = (...valores) => {
  const candidatos = valores
    .filter((valor) => {
      if (valor === undefined || valor === null) return false;
      const texto = String(valor).trim();
      return texto !== '' && texto !== '-' && texto !== '—' && texto.toLowerCase() !== 'null';
    })
    .map(converterNumero)
    .filter((valor) => valor !== null);

  // Um zero antigo no item não deve esconder um preço válido do estoque.
  return candidatos.find((valor) => valor > 0) ?? candidatos[0] ?? null;
};

const formatarMesSelecionado = (mes) => {
  if (!mes) return 'Todo período';
  const [ano, numeroMes] = mes.split('-');
  const data = new Date(Number(ano), Number(numeroMes) - 1, 1);
  if (Number.isNaN(data.getTime())) return 'Todo período';
  return data.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
};

export default function AproveitamentoEstoque() {
  const { carregandoInicial, filiaisGlobais } = useContext(AuthContext);
  const { showAlert } = useAlert();

  const [solicitacoes, setSolicitacoes] = useState([]);
  const [estoqueGlobal, setEstoqueGlobal] = useState([]);
  const [carregando, setCarregando] = useState(true);
  const [termoBusca, setTermoBusca] = useState('');
  const [filtroOrigem, setFiltroOrigem] = useState('TODAS');
  const [selecionadosIds, setSelecionadosIds] = useState(new Set());
  const [paginaAtual, setPaginaAtual] = useState(1);
  const [modalFiltroAberto, setModalFiltroAberto] = useState(false);
  const [mesSelecionado, setMesSelecionado] = useState('');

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

  const carregarSolicitacoesPaginadas = useCallback(async () => {
    const primeiraResposta = await apiFetch(
      `/solicitacoes/listar?page=1&limit=${LIMITE_POR_PAGINA}&t=${Date.now()}`
    );

    if (!primeiraResposta?.sucesso || !Array.isArray(primeiraResposta.dados)) {
      throw new Error(primeiraResposta?.erro || 'Falha ao carregar solicitações.');
    }

    const todosOsRegistros = [...primeiraResposta.dados];
    const totalRegistros = Number(primeiraResposta.total) || todosOsRegistros.length;
    const totalPaginas = Math.ceil(totalRegistros / LIMITE_POR_PAGINA);

    // Busca o histórico em pequenos lotes para não sobrecarregar o PocketBase.
    for (let paginaInicial = 2; paginaInicial <= totalPaginas; paginaInicial += PAGINAS_POR_LOTE) {
      const paginasDoLote = Array.from(
        { length: Math.min(PAGINAS_POR_LOTE, totalPaginas - paginaInicial + 1) },
        (_, indice) => paginaInicial + indice
      );

      const respostas = await Promise.all(
        paginasDoLote.map((pagina) =>
          apiFetch(`/solicitacoes/listar?page=${pagina}&limit=${LIMITE_POR_PAGINA}&t=${Date.now()}`)
        )
      );

      respostas.forEach((resposta) => {
        if (!resposta?.sucesso || !Array.isArray(resposta.dados)) {
          throw new Error(resposta?.erro || 'Uma página do histórico não pôde ser carregada.');
        }
        todosOsRegistros.push(...resposta.dados);
      });
    }

    return todosOsRegistros;
  }, []);

  useEffect(() => {
    if (carregandoInicial) return undefined;

    let ativo = true;

    const buscarDados = async (silencioso = false) => {
      try {
        if (!silencioso) setCarregando(true);

        const [todasSolicitacoes, resultadoEstoque] = await Promise.all([
          carregarSolicitacoesPaginadas(),
          apiFetch('/estoque/listar?rastreabilidade=true')
        ]);

        if (!ativo) return;

        const operacoesAprovadas = todasSolicitacoes.filter((solicitacao) => (
          [
            'Transferencia WBS',
            'Transfer. WBS',
            'Transferência WBS'
          ].includes(String(solicitacao.tipo || '').trim())
          && ['Em Separação', 'Concluído'].includes(solicitacao.status)
          && solicitacao.pl
          && solicitacao.pl !== '-'
          && solicitacao.pl !== '—'
        ));

        setSolicitacoes(operacoesAprovadas);

        if (resultadoEstoque?.sucesso && Array.isArray(resultadoEstoque.dados)) {
          setEstoqueGlobal(resultadoEstoque.dados);
        }
      } catch (error) {
        console.error('Erro ao carregar Aproveitamento de Estoque:', error);
        if (!silencioso && ativo) {
          showAlert('Erro ao carregar dados', error.message || 'Não foi possível carregar as operações.', 'error');
        }
      } finally {
        if (!silencioso && ativo) setCarregando(false);
      }
    };

    buscarDados();

    const socket = io(urlDoServidor(), { transports: ['websocket', 'polling'] });
    socket.on('solicitacoes_atualizadas', () => buscarDados(true));
    socket.on('estoque_atualizado', () => buscarDados(true));

    return () => {
      ativo = false;
      socket.disconnect();
    };
  }, [carregandoInicial, carregarSolicitacoesPaginadas, showAlert]);

  const limparSelecao = useCallback(() => {
    setSelecionadosIds(new Set());
  }, []);

  const operacoesFiltradas = useMemo(() => {
    let filtradas = solicitacoes;

    if (mesSelecionado) {
      filtradas = filtradas.filter((sol) => (
        obterChaveMesSaoPaulo(sol.dataCriacaoISO || sol.created_at) === mesSelecionado
      ));
    }

    if (filtroOrigem !== 'TODAS') {
      filtradas = filtradas.filter((sol) => sol.filial === filtroOrigem);
    }

    if (termoBusca.trim()) {
      const termo = termoBusca.trim().toLowerCase();
      filtradas = filtradas.filter((sol) => (
        String(sol.ps || '').toLowerCase().includes(termo)
        || String(sol.pl || '').toLowerCase().includes(termo)
        || String(sol.solicitante || '').toLowerCase().includes(termo)
        || String(sol.filial || '').toLowerCase().includes(termo)
        || String(sol.wbs || '').toLowerCase().includes(termo)
      ));
    }

    return filtradas;
  }, [solicitacoes, mesSelecionado, filtroOrigem, termoBusca]);

  useEffect(() => {
    setPaginaAtual(1);
    limparSelecao();
  }, [termoBusca, filtroOrigem, mesSelecionado, limparSelecao]);

  const totalPaginas = Math.max(1, Math.ceil(operacoesFiltradas.length / ITENS_POR_PAGINA));

  useEffect(() => {
    if (paginaAtual > totalPaginas) setPaginaAtual(totalPaginas);
  }, [paginaAtual, totalPaginas]);

  const operacoesPaginadas = useMemo(() => {
    const inicio = (paginaAtual - 1) * ITENS_POR_PAGINA;
    return operacoesFiltradas.slice(inicio, inicio + ITENS_POR_PAGINA);
  }, [operacoesFiltradas, paginaAtual]);

  const toggleSelecao = (idOriginal) => {
    setSelecionadosIds((anterior) => {
      const proximo = new Set(anterior);
      if (proximo.has(idOriginal)) proximo.delete(idOriginal);
      else proximo.add(idOriginal);
      return proximo;
    });
  };

  const selecionarTodos = () => {
    setSelecionadosIds(new Set(operacoesFiltradas.map((sol) => sol.idOriginal || sol.id)));
  };

  const itensConsolidados = useMemo(() => {
    const itens = [];

    const estoquePorId = new Map(
      estoqueGlobal.map((registro) => [String(registro.id), registro])
    );

    const normalizarCodigo = (valor) =>
      String(valor ?? '').trim().toUpperCase();

    solicitacoes.forEach((sol) => {
      const idReal = sol.idOriginal || sol.id;
      if (!selecionadosIds.has(idReal) || !Array.isArray(sol.itens)) return;

      const wbsPartes = String(sol.wbs || '').split('➔');
      const wbsOrigem = wbsPartes.length > 1 ? wbsPartes[0].trim() : '-';
      const wbsDestino = wbsPartes.length > 1
        ? wbsPartes[1].trim()
        : String(sol.wbs || '-');

      sol.itens.forEach((item) => {
        const sapBusca = normalizarCodigo(obterValorValido(
          item.desenho_sap_manual,
          item.desenho_sap,
          item.desenhoSAP
        ));
        const pnBusca = normalizarCodigo(obterValorValido(
          item.part_number_manual,
          item.part_number,
          item.numPecaFabricante,
          item.pn
        ));

        // Primeiro tenta o vínculo direto salvo na solicitação.
        let itemFisico = item.estoque_id
          ? estoquePorId.get(String(item.estoque_id))
          : null;

        // Solicitações antigas podem não ter o estoque_id preenchido.
        // Nesse caso, procura pelo SAP/Part Number na filial de origem,
        // dando preferência ao WBS de origem da transferência.
        if (!itemFisico && (sapBusca || pnBusca)) {
          const correspondeMaterial = (registro) => {
            const sapEstoque = normalizarCodigo(registro.desenho_sap);
            const pnEstoque = normalizarCodigo(registro.part_number);
            return Boolean(
              (sapBusca && sapEstoque === sapBusca) ||
              (pnBusca && pnEstoque === pnBusca)
            );
          };

          const mesmaFilial = estoqueGlobal.filter((registro) =>
            String(registro.filial_id || '') === String(sol.filial || '') &&
            correspondeMaterial(registro)
          );

          const wbsOrigemNormalizada = normalizarCodigo(wbsOrigem);
          itemFisico = mesmaFilial.find((registro) =>
            wbsOrigemNormalizada &&
            normalizarCodigo(registro.wbs) === wbsOrigemNormalizada
          ) || mesmaFilial[0];

          if (!itemFisico) {
            itemFisico = estoqueGlobal.find(correspondeMaterial) || null;
          }
        }

        const preco = obterPrecoConsolidado(
          item.valor_unitario_manual,
          item.valor_unitario,
          item.poNetPrice,
          item.val,
          itemFisico?.valor_unitario
        );

        itens.push({
          ...item,
          solicitacao_id: idReal,
          solicitacao_ps: sol.ps || '-',
          solicitante: sol.solicitante || 'Não informado',
          solicitacao_pl: sol.pl || '-',
          data_criacao_ps: sol.dataCriacaoISO || sol.created_at || null,
          wbs_origem: wbsOrigem,
          wbs_destino: wbsDestino,
          filial_origem: sol.filial || '-',

          desenho_sap_manual: obterValorValido(
            item.desenho_sap_manual,
            item.desenho_sap,
            item.desenhoSAP,
            itemFisico?.desenho_sap
          ),
          part_number_manual: obterValorValido(
            item.part_number_manual,
            item.part_number,
            item.numPecaFabricante,
            item.pn,
            itemFisico?.part_number
          ),
          descricao_manual: obterValorValido(
            item.descricao_manual,
            item.descricao,
            item.materialDescription,
            item.desc,
            itemFisico?.descricao
          ),
          referencia: obterValorValido(item.referencia, itemFisico?.referencia),
          fornecedor: obterValorValido(item.fornecedor, itemFisico?.fornecedor),
          nf_entrada: obterValorValido(
            item.nf_entrada,
            item.nfEntrada,
            itemFisico?.nf_entrada
          ),
          nome_projeto: obterValorValido(item.nome_projeto, itemFisico?.nome_projeto),
          emissao_nf: obterValorValido(item.emissao_nf, itemFisico?.emissao_nf),
          receb_nf: obterValorValido(item.receb_nf, itemFisico?.receb_nf),
          documento_compras: obterValorValido(
            item.documento_compras,
            itemFisico?.documento_compras
          ),
          valor_unitario_manual: preco,
          centro: obterValorValido(item.centro, itemFisico?.centro),
          deposito: obterValorValido(item.deposito, itemFisico?.deposito),
          unidade_medida_manual: obterValorValido(
            item.unidade_medida_manual,
            item.unidade_medida,
            item.unidadeMedida,
            itemFisico?.unidade_medida
          ) || 'Unid'
        });
      });
    });

    return itens;
  }, [solicitacoes, selecionadosIds, estoqueGlobal]);

  const exportarExcel = async () => {
    if (itensConsolidados.length === 0) {
      showAlert('Nenhum item selecionado', 'Selecione ao menos uma operação antes de exportar.', 'warning');
      return;
    }

    try {
      const workbook = new ExcelJS.Workbook();

      // =============================================================
      // ABA 1: DETALHAMENTO DOS MATERIAIS
      // =============================================================
      const worksheet = workbook.addWorksheet('Aproveitamento de Estoque');

      worksheet.columns = [
        { header: 'NUM SAP | DESENHO', key: 'sap', width: 20 },
        { header: 'REFERÊNCIA', key: 'ref', width: 20 },
        { header: 'DESCRIÇÃO', key: 'desc', width: 40 },
        { header: 'FABRICANTE / PART NUMBER', key: 'pn', width: 25 },
        { header: 'QTDE', key: 'qtd', width: 12 },
        { header: 'UNID. MEDIDA', key: 'unid', width: 15 },
        { header: 'NUM DA NOTA FISCAL', key: 'nf', width: 20 },
        { header: 'FORNECEDOR / REGISTRO', key: 'fornecedor', width: 25 },
        { header: 'CENTRO DE CUSTO - WBS', key: 'wbs', width: 25 },
        { header: 'NOME CENTRO DE CUSTO / PROJETO', key: 'projeto', width: 35 },
        { header: 'EMISSÃO NF', key: 'emi', width: 15 },
        { header: 'RECEB. NF', key: 'rec', width: 15 },
        { header: 'Nº PEDIDO DE COMPRA / CPV', key: 'doc', width: 25 },
        { header: 'PREÇO UNITÁRIO', key: 'preco', width: 18 },
        { header: 'FILIAL', key: 'filial', width: 15 },
        { header: 'DEPÓSITO', key: 'dep', width: 15 },
        { header: 'ALOCAÇÃO', key: 'aloc', width: 28 },
        { header: 'QUEM PEDIU', key: 'solicitante', width: 28 },
        { header: 'Nº PS', key: 'ps', width: 24 }
      ];

      const configurarCabecalho = (sheet) => {
        sheet.getRow(1).eachCell((cell) => {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF2563EB' } };
          cell.font = { color: { argb: 'FFFFFFFF' }, bold: true };
          cell.alignment = { vertical: 'middle', horizontal: 'center' };
          cell.border = {
            top: { style: 'thin' }, left: { style: 'thin' },
            bottom: { style: 'thin' }, right: { style: 'thin' }
          };
        });
        sheet.getRow(1).height = 25;
        sheet.views = [{ state: 'frozen', ySplit: 1 }];
      };

      itensConsolidados.forEach((item) => {
        const wbsFinal = item.wbs_destino && item.wbs_destino !== '-'
          ? item.wbs_destino
          : (item.wbs_element || '-');

        const quantidade = converterNumero(item.quantidade_solicitada);
        const linha = worksheet.addRow({
          sap: item.desenho_sap_manual || '-',
          ref: item.referencia || '-',
          desc: item.descricao_manual || '-',
          pn: item.part_number_manual || '-',
          qtd: quantidade !== null && quantidade > 0 ? quantidade : 1,
          unid: item.unidade_medida_manual || 'Unid',
          nf: item.nf_entrada || '-',
          fornecedor: item.fornecedor || '-',
          wbs: wbsFinal,
          projeto: item.nome_projeto || '-',
          emi: item.emissao_nf || '-',
          rec: item.receb_nf || '-',
          doc: item.documento_compras || '-',
          preco: converterNumero(item.valor_unitario_manual) ?? '',
          filial: item.centro || item.filial_origem || '-',
          dep: item.deposito || '20',
          aloc: `[TR] De: ${item.wbs_origem} (${item.solicitacao_ps})`,
          solicitante: item.solicitante || 'Não informado',
          ps: item.solicitacao_ps || '-'
        });

        linha.getCell('preco').numFmt = '"R$" #,##0.00';
      });

      configurarCabecalho(worksheet);
      worksheet.autoFilter = {
        from: 'A1',
        to: `${worksheet.getColumn(19).letter}1`
      };

      // =============================================================
      // ABA 2: VALOR TOTAL DE CADA SAÍDA (AGRUPADO POR PS)
      // =============================================================
      const resumoWorksheet = workbook.addWorksheet('Total por Saída');

      resumoWorksheet.columns = [
        { header: 'Nº PS', key: 'ps', width: 24 },
        { header: 'SOLICITANTE', key: 'solicitante', width: 30 },
        { header: 'FILIAL DE ORIGEM', key: 'filial', width: 20 },
        { header: 'WBS DE ORIGEM', key: 'wbs_origem', width: 25 },
        { header: 'WBS DE DESTINO', key: 'wbs_destino', width: 25 },
        { header: 'DATA DA SOLICITAÇÃO', key: 'data', width: 22 },
        { header: 'QUANTIDADE DE ITENS', key: 'quantidade_itens', width: 20 },
        { header: 'ITENS SEM PREÇO', key: 'itens_sem_preco', width: 18 },
        { header: 'VALOR TOTAL DA SAÍDA', key: 'total', width: 24 },
        { header: 'OBSERVAÇÃO', key: 'observacao', width: 48 }
      ];

      const saidasPorChave = new Map();

      itensConsolidados.forEach((item, indice) => {
        const numeroPS = String(item.solicitacao_ps || '').trim();
        // Se não houver PS, usa o ID interno para não misturar saídas diferentes.
        const chave = numeroPS && numeroPS !== '-'
          ? `PS:${numeroPS}`
          : `ID:${item.solicitacao_id || indice}`;

        if (!saidasPorChave.has(chave)) {
          saidasPorChave.set(chave, {
            ps: numeroPS && numeroPS !== '-' ? numeroPS : 'PS não informada',
            solicitante: item.solicitante || 'Não informado',
            filial: item.filial_origem || '-',
            wbs_origem: item.wbs_origem || '-',
            wbs_destino: item.wbs_destino || '-',
            data: item.data_criacao_ps || null,
            quantidade_itens: 0,
            itens_sem_preco: 0,
            total: 0
          });
        }

        const saida = saidasPorChave.get(chave);
        saida.quantidade_itens += 1;

        const quantidadeInformada = converterNumero(item.quantidade_solicitada);
        const quantidade = quantidadeInformada !== null && quantidadeInformada > 0
          ? quantidadeInformada
          : 1;
        const preco = converterNumero(item.valor_unitario_manual);

        if (preco === null) {
          saida.itens_sem_preco += 1;
        } else {
          saida.total += quantidade * preco;
        }
      });

      let totalGeral = 0;
      let totalItens = 0;
      let totalItensSemPreco = 0;

      saidasPorChave.forEach((saida) => {
        const data = saida.data ? new Date(saida.data) : null;
        const dataFormatada = data && !Number.isNaN(data.getTime())
          ? data.toLocaleString('pt-BR')
          : '-';

        resumoWorksheet.addRow({
          ps: saida.ps,
          solicitante: saida.solicitante,
          filial: saida.filial,
          wbs_origem: saida.wbs_origem,
          wbs_destino: saida.wbs_destino,
          data: dataFormatada,
          quantidade_itens: saida.quantidade_itens,
          itens_sem_preco: saida.itens_sem_preco,
          total: saida.total,
          observacao: saida.itens_sem_preco > 0
            ? 'Total parcial: existem itens sem preço unitário informado.'
            : 'Total calculado com todos os itens.'
        });

        totalGeral += saida.total;
        totalItens += saida.quantidade_itens;
        totalItensSemPreco += saida.itens_sem_preco;
      });

      const linhaTotal = resumoWorksheet.addRow({
        ps: 'TOTAL GERAL',
        quantidade_itens: totalItens,
        itens_sem_preco: totalItensSemPreco,
        total: totalGeral,
        observacao: totalItensSemPreco > 0
          ? 'O total geral é parcial porque existem itens sem preço.'
          : 'Total de todas as saídas selecionadas.'
      });
      linhaTotal.font = { bold: true };
      linhaTotal.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEFF6FF' } };

      configurarCabecalho(resumoWorksheet);
      resumoWorksheet.autoFilter = {
        from: 'A1',
        to: `${resumoWorksheet.getColumn(10).letter}1`
      };

      resumoWorksheet.eachRow((linha, numeroLinha) => {
        if (numeroLinha > 1) {
          linha.getCell(9).numFmt = '"R$" #,##0.00';
          linha.alignment = { vertical: 'middle' };
        }
      });

      const buffer = await workbook.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      });
      saveAs(blob, `Aproveitamento_Estoque_${new Date().toISOString().slice(0, 10)}.xlsx`);

      showAlert('Sucesso!', 'Excel gerado com os materiais detalhados e o total de cada saída na segunda aba.', 'success');
      limparSelecao();
    } catch (error) {
      console.error('Erro ao gerar Excel do Aproveitamento de Estoque:', error);
      showAlert('Erro', 'Ocorreu um problema ao gerar o ficheiro Excel.', 'error');
    }
  };

  const mesExibido = formatarMesSelecionado(mesSelecionado);

  return (
    <div className="transf-estoque-wrapper aproveitamento-wrapper">
      <header className="transf-estoque-cabecalho">
        <div>
          <h1>Aproveitamento de Estoque</h1>
          <p>Consulte operações aprovadas, confira os preços e identifique quem solicitou cada material.</p>
        </div>
        <div className="badge-exclusivo">
          <Lock size={14} /> Exclusivo ADM
        </div>
      </header>

      <div className="transf-banner-info">
        <FileText size={24} className="transf-banner-icone" />
        <div className="transf-banner-conteudo">
          <h3>Como funciona o aproveitamento?</h3>
          <ol>
            <li>Selecione à esquerda as operações aprovadas que deseja consultar.</li>
            <li>Confira à direita os materiais, quantidades, preços, solicitantes e números das PS.</li>
            <li>Use o filtro mensal para restringir as operações pela data de criação da PS.</li>
            <li>Exporte os itens consolidados em Excel, mantendo a identificação da solicitação de origem.</li>
          </ol>
        </div>
      </div>

      <div className="transf-grid-colunas">
        <div className="transf-cartao" style={{ display: 'flex', flexDirection: 'column' }}>
          <div className="transf-cartao-header">
            <h3 className="transf-cartao-titulo">Operações Aprovadas</h3>
            <span className="badge-contagem-simples">{operacoesFiltradas.length} registro(s)</span>
          </div>

          <div className="transf-controles">
            <div className="aprov-filtro-topo">
              <div className="aprov-filiais" aria-label="Filtrar por filial de origem">
                <MapPin size={16} color="#64748b" />
                {listaDeFiliais.map((filial) => (
                  <button
                    key={filial.id}
                    type="button"
                    onClick={() => setFiltroOrigem(filial.id)}
                    className={`aprov-chip ${filtroOrigem === filial.id ? 'ativo' : ''}`}
                  >
                    {filial.id === 'TODAS' ? 'Todas as Filiais' : filial.id}
                  </button>
                ))}
              </div>

              <button
                type="button"
                className={`aprov-btn-mes ${mesSelecionado ? 'com-filtro' : ''}`}
                onClick={() => setModalFiltroAberto(true)}
                title="Filtrar operações pelo mês de criação da PS"
              >
                <CalendarDays size={16} />
                <span>{mesSelecionado ? mesExibido : 'Filtrar mês'}</span>
                <Filter size={15} />
              </button>
            </div>

            <div className="aprov-pesquisa-linha">
              <div className="transf-pesquisa-wrapper" style={{ flex: 1, margin: 0, position: 'relative' }}>
                <Search size={16} className="icone-busca" />
                <input
                  type="text"
                  placeholder="Buscar PS, PL, solicitante, filial..."
                  value={termoBusca}
                  onChange={(e) => setTermoBusca(e.target.value)}
                />
              </div>
              {mesSelecionado && (
                <button
                  type="button"
                  className="aprov-limpar-mes"
                  onClick={() => setMesSelecionado('')}
                >
                  Limpar mês
                </button>
              )}
            </div>

            <div className="transf-acoes-selecao">
              <button
                type="button"
                className="btn-selecao"
                onClick={selecionarTodos}
                disabled={operacoesFiltradas.length === 0}
              >
                <CheckSquare size={16} /> Selecionar todos
              </button>
              <button
                type="button"
                className={`btn-selecao ${selecionadosIds.size === 0 ? 'inativo' : ''}`}
                onClick={limparSelecao}
                disabled={selecionadosIds.size === 0}
              >
                <Square size={16} /> Limpar seleção
              </button>
            </div>
          </div>

          <div className="transf-lista-scroll" style={{ flex: 1 }}>
            {carregando ? (
              <div className="aprov-estado-carregando">
                <Loader2 size={24} className="animate-spin" />
                <span>Carregando operações...</span>
              </div>
            ) : operacoesFiltradas.length === 0 ? (
              <div className="aprov-estado-vazio">
                <Box size={36} strokeWidth={1.5} />
                <p>Nenhuma operação aprovada encontrada para os filtros selecionados.</p>
              </div>
            ) : (
              operacoesPaginadas.map((sol) => {
                const idReal = sol.idOriginal || sol.id;
                const selecionada = selecionadosIds.has(idReal);
                const filialOrigem = sol.filial || 'N/D';
                const destinoVisivel = String(sol.wbs || '').includes('➔')
                  ? sol.wbs.split('➔')[1]?.trim()
                  : (sol.wbs || '-');

                return (
                  <div
                    key={idReal}
                    className={`transf-item ${selecionada ? 'selecionado' : ''}`}
                    role="button"
                    tabIndex={0}
                    onClick={() => toggleSelecao(idReal)}
                    onKeyDown={(evento) => {
                      if (evento.key === 'Enter' || evento.key === ' ') {
                        evento.preventDefault();
                        toggleSelecao(idReal);
                      }
                    }}
                  >
                    <div className="transf-checkbox-container">
                      <input
                        type="checkbox"
                        className="transf-checkbox-custom"
                        checked={selecionada}
                        onChange={() => toggleSelecao(idReal)}
                        onClick={(evento) => evento.stopPropagation()}
                        aria-label={`Selecionar ${sol.ps || 'solicitação'}`}
                      />
                    </div>
                    <div className="transf-item-info">
                      <div className="transf-linha-id">
                        {sol.ps || 'PS não identificada'}
                        {sol.pl && sol.pl !== '-' && (
                          <span className="badge-bs">{String(sol.pl).replace('PL #', 'BS ')}</span>
                        )}
                      </div>
                      <div className="transf-nome">{String(sol.solicitante || 'Não informado').toUpperCase()}</div>
                      <div className="transf-rota">
                        {filialOrigem} — {obterNomeFilialCurto(filialOrigem)}
                        <ArrowRight size={12} />
                        {destinoVisivel}
                      </div>
                      <div className="transf-linha-badges">
                        <span className="badge-item-count">{sol.itens?.length || 0} item(ns)</span>
                        <span
                          className="badge-status-concluido"
                          style={{ backgroundColor: '#ecfdf5', color: '#10b981', border: '1px solid #a7f3d0', padding: '2px 8px', borderRadius: '4px', fontSize: '0.70rem', fontWeight: '600' }}
                        >
                          {sol.status}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>

          {totalPaginas > 1 && (
            <div className="aprov-paginacao">
              <span> Página <strong>{paginaAtual}</strong> de <strong>{totalPaginas}</strong> </span>
              <div>
                <button
                  type="button"
                  onClick={() => setPaginaAtual((anterior) => Math.max(anterior - 1, 1))}
                  disabled={paginaAtual === 1}
                >
                  <ChevronLeft size={14} /> Anterior
                </button>
                <button
                  type="button"
                  onClick={() => setPaginaAtual((anterior) => Math.min(anterior + 1, totalPaginas))}
                  disabled={paginaAtual === totalPaginas}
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
              <span className="badge-contagem-simples">{itensConsolidados.length} item(ns)</span>
            </h3>
            <button
              type="button"
              className="btn-exportar"
              onClick={exportarExcel}
              disabled={itensConsolidados.length === 0}
            >
              <Download size={16} /> Exportar Excel
            </button>
          </div>

          <TabelaItensAproveitamento itens={itensConsolidados} />
        </div>
      </div>

      <FiltroMesAproveitamentoModal
        aberto={modalFiltroAberto}
        mesSelecionado={mesSelecionado}
        onClose={() => setModalFiltroAberto(false)}
        onAplicar={(novoMes) => {
          setMesSelecionado(novoMes);
          setModalFiltroAberto(false);
        }}
      />
    </div>
  );
}
