import React, { useContext, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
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
import { AuthContext } from '../../../contexts/AuthContext';
import { useAlert } from '../../../contexts/AlertContext';
import { apiFetch } from '../../../services/api';

const ITENS_POR_PAGINA = 25;
const TERMOS_CABECALHO = [
  'NUM SAP', 'REFERENCIA', 'DESCRICAO', 'PART NUMBER', 'CENTRO DE CUSTO', 'WBS'
];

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


const normalizarChave = (valor) => {
  const texto = normalizarTexto(valor).replace(/\s+/g, ' ');
  return ['', '-', '—', '--', 'N/A', 'NA', 'N/D'].includes(texto) ? '' : texto;
};

const encontrarIndiceColuna = (cabecalhos, aliases) => {
  const termos = aliases.map(normalizarTexto);
  return cabecalhos.findIndex((cabecalho) => {
    const titulo = normalizarTexto(cabecalho);
    return termos.some((termo) => titulo === termo || titulo.includes(termo));
  });
};

const valorDaColuna = (linha, indice) => (
  indice >= 0 ? normalizarChave(linha.valores[indice]) : ''
);

const valorDoEstoque = (item, campo) => {
  if (campo === 'fabricante') return item.fabricante || item.fabricante_manual || '';
  return item[campo] ?? '';
};

/**
 * Relaciona cada linha marcada no Excel a um único registro real do estoque.
 * A quantidade transferida é sempre o saldo livre atual do registro, nunca
 * a quantidade antiga que eventualmente esteja impressa no Excel.
 */
const prepararItensTransferencia = ({
  linhas,
  linhasSelecionadas,
  cabecalhos,
  estoque,
  wbsDestino,
  filialAtual,
  filiaisGlobais,
}) => {
  const colunas = {
    sap: encontrarIndiceColuna(cabecalhos, ['NUM SAP', 'DESENHO SAP', 'SAP']),
    partNumber: encontrarIndiceColuna(cabecalhos, ['PART NUMBER', 'NUMERO DA PECA', 'Nº PECA', 'PECA']),
    referencia: encontrarIndiceColuna(cabecalhos, ['REFERENCIA', 'REFERENCE']),
    descricao: encontrarIndiceColuna(cabecalhos, ['DESCRICAO', 'DESCRIPTION']),
    fabricante: encontrarIndiceColuna(cabecalhos, ['FABRICANTE', 'MANUFACTURER']),
    wbs: encontrarIndiceColuna(cabecalhos, ['CENTRO DE CUSTO - WBS', 'CENTRO DE CUSTO WBS', 'WBS ELEMENT', 'ELEMENTO PEP', 'WBS']),
    nf: encontrarIndiceColuna(cabecalhos, ['NUM DA NOTA FISCAL', 'NUMERO DA NOTA FISCAL', 'NF DE ENTRADA', 'NOTA FISCAL']),
    fornecedor: encontrarIndiceColuna(cabecalhos, ['FORNECEDOR']),
    pedido: encontrarIndiceColuna(cabecalhos, ['PEDIDO DE COMPRA', 'NUMERO DO PEDIDO', 'DOCUMENTO DE COMPRAS', 'CPV']),
    projeto: encontrarIndiceColuna(cabecalhos, ['NOME CENTRO DE CUSTO', 'NOME DO PROJETO', 'PROJETO']),
    deposito: encontrarIndiceColuna(cabecalhos, ['DEPOSITO']),
    alocacao: encontrarIndiceColuna(cabecalhos, ['ALOCACAO']),
    filial: encontrarIndiceColuna(cabecalhos, ['FILIAL']),
  };

  if (colunas.wbs < 0) {
    throw new Error('A planilha não possui uma coluna de WBS de origem reconhecível.');
  }

  const selecionadas = linhas.filter((linha) => linhasSelecionadas.has(linha.id));
  const itens = [];
  const erros = [];
  const idsUtilizados = new Set();
  const destinoNormalizado = normalizarChave(wbsDestino);
  const filialNormalizada = normalizarChave(filialAtual);

  if (!destinoNormalizado) {
    throw new Error('Informe uma WBS de destino válida.');
  }

  for (const linha of selecionadas) {
    const dadosLinha = {
      sap: valorDaColuna(linha, colunas.sap),
      partNumber: valorDaColuna(linha, colunas.partNumber),
      referencia: valorDaColuna(linha, colunas.referencia),
      descricao: valorDaColuna(linha, colunas.descricao),
      fabricante: valorDaColuna(linha, colunas.fabricante),
      wbs: valorDaColuna(linha, colunas.wbs),
      nf: valorDaColuna(linha, colunas.nf),
      fornecedor: valorDaColuna(linha, colunas.fornecedor),
      pedido: valorDaColuna(linha, colunas.pedido),
      projeto: valorDaColuna(linha, colunas.projeto),
      deposito: valorDaColuna(linha, colunas.deposito),
      alocacao: valorDaColuna(linha, colunas.alocacao),
      filial: valorDaColuna(linha, colunas.filial),
    };

    const identificador = dadosLinha.sap || dadosLinha.partNumber || dadosLinha.referencia || dadosLinha.descricao || 'material sem identificação';
    const referenciaLinha = `Linha ${linha.numeroLinhaExcel} (${identificador})`;

    if (!dadosLinha.wbs) {
      erros.push(`${referenciaLinha}: WBS de origem vazia.`);
      continue;
    }

    if (dadosLinha.filial) {
      const filialEncontrada = (filiaisGlobais || []).find((filial) => {
        const id = normalizarChave(filial.id);
        const nome = normalizarChave(filial.nome);
        return dadosLinha.filial === id || dadosLinha.filial === nome || (id && dadosLinha.filial.startsWith(`${id} `));
      });

      if (filialEncontrada && String(filialEncontrada.id) !== String(filialAtual)) {
        erros.push(`${referenciaLinha}: a planilha pertence à filial ${filialEncontrada.id}, mas a filial ativa é ${filialAtual}.`);
        continue;
      }

      if (!filialEncontrada && filialNormalizada && !dadosLinha.filial.includes(filialNormalizada)) {
        erros.push(`${referenciaLinha}: a filial indicada na planilha não corresponde à filial ativa ${filialAtual}.`);
        continue;
      }
    }

    const possuiIdentificador = Boolean(dadosLinha.sap || dadosLinha.partNumber || dadosLinha.referencia);
    if (!possuiIdentificador && !(dadosLinha.descricao && dadosLinha.fabricante)) {
      erros.push(`${referenciaLinha}: faltam SAP, Part Number ou Referência para localizar o material com segurança.`);
      continue;
    }

    let candidatos = (estoque || []).filter((item) => (
      normalizarChave(item.wbs) === dadosLinha.wbs
    ));

    if (dadosLinha.sap) {
      candidatos = candidatos.filter((item) => normalizarChave(item.desenho_sap) === dadosLinha.sap);
    }
    if (dadosLinha.partNumber) {
      candidatos = candidatos.filter((item) => normalizarChave(item.part_number) === dadosLinha.partNumber);
    }
    if (dadosLinha.referencia) {
      candidatos = candidatos.filter((item) => normalizarChave(item.referencia) === dadosLinha.referencia);
    }

    if (!possuiIdentificador) {
      candidatos = candidatos.filter((item) => (
        normalizarChave(item.descricao) === dadosLinha.descricao
        && normalizarChave(valorDoEstoque(item, 'fabricante')) === dadosLinha.fabricante
      ));
    }

    // Os campos abaixo servem para desempatar linhas com o mesmo SAP/WBS.
    // Um campo complementar só restringe o resultado quando encontra uma
    // correspondência; divergências isoladas não substituem a chave principal.
    const desempates = [
      ['descricao', 'descricao'],
      ['fabricante', 'fabricante'],
      ['nf', 'nf_entrada'],
      ['fornecedor', 'fornecedor'],
      ['pedido', 'documento_compras'],
      ['projeto', 'nome_projeto'],
      ['deposito', 'deposito'],
      ['alocacao', 'alocacao'],
    ];

    for (const [campoPlanilha, campoEstoque] of desempates) {
      const valor = dadosLinha[campoPlanilha];
      if (!valor || candidatos.length <= 1) continue;
      const correspondentes = candidatos.filter((item) => (
        normalizarChave(valorDoEstoque(item, campoEstoque)) === valor
      ));
      if (correspondentes.length > 0) candidatos = correspondentes;
    }

    if (candidatos.length === 0) {
      erros.push(`${referenciaLinha}: não foi encontrado um registro correspondente na filial ${filialAtual}, WBS ${dadosLinha.wbs}.`);
      continue;
    }

    if (candidatos.length > 1) {
      erros.push(`${referenciaLinha}: existem ${candidatos.length} registros possíveis; a linha é ambígua e não será transferida.`);
      continue;
    }

    const itemEstoque = candidatos[0];
    if (itemEstoque.is_transferencia || itemEstoque.isTransferencia) {
      erros.push(`${referenciaLinha}: este registro veio de uma Transferência WBS convencional e não pode ser transferido novamente por este fluxo.`);
      continue;
    }

    if (idsUtilizados.has(String(itemEstoque.id))) {
      erros.push(`${referenciaLinha}: o mesmo registro de estoque já foi associado a outra linha selecionada.`);
      continue;
    }

    if (normalizarChave(itemEstoque.wbs) === destinoNormalizado) {
      erros.push(`${referenciaLinha}: a WBS de destino é igual à WBS de origem.`);
      continue;
    }

    const quantidadeDisponivel = Number(itemEstoque.quantidade_disponivel || 0);
    const quantidadeReservada = Number(itemEstoque.quantidade_reservada || 0);
    const saldoLivre = Math.max(0, quantidadeDisponivel - quantidadeReservada);

    if (!Number.isFinite(saldoLivre) || saldoLivre <= 0) {
      erros.push(`${referenciaLinha}: não possui saldo livre para transferência (disponível ${quantidadeDisponivel}, reservado ${quantidadeReservada}).`);
      continue;
    }

    idsUtilizados.add(String(itemEstoque.id));
    itens.push({ ...itemEstoque, qtdTransferencia: saldoLivre, numeroLinhaExcel: linha.numeroLinhaExcel });
  }

  return { itens, erros };
};

export default function TransferenciaWBSLote() {
  const { estoqueAtual, usuario, filiaisGlobais } = useContext(AuthContext);
  const { showAlert } = useAlert();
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
  const [carregandoEstoque, setCarregandoEstoque] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [itensRevisados, setItensRevisados] = useState([]);
  const [modalRevisaoAberto, setModalRevisaoAberto] = useState(false);

  const linhasFiltradas = useMemo(() => {
    const termo = normalizarTexto(termoBusca);
    if (!termo) return linhas;

    return linhas.filter((linha) => (
      linha.valores.some((valor) => normalizarTexto(valor).includes(termo))
      || String(linha.numeroLinhaExcel).includes(termo)
    ));
  }, [linhas, termoBusca]);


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

  const podeRevisar = linhasSelecionadas.size > 0
    && wbsDestino.trim() !== ''
    && estoqueAtual
    && estoqueAtual !== 'TODOS'
    && !carregandoEstoque
    && !isSubmitting;

  const buscarEstoqueAtual = async () => {
    const resposta = await apiFetch(
      `/estoque/listar?filial=${encodeURIComponent(estoqueAtual)}&rastreabilidade=true`
    );

    if (!resposta?.sucesso || !Array.isArray(resposta.dados)) {
      throw new Error(resposta?.erro || 'Não foi possível consultar o estoque atual da filial.');
    }

    return resposta.dados;
  };

  const validarLote = (estoque) => prepararItensTransferencia({
    linhas,
    linhasSelecionadas,
    cabecalhos,
    estoque,
    wbsDestino: wbsDestino.trim(),
    filialAtual: estoqueAtual,
    filiaisGlobais,
  });

  const exibirErrosDoLote = (erros) => {
    const detalhes = erros.slice(0, 8).join('\n');
    const complemento = erros.length > 8 ? `\n... e mais ${erros.length - 8} problema(s).` : '';
    showAlert(
      'Não foi possível validar o lote',
      `${erros.length} linha(s) precisam ser corrigidas. Nenhuma solicitação foi criada.\n\n${detalhes}${complemento}`,
      'error'
    );
  };

  const handleRevisarLote = async () => {
    if (!estoqueAtual || estoqueAtual === 'TODOS') {
      showAlert('Filial de origem', 'Selecione uma filial específica no topo do NexusLog antes de continuar.', 'warning');
      return;
    }
    if (!normalizarChave(wbsDestino)) {
      showAlert('WBS obrigatória', 'Informe uma WBS de destino válida.', 'warning');
      return;
    }
    if (linhasSelecionadas.size === 0) {
      showAlert('Nenhum material selecionado', 'Selecione ao menos uma linha da planilha.', 'warning');
      return;
    }

    setCarregandoEstoque(true);
    try {
      const estoque = await buscarEstoqueAtual();
      const resultado = validarLote(estoque);
      if (resultado.erros.length > 0) {
        exibirErrosDoLote(resultado.erros);
        return;
      }

      setItensRevisados(resultado.itens);
      setModalRevisaoAberto(true);
    } catch (error) {
      showAlert('Falha ao consultar o estoque', error.message || 'Não foi possível validar os materiais selecionados.', 'error');
    } finally {
      setCarregandoEstoque(false);
    }
  };

  const handleConfirmarTransferencia = async () => {
    if (isSubmitting) return;
    if (!estoqueAtual || estoqueAtual === 'TODOS') {
      showAlert('Filial de origem', 'Selecione uma filial específica antes de enviar.', 'warning');
      return;
    }

    setIsSubmitting(true);
    try {
      // Consulta novamente para não enviar quantidades calculadas a partir de
      // um saldo antigo. O servidor também valida o saldo antes de gravar a PS.
      const estoque = await buscarEstoqueAtual();
      const resultado = validarLote(estoque);

      if (resultado.erros.length > 0) {
        setModalRevisaoAberto(false);
        setItensRevisados([]);
        exibirErrosDoLote(resultado.erros);
        return;
      }

      const nomeSolicitante = usuario?.nome_completo
        || usuario?.nome
        || usuario?.email
        || 'Logística';

      const payload = {
        solicitante: {
          nome: nomeSolicitante,
          wbs: wbsDestino.trim(),
          wbs_destino: wbsDestino.trim(),
          destino: projetoDestino.trim(),
          filial_origem: estoqueAtual,
          observacoes: `[TRANSFERENCIA_WBS_LOTE] Transferência WBS em lote. Arquivo: ${arquivoNome}; Aba: ${abaSelecionada}; Linhas selecionadas: ${linhasSelecionadas.size}.`,
        },
        itens: resultado.itens.map((item) => ({
          estoque_id: item.id,
          desenho_sap: item.desenho_sap || null,
          part_number: item.part_number || null,
          fabricante: item.fabricante || item.fabricante_manual || null,
          materialDescription: item.descricao || null,
          qtd: item.qtdTransferencia,
          wbsOrigem: item.wbs || null,
          alocacao: item.alocacao || null,
          referencia: item.referencia || null,
          unidade_medida: item.unidade_medida || null,
          fornecedor: item.fornecedor || null,
          nf_entrada: item.nf_entrada || null,
          documento_compras: item.documento_compras || null,
          valor_unitario: item.valor_unitario ?? null,
          centro: item.centro || null,
          deposito: item.deposito || null,
        })),
      };

      const resposta = await apiFetch('/solicitacoes/transferencia', {
        method: 'POST',
        body: JSON.stringify(payload),
      });

      if (!resposta?.sucesso && !resposta?.ps) {
        throw new Error(resposta?.erro || 'O servidor não confirmou a criação da solicitação.');
      }

      const ps = resposta.ps || resposta.dados?.ps || 'gerada';
      setModalRevisaoAberto(false);
      setItensRevisados([]);
      setLinhasSelecionadas(new Set());
      showAlert(
        'Solicitação criada',
        `A transferência em lote foi registrada para aprovação da logística. PS: ${ps}. O estoque será movimentado somente após a aprovação.`,
        'success'
      );
    } catch (error) {
      showAlert('Falha ao criar a transferência', error.message || 'Não foi possível enviar a solicitação ao servidor.', 'error');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="transf-estoque-wrapper wbs-lote-page">
      <header className="transf-estoque-cabecalho wbs-lote-header">
        <div>
          <h1>Transferência de WBS em Lote</h1>
          <p>Selecione os materiais da planilha de estoque e informe a WBS do novo projeto.</p>
        </div>
        <span className="badge-exclusivo wbs-lote-status"><Info size={15} /> Transferência em lote</span>
      </header>

      <div className="wbs-lote-aviso">
        <Info size={19} />
        <div>
          <strong>Preparação do lote</strong>
          <p>O Excel identifica os materiais. O NexusLog confere os registros e o saldo livre atual da filial; a movimentação ocorre somente após a aprovação da solicitação pela logística.</p>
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
            <input
              id="wbs-lote-destino"
              type="text"
              value={wbsDestino}
              onChange={(evento) => setWbsDestino(evento.target.value)}
              placeholder="Digite a WBS de destino"
              maxLength={120}
              disabled={isSubmitting}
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
          onClick={handleRevisarLote}
        >
          {carregandoEstoque ? 'Conferindo saldo...' : 'Revisar lote'} <ArrowLeftRight size={17} />
        </button>
      </div>

      {modalRevisaoAberto && (
        <div className="wbs-lote-modal-backdrop" role="presentation" onMouseDown={(evento) => {
          if (!isSubmitting && evento.target === evento.currentTarget) setModalRevisaoAberto(false);
        }}>
          <div className="wbs-lote-modal" role="dialog" aria-modal="true" aria-labelledby="wbs-lote-modal-title">
            <div className="wbs-lote-modal-header">
              <div className="wbs-lote-modal-icon"><Check size={20} /></div>
              <button type="button" onClick={() => !isSubmitting && setModalRevisaoAberto(false)} aria-label="Fechar revisão" disabled={isSubmitting}><X size={20} /></button>
            </div>
            <h2 id="wbs-lote-modal-title">Revisão do lote</h2>
            <p>Confira os dados antes de criar a solicitação de transferência.</p>
            <div className="wbs-lote-review-details">
              <div><span>Arquivo</span><strong>{arquivoNome || '—'}</strong></div>
              <div><span>Aba</span><strong>{abaSelecionada || '—'}</strong></div>
              <div><span>Materiais selecionados</span><strong>{linhasSelecionadas.size.toLocaleString('pt-BR')}</strong></div>
              <div><span>Materiais vinculados ao estoque</span><strong>{itensRevisados.length.toLocaleString('pt-BR')}</strong></div>
              <div><span>Filial de origem</span><strong>{estoqueAtual}</strong></div>
              <div><span>WBS de destino</span><strong>{wbsDestino || '—'}</strong></div>
              <div><span>Projeto de destino</span><strong>{projetoDestino || 'Não informado'}</strong></div>
            </div>
            <div className="wbs-lote-modal-note">
              <Info size={18} />
              <span>Será criada uma PS pendente para aprovação. O lote considera o saldo livre atual de cada material, descontando reservas existentes. Nenhum saldo será movimentado até a aprovação da logística.</span>
            </div>
            <button type="button" className="wbs-lote-modal-close" onClick={handleConfirmarTransferencia} disabled={isSubmitting}>
              {isSubmitting ? 'Enviando solicitação...' : 'Confirmar e enviar para aprovação'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}


