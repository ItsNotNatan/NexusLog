import React, { useEffect, useMemo, useState } from 'react';
import {
  Truck,
  Search,
  RefreshCw,
  ChevronLeft,
  ChevronRight,
  FileText,
  Download,
  X,
  CheckCircle2,
  Loader2,
  MapPin,
  UserRound,
  Package,
} from 'lucide-react';
import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';
import { apiFetch } from '../../../services/api';
import './RelatorioEmbarque.css';

const ITENS_POR_PAGINA = 50;

function obterPdfMake() {
  const instancia = pdfMake?.default || pdfMake;
  const vfs = pdfFonts?.pdfMake?.vfs || pdfFonts?.vfs || pdfFonts?.default?.pdfMake?.vfs;
  if (vfs && instancia) instancia.vfs = vfs;
  return instancia;
}

function textoSeguro(valor, fallback = '-') {
  if (valor === null || valor === undefined) return fallback;
  const texto = String(valor).trim();
  return texto ? texto : fallback;
}

function formatarData(valor) {
  if (!valor) return '-';
  const dataTexto = String(valor);
  if (/^\d{4}-\d{2}-\d{2}$/.test(dataTexto)) {
    const [ano, mes, dia] = dataTexto.split('-');
    return `${dia}/${mes}/${ano}`;
  }

  const data = new Date(valor);
  if (Number.isNaN(data.getTime())) return dataTexto;
  return data.toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function criarDefinicaoPdf(relatorios, destinatario) {
  const agora = new Date().toLocaleString('pt-BR', {
    timeZone: 'America/Sao_Paulo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

  const conteudo = [];

  relatorios.forEach((relatorio, indiceRelatorio) => {
    const solicitacao = relatorio.solicitacao || {};
    const itens = Array.isArray(relatorio.itens) ? relatorio.itens : [];
    const numeroPL = textoSeguro(relatorio.numero_pl);

    const blocoCabecalho = {
      columns: [
        {
          width: '*',
          stack: [
            { text: 'RELATÓRIO DE EMBARQUE', fontSize: 17, bold: true, color: '#0f172a' },
            { text: 'NEXUSLOG • CONTROLE DE EXPEDIÇÃO', fontSize: 8, color: '#64748b', margin: [0, 3, 0, 0] },
          ],
        },
        {
          width: 150,
          stack: [
            { text: `PL #${numeroPL}`, fontSize: 15, bold: true, color: '#1d4ed8', alignment: 'right' },
            { text: `Status: ${textoSeguro(relatorio.status)}`, fontSize: 8, color: '#475569', alignment: 'right', margin: [0, 4, 0, 0] },
          ],
        },
      ],
      columnGap: 12,
      margin: [0, 0, 0, 10],
    };

    if (indiceRelatorio > 0) blocoCabecalho.pageBreak = 'before';
    conteudo.push(blocoCabecalho);

    conteudo.push({
      table: {
        widths: ['50%', '50%'],
        body: [
          [
            {
              stack: [
                { text: 'NOME / RESPONSÁVEL', bold: true, fontSize: 7, color: '#64748b' },
                { text: textoSeguro(destinatario.nome), fontSize: 9, margin: [0, 3, 0, 0] },
              ],
              margin: 7,
            },
            {
              stack: [
                { text: 'ENDEREÇO', bold: true, fontSize: 7, color: '#64748b' },
                { text: textoSeguro(destinatario.endereco), fontSize: 9, margin: [0, 3, 0, 0] },
              ],
              margin: 7,
            },
          ],
          [
            {
              stack: [
                { text: 'DESTINO / PARA ONDE VAI', bold: true, fontSize: 7, color: '#64748b' },
                { text: textoSeguro(destinatario.destino), fontSize: 9, bold: true, color: '#1d4ed8', margin: [0, 3, 0, 0] },
              ],
              margin: 7,
              colSpan: 2,
            },
            {},
          ],
        ],
      },
      layout: {
        hLineColor: () => '#cbd5e1',
        vLineColor: () => '#cbd5e1',
        paddingLeft: () => 7,
        paddingRight: () => 7,
        paddingTop: () => 5,
        paddingBottom: () => 5,
      },
      margin: [0, 0, 0, 9],
    });

    conteudo.push({ text: 'DADOS DA SOLICITAÇÃO', fontSize: 9, bold: true, color: '#334155', margin: [0, 2, 0, 5] });
    conteudo.push({
      table: {
        widths: ['16%', '16%', '17%', '17%', '17%', '17%'],
        body: [
          [
            { text: 'PS', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'SOLICITANTE', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'TIPO', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'FILIAL', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'WBS ORIGEM', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'WBS DESTINO', bold: true, fontSize: 7, color: '#64748b' },
          ],
          [
            { text: textoSeguro(solicitacao.ps), fontSize: 8 },
            { text: textoSeguro(solicitacao.solicitante), fontSize: 8 },
            { text: textoSeguro(solicitacao.tipo), fontSize: 8 },
            { text: textoSeguro(solicitacao.filial), fontSize: 8 },
            { text: textoSeguro(solicitacao.wbs_origem), fontSize: 8 },
            { text: textoSeguro(solicitacao.wbs_destino), fontSize: 8 },
          ],
          [
            { text: 'APROVAÇÃO', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'DATA DE ENTREGA', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'ITENS', bold: true, fontSize: 7, color: '#64748b' },
            { text: 'IDENTIFICADOR', bold: true, fontSize: 7, color: '#64748b', colSpan: 3 },
            {},
            {},
          ],
          [
            { text: formatarData(solicitacao.data_aprovacao_pl), fontSize: 8 },
            { text: formatarData(solicitacao.data_entrega), fontSize: 8 },
            { text: String(itens.length), fontSize: 8 },
            { text: textoSeguro(solicitacao.id), fontSize: 7, colSpan: 3 },
            {},
            {},
          ],
        ],
      },
      layout: 'lightHorizontalLines',
      margin: [0, 0, 0, 10],
    });

    conteudo.push({ text: 'ITENS DO EMBARQUE', fontSize: 9, bold: true, color: '#334155', margin: [0, 2, 0, 5] });

    const linhasItens = [[
      { text: 'ITEM', bold: true, fontSize: 7, alignment: 'center' },
      { text: 'SAP / DESENHO', bold: true, fontSize: 7 },
      { text: 'PN / REFERÊNCIA', bold: true, fontSize: 7 },
      { text: 'DESCRIÇÃO', bold: true, fontSize: 7 },
      { text: 'FABRICANTE', bold: true, fontSize: 7 },
      { text: 'QTD.', bold: true, fontSize: 7, alignment: 'center' },
      { text: 'UN.', bold: true, fontSize: 7, alignment: 'center' },
      { text: 'WBS / ALOCAÇÃO', bold: true, fontSize: 7 },
      { text: 'NF ENTRADA', bold: true, fontSize: 7 },
    ]];

    if (itens.length === 0) {
      linhasItens.push([{ text: 'Nenhum item foi localizado para este PL.', fontSize: 8, italics: true, color: '#64748b', colSpan: 9, margin: [0, 5] }, {}, {}, {}, {}, {}, {}, {}, {}]);
    } else {
      itens.forEach((item, index) => {
        linhasItens.push([
          { text: String(index + 1), fontSize: 7, alignment: 'center' },
          { text: textoSeguro(item.desenho_sap_manual || item.desenho_sap), fontSize: 7 },
          { text: textoSeguro(item.part_number_manual || item.part_number || item.referencia), fontSize: 7 },
          { text: textoSeguro(item.descricao_manual || item.descricao), fontSize: 7 },
          { text: textoSeguro(item.fabricante), fontSize: 7 },
          { text: textoSeguro(item.quantidade_solicitada, '0'), fontSize: 7, alignment: 'center' },
          { text: textoSeguro(item.unidade_medida_manual || item.unidade_medida, 'Un'), fontSize: 7, alignment: 'center' },
          { text: textoSeguro(item.wbs_element || item.wbs || item.alocacao), fontSize: 7 },
          { text: textoSeguro(item.nf_entrada), fontSize: 7 },
        ]);
      });
    }

    conteudo.push({
      table: {
        headerRows: 1,
        widths: [22, 62, 68, '*', 65, 34, 30, 76, 58],
        body: linhasItens,
        dontBreakRows: true,
      },
      layout: {
        fillColor: (rowIndex) => rowIndex === 0 ? '#e2e8f0' : null,
        hLineColor: () => '#cbd5e1',
        vLineColor: () => '#e2e8f0',
        paddingLeft: () => 4,
        paddingRight: () => 4,
        paddingTop: () => 4,
        paddingBottom: () => 4,
      },
    });

    conteudo.push({
      columns: [
        { text: `Total de linhas: ${itens.length}`, fontSize: 8, bold: true, color: '#334155' },
        { text: `PL #${numeroPL}`, fontSize: 8, bold: true, color: '#1d4ed8', alignment: 'right' },
      ],
      margin: [0, 7, 0, 0],
    });
  });

  return {
    info: {
      title: 'Relatório de Embarque',
      subject: 'Relação de PLs aprovados e respectivos itens',
      author: 'NexusLog',
    },
    pageSize: 'A4',
    pageOrientation: 'landscape',
    pageMargins: [24, 52, 24, 38],
    header: () => ({
      columns: [
        { text: 'NEXUSLOG', bold: true, fontSize: 8, color: '#64748b' },
        { text: `Gerado em ${agora}`, fontSize: 7, color: '#94a3b8', alignment: 'right' },
      ],
      margin: [24, 16, 24, 0],
    }),
    footer: (pagina, totalPaginas) => ({
      text: `Relatório de Embarque • Página ${pagina} de ${totalPaginas}`,
      alignment: 'center',
      fontSize: 7,
      color: '#94a3b8',
      margin: [0, 10, 0, 0],
    }),
    defaultStyle: { font: 'Roboto', color: '#0f172a' },
    content: conteudo,
  };
}

async function obterBlobPdf(documentoPdf) {
  const blob = await documentoPdf.getBlob();
  if (!blob || typeof blob.size !== 'number') {
    throw new Error('O gerador de PDF não retornou um arquivo válido.');
  }
  return blob;
}

export default function RelatorioEmbarque() {
  const [listaPL, setListaPL] = useState([]);
  const [totalPL, setTotalPL] = useState(0);
  const [pagina, setPagina] = useState(1);
  const [totalPaginas, setTotalPaginas] = useState(1);
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [recarregarLista, setRecarregarLista] = useState(0);
  const [selecionadas, setSelecionadas] = useState({});
  const [destinatario, setDestinatario] = useState({ nome: '', endereco: '', destino: '' });
  const [carregando, setCarregando] = useState(true);
  const [gerandoPDF, setGerandoPDF] = useState(false);
  const [erro, setErro] = useState('');
  const [mensagem, setMensagem] = useState('');
  const [pdfUrl, setPdfUrl] = useState('');

  const selecionadasLista = useMemo(() => Object.values(selecionadas), [selecionadas]);
  const todosDaPaginaSelecionados = listaPL.length > 0 && listaPL.every((pl) => Boolean(selecionadas[pl.id]));

  useEffect(() => {
    let ativo = true;

    const carregarPLs = async () => {
      setCarregando(true);
      setErro('');
      try {
        const parametros = new URLSearchParams({
          page: String(pagina),
          limit: String(ITENS_POR_PAGINA),
        });
        if (buscaAplicada) parametros.set('busca', buscaAplicada);

        const resposta = await apiFetch(`/solicitacoes/relatorio-embarque/packing-lists?${parametros.toString()}`);
        if (!ativo) return;

        const dados = Array.isArray(resposta.dados) ? resposta.dados : [];
        setListaPL(dados);
        setTotalPL(Number(resposta.total) || 0);
        setTotalPaginas(Math.max(1, Number(resposta.totalPages) || 1));
      } catch (errorCarregamento) {
        if (!ativo) return;
        setErro(errorCarregamento.message || 'Não foi possível carregar os PLs aprovados.');
        setListaPL([]);
        setTotalPL(0);
        setTotalPaginas(1);
      } finally {
        if (ativo) setCarregando(false);
      }
    };

    carregarPLs();
    return () => { ativo = false; };
  }, [pagina, buscaAplicada, recarregarLista]);

  useEffect(() => () => {
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
  }, [pdfUrl]);

  const alternarPL = (pl) => {
    setSelecionadas((atuais) => {
      const novas = { ...atuais };
      if (novas[pl.id]) delete novas[pl.id];
      else novas[pl.id] = pl;
      return novas;
    });
    setMensagem('');
  };

  const alternarPaginaAtual = () => {
    setSelecionadas((atuais) => {
      const novas = { ...atuais };
      if (todosDaPaginaSelecionados) {
        listaPL.forEach((pl) => delete novas[pl.id]);
      } else {
        listaPL.forEach((pl) => { novas[pl.id] = pl; });
      }
      return novas;
    });
    setMensagem('');
  };

  const removerSelecionada = (id) => {
    setSelecionadas((atuais) => {
      const novas = { ...atuais };
      delete novas[id];
      return novas;
    });
  };

  const aplicarBusca = (evento) => {
    evento.preventDefault();
    setPagina(1);
    setBuscaAplicada(busca.replace(/\D/g, ''));
  };

  const atualizarDestinatario = (campo, valor) => {
    setDestinatario((atual) => ({ ...atual, [campo]: valor }));
  };

  const gerarPDF = async () => {
    const ids = selecionadasLista.map((pl) => pl.id);
    if (ids.length === 0) {
      setErro('Selecione pelo menos um PL aprovado.');
      return;
    }
    if (ids.length > 100) {
      setErro('Selecione no máximo 100 PLs por relatório.');
      return;
    }

    setGerandoPDF(true);
    setErro('');
    setMensagem('Validando PLs e reunindo os itens para o relatório...');

    try {
      const resposta = await apiFetch('/solicitacoes/relatorio-embarque/dados', {
        method: 'POST',
        body: JSON.stringify({ ids }),
      });
      const relatorios = Array.isArray(resposta.dados) ? resposta.dados : [];
      if (relatorios.length === 0) {
        throw new Error('Nenhum PL aprovado foi encontrado na seleção. Atualize a lista e tente novamente.');
      }

      const instanciaPdf = obterPdfMake();
      const definicao = criarDefinicaoPdf(relatorios, destinatario);
      const documentoPdf = instanciaPdf.createPdf(definicao);
      const blob = await obterBlobPdf(documentoPdf);
      const novaUrl = URL.createObjectURL(blob);

      setPdfUrl(novaUrl);
      setMensagem(`PDF gerado com ${relatorios.length} PL(s) e ${relatorios.reduce((soma, item) => soma + (item.itens?.length || 0), 0)} item(ns).`);
    } catch (errorGeracao) {
      setErro(errorGeracao.message || 'Não foi possível gerar o PDF do embarque.');
      setMensagem('');
    } finally {
      setGerandoPDF(false);
    }
  };

  const baixarPDF = () => {
    if (!pdfUrl) return;
    const link = document.createElement('a');
    link.href = pdfUrl;
    link.download = 'Relatorio_Embarque_NexusLog.pdf';
    document.body.appendChild(link);
    link.click();
    link.remove();
  };

  const fecharPDF = () => {
    setPdfUrl('');
    setMensagem('Visualização do PDF fechada. A seleção dos PLs foi mantida.');
  };

  return (
    <div className="relatorio-embarque-page">
      <header className="relatorio-embarque-header">
        <div className="relatorio-embarque-titulo">
          <span className="relatorio-embarque-icone"><Truck size={22} /></span>
          <div>
            <h1>Relatório de Embarque</h1>
            <p>Selecione PLs aprovados e gere um PDF com os respectivos materiais.</p>
          </div>
        </div>
        <button type="button" className="re-btn-secundario" onClick={() => { setPagina(1); setBuscaAplicada(''); setBusca(''); setRecarregarLista((valor) => valor + 1); }} disabled={carregando}>
          <RefreshCw size={16} /> Atualizar lista
        </button>
      </header>

      <section className="re-painel re-painel-lista">
        <div className="re-secao-cabecalho">
          <div>
            <h2>PLs aprovados</h2>
            <p>Somente solicitações aprovadas com PL ativo aparecem nesta lista.</p>
          </div>
          <span className="re-contador-total">{totalPL} PL(s) disponíveis</span>
        </div>

        <form className="re-busca" onSubmit={aplicarBusca}>
          <div className="re-input-busca">
            <Search size={17} />
            <input
              type="text"
              inputMode="numeric"
              placeholder="Buscar pelo número do PL..."
              value={busca}
              onChange={(evento) => setBusca(evento.target.value)}
            />
          </div>
          <button type="submit" className="re-btn-secundario">Buscar PL</button>
          {buscaAplicada && (
            <button type="button" className="re-btn-link" onClick={() => { setBusca(''); setBuscaAplicada(''); setPagina(1); }}>
              Limpar busca
            </button>
          )}
        </form>

        {erro && <div className="re-alerta re-alerta-erro">{erro}</div>}
        {mensagem && <div className="re-alerta re-alerta-info">{mensagem}</div>}

        <div className="re-tabela-wrapper">
          <table className="re-tabela">
            <thead>
              <tr>
                <th className="re-coluna-check">
                  <input
                    type="checkbox"
                    aria-label="Selecionar todos os PLs desta página"
                    checked={todosDaPaginaSelecionados}
                    onChange={alternarPaginaAtual}
                    disabled={carregando || listaPL.length === 0}
                  />
                </th>
                <th>PL</th>
                <th>PS</th>
                <th>Solicitante</th>
                <th>Tipo</th>
                <th>Filial</th>
                <th>WBS destino</th>
                <th>Status</th>
                <th>Data aprovação</th>
              </tr>
            </thead>
            <tbody>
              {carregando ? (
                <tr><td colSpan="9" className="re-estado-tabela"><Loader2 className="re-spinner" size={24} /> Carregando PLs aprovados...</td></tr>
              ) : listaPL.length === 0 ? (
                <tr><td colSpan="9" className="re-estado-tabela"><Package size={28} /> Nenhum PL aprovado encontrado.</td></tr>
              ) : listaPL.map((pl) => (
                <tr key={pl.id} className={selecionadas[pl.id] ? 're-linha-selecionada' : ''}>
                  <td className="re-coluna-check">
                    <input type="checkbox" checked={Boolean(selecionadas[pl.id])} onChange={() => alternarPL(pl)} aria-label={`Selecionar PL ${pl.numero_pl}`} />
                  </td>
                  <td><strong className="re-numero-pl">PL #{pl.numero_pl}</strong></td>
                  <td>{textoSeguro(pl.ps)}</td>
                  <td>{textoSeguro(pl.solicitante)}</td>
                  <td>{textoSeguro(pl.tipo)}</td>
                  <td>{textoSeguro(pl.filial)}</td>
                  <td>{textoSeguro(pl.wbs_destino)}</td>
                  <td><span className="re-status-aprovado"><CheckCircle2 size={13} /> {textoSeguro(pl.status)}</span></td>
                  <td>{formatarData(pl.data_aprovacao_pl)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <div className="re-rodape-lista">
          <span>Página {pagina} de {totalPaginas}</span>
          <div className="re-paginacao">
            <button type="button" className="re-btn-paginacao" onClick={() => setPagina((atual) => Math.max(1, atual - 1))} disabled={pagina <= 1 || carregando} aria-label="Página anterior">
              <ChevronLeft size={18} />
            </button>
            <button type="button" className="re-btn-paginacao" onClick={() => setPagina((atual) => Math.min(totalPaginas, atual + 1))} disabled={pagina >= totalPaginas || carregando} aria-label="Próxima página">
              <ChevronRight size={18} />
            </button>
          </div>
        </div>
      </section>

      <section className="re-painel re-painel-configuracao">
        <div className="re-secao-cabecalho">
          <div>
            <h2>Dados de entrega</h2>
            <p>Essas informações serão impressas no relatório para todos os PLs selecionados.</p>
          </div>
          <span className="re-contador-selecao">{selecionadasLista.length} PL(s) selecionado(s)</span>
        </div>

        {selecionadasLista.length > 0 && (
          <div className="re-selecionadas-chips">
            {selecionadasLista.sort((a, b) => Number(a.numero_pl) - Number(b.numero_pl)).map((pl) => (
              <span className="re-chip-pl" key={pl.id}>
                PL #{pl.numero_pl}
                <button type="button" onClick={() => removerSelecionada(pl.id)} aria-label={`Remover PL ${pl.numero_pl} da seleção`}><X size={13} /></button>
              </span>
            ))}
          </div>
        )}

        <div className="re-formulario-entrega">
          <label>
            <span><UserRound size={15} /> Nome / responsável</span>
            <input type="text" maxLength={160} placeholder="Nome de quem receberá a carga" value={destinatario.nome} onChange={(evento) => atualizarDestinatario('nome', evento.target.value)} />
          </label>
          <label>
            <span><MapPin size={15} /> Endereço</span>
            <textarea rows={2} maxLength={400} placeholder="Rua, número, bairro, cidade e CEP" value={destinatario.endereco} onChange={(evento) => atualizarDestinatario('endereco', evento.target.value)} />
          </label>
          <label>
            <span><Truck size={15} /> Destino / para onde vai</span>
            <input type="text" maxLength={200} placeholder="Local, unidade ou área de destino" value={destinatario.destino} onChange={(evento) => atualizarDestinatario('destino', evento.target.value)} />
          </label>
        </div>

        <div className="re-acoes-pdf">
          <button type="button" className="re-btn-gerar" onClick={gerarPDF} disabled={gerandoPDF || selecionadasLista.length === 0}>
            {gerandoPDF ? <Loader2 className="re-spinner" size={17} /> : <FileText size={17} />}
            {gerandoPDF ? 'Gerando PDF...' : `Gerar relatório PDF (${selecionadasLista.length})`}
          </button>
        </div>
      </section>

      {pdfUrl && (
        <section className="re-painel re-painel-preview">
          <div className="re-secao-cabecalho">
            <div>
              <h2>Visualização do PDF</h2>
              <p>Confira o relatório antes de compartilhar ou imprimir.</p>
            </div>
            <div className="re-acoes-preview">
              <button type="button" className="re-btn-secundario" onClick={baixarPDF}><Download size={16} /> Baixar PDF</button>
              <button type="button" className="re-btn-fechar" onClick={fecharPDF}><X size={16} /> Fechar</button>
            </div>
          </div>
          <iframe className="re-pdf-iframe" src={pdfUrl} title="Visualização do Relatório de Embarque" />
        </section>
      )}
    </div>
  );
}
