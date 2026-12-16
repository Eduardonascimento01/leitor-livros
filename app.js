// app.js: liga a tela, os arquivos e a voz.
// Fluxo: abrir arquivo -> "fonte" (sabe entregar o texto de cada página)
// -> página vira palavras (texto.js) -> a voz fala frase por frase e
// avisa em qual letra está; a gente pinta a palavra correspondente.
// As páginas aparecem uma embaixo da outra (rolagem contínua).
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const tela = {
    entrada: $('entrada'), exemplo: $('exemplo'), leitura: $('leitura'), status: $('status'),
    tocar: $('tocar'), pagAnt: $('pagAnt'), pagProx: $('pagProx'), paginaInfo: $('paginaInfo'),
    voz: $('voz'), velocidade: $('velocidade'), velValor: $('velValor'),
    fonteMenos: $('fonteMenos'), fonteMais: $('fonteMais'), tema: $('tema'), soltar: $('soltar'),
    voltar: $('voltar'), modo: $('modo'),
    abrirLink: $('abrirLink'), abrirColar: $('abrirColar'),
    janelaLink: $('janelaLink'), formLink: $('formLink'), campoLink: $('campoLink'),
    janelaColar: $('janelaColar'), formColar: $('formColar'), campoColar: $('campoColar'),
  };

  // ---------- preferências (guardadas só neste navegador) ----------
  function ler(chave, padrao) {
    try { const v = localStorage.getItem(chave); return v === null ? padrao : JSON.parse(v); }
    catch { return padrao; }
  }
  function gravar(chave, valor) {
    try { localStorage.setItem(chave, JSON.stringify(valor)); } catch { /* modo privado: ignora */ }
  }
  const prefs = Object.assign({ voz: '', velocidade: 1, fonte: 1.25, tema: 'claro', modo: 'texto' }, ler('leitor:prefs', {}));
  const salvarPrefs = () => gravar('leitor:prefs', prefs);

  // ---------- estado ----------
  const estado = {
    fonte: null,        // { nome, chave, total, obterPagina(n) }
    paginas: [],        // promessas das páginas já preparadas (cache)
    prontas: [],        // páginas já prontas (para uso imediato)
    secoes: [],         // elemento <section> de cada página desenhada
    spans: [],          // spans[pagina][palavra]
    primeira: 0,        // primeira página desenhada
    ultima: -1,         // última página desenhada
    atual: 0,           // página que está sendo lida
    pos: 0,             // palavra atual (índice na página)
    lendo: false,
    geracao: 0,         // cada fala nova ganha um número; falas antigas são ignoradas
    frase: [],
    recebeuPalavra: false,
    seguir: true,       // a tela acompanha a leitura? (desliga quando você rola)
    autoRolando: false,
    layout: 0,          // muda a cada vez que a tela é refeita do zero
  };

  const status = msg => { tela.status.textContent = msg || ''; };

  // ---------- tema e tamanho da letra ----------
  function aplicarVisual() {
    document.documentElement.dataset.tema = prefs.tema;
    tela.tema.textContent = prefs.tema === 'escuro' ? '☀️' : '🌙';
    document.documentElement.style.setProperty('--fonte-leitura', prefs.fonte + 'rem');
  }
  tela.tema.onclick = () => { prefs.tema = prefs.tema === 'escuro' ? 'claro' : 'escuro'; aplicarVisual(); salvarPrefs(); };
  tela.fonteMais.onclick = () => { prefs.fonte = Math.min(2.2, +(prefs.fonte + 0.1).toFixed(2)); aplicarVisual(); salvarPrefs(); };
  tela.fonteMenos.onclick = () => { prefs.fonte = Math.max(0.9, +(prefs.fonte - 0.1).toFixed(2)); aplicarVisual(); salvarPrefs(); };

  // ---------- vozes ----------
  const sintese = window.speechSynthesis;
  let vozes = [];
  function carregarVozes() {
    if (!sintese) return;
    const todas = sintese.getVoices();
    if (!todas.length) return;
    // Português primeiro (Brasil antes de Portugal), depois o resto
    const nota = v => (v.lang === 'pt-BR' ? 0 : v.lang.startsWith('pt') ? 1 : 2);
    vozes = todas.slice().sort((a, b) => nota(a) - nota(b) || a.name.localeCompare(b.name));
    tela.voz.innerHTML = '';
    for (const v of vozes) {
      const op = document.createElement('option');
      op.value = v.name;
      op.textContent = `${v.name.replace(/^Microsoft /, '')} (${v.lang})`;
      tela.voz.appendChild(op);
    }
    const escolhida = vozes.find(v => v.name === prefs.voz) || vozes[0];
    tela.voz.value = escolhida.name;
  }
  if (sintese) {
    carregarVozes();
    sintese.addEventListener('voiceschanged', carregarVozes);
  } else {
    status('Este navegador não tem leitura em voz alta. Use o Chrome ou o Edge.');
  }
  tela.voz.onchange = () => { prefs.voz = tela.voz.value; salvarPrefs(); reiniciarSeLendo(); };
  tela.velocidade.value = prefs.velocidade;
  const mostrarVel = () => { tela.velValor.textContent = (+tela.velocidade.value).toFixed(1) + 'x'; };
  mostrarVel();
  tela.velocidade.oninput = mostrarVel;
  tela.velocidade.onchange = () => { prefs.velocidade = +tela.velocidade.value; salvarPrefs(); reiniciarSeLendo(); };

  // ---------- fontes de texto (PDF, imagens, .txt) ----------
  let ocrTrabalhador = null;
  // OCR: devolve o texto E onde cada palavra está na imagem
  async function ocr(imagem, rotulo, larg, alt) {
    if (!window.Tesseract) throw new Error('não consegui carregar o leitor de imagens (sem internet?)');
    if (!ocrTrabalhador) {
      status('Preparando o leitor de imagens (só na 1ª vez demora um pouco)...');
      ocrTrabalhador = Tesseract.createWorker('por', 1, {
        logger: m => { if (m.status === 'recognizing text') status(`${rotulo}: lendo a imagem ${Math.round(m.progress * 100)}%`); },
      });
    }
    const { data } = await (await ocrTrabalhador).recognize(imagem, {}, { text: true, blocks: true });
    status('');
    if (data.paragraphs && data.paragraphs.length) {
      return Texto.paragrafosDeTokens(Texto.linhasTokensDoOcr(data, larg, alt));
    }
    return Texto.paragrafosDeLinhas((data.text || '').split('\n'));   // sem posições
  }

  // Desenha a página do PDF num <canvas> com a largura pedida (em pixels)
  async function desenharPaginaPdf(pagina, largura) {
    const v1 = pagina.getViewport({ scale: 1 });
    const vista = pagina.getViewport({ scale: largura / v1.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vista.width);
    canvas.height = Math.round(vista.height);
    await pagina.render({ canvasContext: canvas.getContext('2d'), viewport: vista }).promise;
    return canvas;
  }

  async function fonteDePdf(arquivo) {
    return fontePdfDeBytes(await arquivo.arrayBuffer());
  }
  async function fontePdfDeBytes(dados) {
    if (!window.pdfjsLib) throw new Error('não consegui carregar o leitor de PDF (sem internet?)');
    pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
    const pdf = await pdfjsLib.getDocument({ data: dados }).promise;
    return {
      total: pdf.numPages,
      async obterPagina(n) {
        const pagina = await pdf.getPage(n + 1);
        const conteudo = await pagina.getTextContent();
        const v1 = pagina.getViewport({ scale: 1 });
        // Posição no PDF (x, y da linha de base, largura, tamanho da letra) -> caixa na página (0 a 1)
        const conv = (x, y, w, tam) => {
          const r = v1.convertToViewportRectangle([x, y - tam * 0.25, x + w, y + tam * 0.85]);
          const x0 = Math.min(r[0], r[2]), x1 = Math.max(r[0], r[2]);
          const y0 = Math.min(r[1], r[3]), y1 = Math.max(r[1], r[3]);
          return { x: x0 / v1.width, y: y0 / v1.height, w: (x1 - x0) / v1.width, h: (y1 - y0) / v1.height };
        };
        const linhas = Texto.linhasTokensDoPdf(conteudo.items, conv);
        const letras = linhas.reduce((soma, l) => soma + l.reduce((s, w) => s + w.t.length, 0), 0);
        if (letras >= 20) return Texto.paragrafosDeTokens(linhas);
        // Página sem texto (escaneada ou capa): desenha e passa pelo OCR
        const canvas = await desenharPaginaPdf(pagina, Math.min(2400, v1.width * 2));
        return ocr(canvas, `Página ${n + 1}`, canvas.width, canvas.height);
      },
      async desenharOriginal(n, largura) {
        return desenharPaginaPdf(await pdf.getPage(n + 1), largura);
      },
    };
  }

  function fonteDeImagens(arquivos) {
    const urls = [];
    return {
      total: arquivos.length,
      async obterPagina(n) {
        const bmp = await createImageBitmap(arquivos[n]);
        const larg = bmp.width, alt = bmp.height;
        bmp.close();
        return ocr(arquivos[n], arquivos[n].name, larg, alt);
      },
      async desenharOriginal(n) {
        if (!urls[n]) urls[n] = URL.createObjectURL(arquivos[n]);
        const img = new Image();
        img.src = urls[n];
        img.alt = arquivos[n].name;
        await img.decode().catch(() => {});
        return img;
      },
    };
  }

  function fonteDeParagrafos(paragrafos) {
    const paginas = Texto.dividirEmPaginas(paragrafos);
    return { total: paginas.length, obterPagina: async n => paginas[n] };
  }
  const fonteDeTexto = texto => fonteDeParagrafos(Texto.paragrafosDeLinhas(texto.split(/\r?\n/)));

  // ---------- ler um link (página da internet ou PDF) ----------
  // O navegador não deixa o leitor baixar páginas de outros sites (regra CORS).
  // Quem busca é o "entregador", um Worker na Cloudflare (pasta entregador/).
  const ENTREGADOR_PADRAO = 'https://leitor-entregador.eduardonascimento01.workers.dev';
  // Só no PC (localhost) dá para trocar o entregador, para testar
  const ENTREGADOR = (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) &&
    new URLSearchParams(location.search).get('entregador')) || ENTREGADOR_PADRAO;

  // Descobre a codificação das letras: a que o site informou, a do <meta charset> ou UTF-8
  function decodificar(bytes, charset) {
    if (!charset) {
      const inicio = new TextDecoder('latin1').decode(bytes.slice(0, 4096));
      const m = /<meta[^>]+charset=["']?([\w-]{1,40})/i.exec(inicio);
      if (m) charset = m[1];
    }
    try { return new TextDecoder(charset || 'utf-8').decode(bytes); }
    catch { return new TextDecoder('utf-8').decode(bytes); }
  }

  // HTML -> parágrafos. O DOMParser não roda os scripts da página: é só leitura.
  const BLOCOS = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,dt,dd,figcaption,td,th';
  const contarPalavras = t => (String(t || '').match(/\S+/g) || []).length;
  function paragrafosDoHtml(html, enderecoFinal) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const base = doc.createElement('base');
    base.href = enderecoFinal;
    doc.head.prepend(base);
    // Partes que atrapalham a leitura em voz alta: quadros de resumo, menus de
    // navegação, botões de "editar" e as notas de rodapé [1] [2]
    doc.querySelectorAll('script, style, noscript, table.infobox, .infobox, .navbox, .mw-editsection, sup.reference, .noprint, [aria-hidden="true"]')
      .forEach(el => el.remove());
    let titulo = (doc.title || '').trim();
    let corpo = doc.body;
    if (window.Readability) {
      const artigo = new Readability(doc, { charThreshold: 300 }).parse();
      if (artigo && artigo.content) {
        if (artigo.title) titulo = artigo.title.trim();
        corpo = new DOMParser().parseFromString(artigo.content, 'text/html').body;
      }
    }
    if (!corpo) return { titulo, paragrafos: [] };
    corpo.querySelectorAll('sup, script, style').forEach(el => el.remove());
    const blocos = [];
    for (const el of corpo.querySelectorAll(BLOCOS)) {
      if (!el.querySelector(BLOCOS)) blocos.push(el.textContent);
    }
    // Se os blocos deixaram de fora boa parte do texto, usa o texto inteiro por linhas
    const total = contarPalavras(corpo.textContent);
    if (contarPalavras(blocos.join(' ')) < total * 0.6) {
      blocos.length = 0;
      blocos.push(...corpo.textContent.split(/\n+/));
    }
    const paragrafos = Texto.paragrafosDeBlocos(blocos);
    if (titulo && paragrafos[0] !== titulo) paragrafos.unshift(titulo);
    return { titulo, paragrafos };
  }

  async function lerLink(endereco) {
    let link;
    try { link = new URL(endereco.trim()); } catch { status('Isso não parece um link. Ele deve começar com https://'); return; }
    if (!/^https?:$/.test(link.protocol)) { status('Só links que começam com http:// ou https://.'); return; }
    parar();
    status(`Buscando ${link.hostname}...`);
    tela.abrirLink.disabled = true;
    try {
      let resp;
      try {
        resp = await fetch(`${ENTREGADOR}/?url=${encodeURIComponent(link.href)}`, { signal: AbortSignal.timeout(40000) });
      } catch (e) {
        throw new Error(e && e.name === 'TimeoutError' ? 'o site demorou demais para responder.' : 'sem conexão com o entregador (sem internet?).');
      }
      if (!resp.ok) {
        const dados = await resp.json().catch(() => ({}));
        throw new Error(dados.erro || `erro ${resp.status}.`);
      }
      const tipo = resp.headers.get('X-Tipo') || '';
      const final = resp.headers.get('X-Endereco-Final') || link.href;
      const bytes = new Uint8Array(await resp.arrayBuffer());
      const chave = `leitor:marca:link:${final}`;
      const nomeHost = new URL(final).hostname.replace(/^www\./, '');
      const ehPdf = tipo === 'application/pdf' || (bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46);
      let fonte, nome;
      if (ehPdf) {
        fonte = await fontePdfDeBytes(bytes);
        nome = decodeURIComponent(new URL(final).pathname.split('/').pop() || '') || nomeHost;
      } else {
        const texto = decodificar(bytes, resp.headers.get('X-Charset'));
        let paragrafos, titulo = '';
        if (tipo === 'text/plain') paragrafos = Texto.paragrafosDeLinhas(texto.split(/\r?\n/));
        else ({ titulo, paragrafos } = paragrafosDoHtml(texto, final));
        if (contarPalavras(paragrafos.join(' ')) < 20) {
          throw new Error('não achei texto nessa página. Ela pode montar o texto só depois de abrir. Copie o texto e use "Colar texto".');
        }
        fonte = fonteDeParagrafos(paragrafos);
        nome = titulo || nomeHost;
      }
      iniciar(Object.assign(fonte, { nome, chave }));
    } catch (e) {
      status('Não deu para ler o link: ' + e.message);
    } finally {
      tela.abrirLink.disabled = false;
    }
  }

  // ---------- janelas "Ler um link" e "Colar texto" ----------
  function abrirJanela(janela, campo) {
    if (typeof janela.showModal !== 'function') return false;
    campo.value = '';
    janela.showModal();
    campo.focus();
    return true;
  }
  document.querySelectorAll('dialog [data-fechar]').forEach(b => { b.onclick = () => b.closest('dialog').close(); });
  // Tocar fora da janela fecha
  document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));
  tela.abrirLink.onclick = () => {
    if (!abrirJanela(tela.janelaLink, tela.campoLink)) {
      const v = prompt('Cole o endereço da página ou do PDF:');
      if (v) lerLink(v);
    }
  };
  tela.formLink.addEventListener('submit', e => {
    e.preventDefault();
    const v = tela.campoLink.value;
    tela.janelaLink.close();
    lerLink(v);
  });
  tela.abrirColar.onclick = () => { abrirJanela(tela.janelaColar, tela.campoColar); };
  tela.formColar.addEventListener('submit', e => {
    e.preventDefault();
    const texto = tela.campoColar.value;
    if (!texto.trim()) return;
    tela.janelaColar.close();
    tela.campoColar.value = '';
    parar();
    const inicio = texto.trim().slice(0, 40);
    iniciar(Object.assign(fonteDeTexto(texto), {
      nome: 'Texto colado', chave: `leitor:marca:colado:${texto.length}:${inicio}`,
    }));
  });

  async function abrirArquivos(lista) {
    const arquivos = Array.from(lista || []);
    if (!arquivos.length) return;
    parar();
    const primeiro = arquivos[0];
    const nome = primeiro.name.toLowerCase();
    let fonte;
    try {
      status(`Abrindo ${primeiro.name}...`);
      if (nome.endsWith('.pdf') || primeiro.type === 'application/pdf') {
        fonte = await fonteDePdf(primeiro);
      } else if (nome.endsWith('.txt') || primeiro.type.startsWith('text/')) {
        fonte = fonteDeTexto(await primeiro.text());
      } else {
        const imagens = arquivos.filter(a => a.type.startsWith('image/'));
        if (!imagens.length) throw new Error('formato não suportado (use PDF, imagem ou .txt)');
        imagens.sort((a, b) => a.name.localeCompare(b.name, 'pt', { numeric: true }));
        fonte = fonteDeImagens(imagens);
      }
    } catch (e) {
      status('Não deu para abrir: ' + e.message);
      return;
    }
    const titulo = arquivos.length > 1 && !nome.endsWith('.pdf') ? `${arquivos.length} imagens` : primeiro.name;
    iniciar(Object.assign(fonte, { nome: titulo, chave: `leitor:marca:${primeiro.name}:${primeiro.size}` }));
  }

  async function iniciar(fonte) {
    estado.fonte = fonte;
    estado.paginas = new Array(fonte.total).fill(null);
    estado.prontas = new Array(fonte.total).fill(null);
    const marca = ler(fonte.chave, null);
    const pagina = marca && marca.pagina < fonte.total ? marca.pagina : 0;
    await irParaPagina(pagina, marca ? marca.palavra : 0);
    status(marca && (marca.pagina || marca.palavra)
      ? `${fonte.nome}: continuando de onde você parou (página ${pagina + 1} de ${fonte.total}).`
      : `${fonte.nome} aberto (${fonte.total} ${fonte.total === 1 ? 'página' : 'páginas'}). Aperte ▶ ou clique numa palavra.`);
  }

  // ---------- desenhar as páginas ----------
  // Guarda a PROMESSA da página: se duas partes pedirem a mesma página ao mesmo tempo,
  // o trabalho (que pode ser um OCR demorado) é feito uma vez só.
  function prepararPagina(n) {
    if (!estado.paginas[n]) {
      const fonte = estado.fonte;
      estado.paginas[n] = fonte.obterPagina(n).then(paragrafos => {
        const pagina = Texto.montarPagina(paragrafos);
        if (estado.fonte === fonte) estado.prontas[n] = pagina;
        return pagina;
      }).catch(e => {
        if (estado.fonte === fonte) estado.paginas[n] = null; // deixa tentar de novo depois
        throw e;
      });
    }
    return estado.paginas[n];
  }

  // Liga/desliga uma classe na palavra (e nas caixas extras dela, se a palavra
  // estava partida em 2 linhas na página original)
  function classe(s, nome, ligar) {
    if (!s) return;
    s.classList.toggle(nome, ligar);
    if (s.extras) for (const e of s.extras) e.classList.toggle(nome, ligar);
  }

  function modoOriginal() {
    return prefs.modo === 'original' && !!(estado.fonte && estado.fonte.desenharOriginal);
  }

  async function desenharSecao(n, pagina) {
    const secao = document.createElement('section');
    secao.className = 'pagina';
    secao.dataset.pag = n;
    const h = document.createElement('h2');
    h.textContent = `Página ${n + 1} de ${estado.fonte.total}`;
    secao.appendChild(h);
    const spans = [];
    if (modoOriginal()) {
      // Página como ela é + uma caixinha transparente em cima de cada palavra
      const folha = document.createElement('div');
      folha.className = 'folha';
      const largura = Math.min(2400, Math.round(tela.leitura.clientWidth * (window.devicePixelRatio || 1)));
      const imagem = await estado.fonte.desenharOriginal(n, largura);
      imagem.classList.add('imagem-pagina');
      folha.appendChild(imagem);
      pagina.caixas.forEach((caixas, i) => {
        caixas.forEach((c, k) => {
          const d = document.createElement('div');
          d.className = 'pal caixa';
          d.dataset.i = i;
          d.style.left = (c.x * 100) + '%';
          d.style.top = (c.y * 100) + '%';
          d.style.width = (c.w * 100) + '%';
          d.style.height = (c.h * 100) + '%';
          d.title = pagina.palavras[i];
          if (k === 0) { spans[i] = d; d.extras = []; } else spans[i].extras.push(d);
          folha.appendChild(d);
        });
      });
      secao.appendChild(folha);
    } else {
      for (const [ini, fim] of pagina.blocos) {
        const p = document.createElement('p');
        for (let i = ini; i <= fim; i++) {
          const s = document.createElement('span');
          s.className = 'pal';
          s.dataset.i = i;
          s.textContent = pagina.palavras[i];   // textContent: texto do arquivo nunca vira HTML
          spans[i] = s;
          p.appendChild(s);
          if (i < fim) p.appendChild(document.createTextNode(' '));
        }
        secao.appendChild(p);
      }
      if (!pagina.blocos.length) {
        const p = document.createElement('p');
        p.className = 'sem-texto';
        p.textContent = '(página sem texto)';
        secao.appendChild(p);
      }
    }
    estado.spans[n] = spans;
    estado.secoes[n] = secao;
    return secao;
  }

  // Começa a tela de novo a partir da página n (botões ⏮ ⏭, abrir arquivo, marcador, troca de modo)
  async function irParaPagina(n, posicao = 0) {
    if (!estado.fonte || n < 0 || n >= estado.fonte.total) return false;
    const fonte = estado.fonte;
    const layout = ++estado.layout;
    tela.leitura.setAttribute('aria-busy', 'true');
    let pagina, secao;
    try {
      pagina = await prepararPagina(n);
      if (estado.fonte !== fonte || layout !== estado.layout) return false;   // mudou algo no meio
      estado.secoes = []; estado.spans = []; estado.frase = [];
      tela.leitura.classList.toggle('modo-original', modoOriginal());
      secao = await desenharSecao(n, pagina);
    } catch (e) {
      status(`Erro na página ${n + 1}: ${e.message}`);
      tela.leitura.removeAttribute('aria-busy');
      return false;
    }
    if (estado.fonte !== fonte || layout !== estado.layout) return false;
    estado.primeira = n; estado.ultima = n;
    estado.atual = n;
    estado.pos = Math.min(posicao, Math.max(0, pagina.palavras.length - 1));
    tela.leitura.replaceChildren(secao, sentinela);
    tela.leitura.removeAttribute('aria-busy');
    atualizarBotoes();
    estado.seguir = true;
    tela.voltar.hidden = true;
    if (posicao > 0) destacar(estado.pos, true);
    else rolarAte(0);
    preencherTela();
    return true;
  }

  // Coloca a próxima página embaixo das que já estão na tela
  let anexando = null;   // { layout, promessa }
  function anexarProxima() {
    if (anexando && anexando.layout === estado.layout) return anexando.promessa;
    if (!estado.fonte || estado.ultima + 1 >= estado.fonte.total) return Promise.resolve(false);
    const fonte = estado.fonte;
    const layout = estado.layout;
    const n = estado.ultima + 1;
    const atual = { layout };
    atual.promessa = prepararPagina(n)
      .then(pagina => desenharSecao(n, pagina))
      .then(secao => {
        if (estado.fonte !== fonte || layout !== estado.layout || estado.ultima + 1 !== n) return false;
        tela.leitura.insertBefore(secao, sentinela);
        estado.ultima = n;
        return true;
      }).catch(e => {
        status(`Erro na página ${n + 1}: ${e.message}`);
        return false;
      }).finally(() => { if (anexando === atual) anexando = null; });
    anexando = atual;
    return atual.promessa;
  }

  // Enche a tela: vai colocando páginas até passar um pouco do fim da janela
  async function preencherTela() {
    const fonte = estado.fonte;
    while (estado.fonte === fonte && sentinela.getBoundingClientRect().top < window.innerHeight * 2) {
      if (!(await anexarProxima())) break;
    }
  }

  // Um marcador invisível no fim do texto: quando ele chega perto da tela, carrega mais
  const sentinela = document.createElement('div');
  sentinela.className = 'sentinela';
  new IntersectionObserver(entradas => {
    if (entradas[0].isIntersecting) preencherTela();
  }, { rootMargin: '1200px 0px' }).observe(sentinela);

  function atualizarBotoes() {
    const total = estado.fonte ? estado.fonte.total : 0;
    tela.paginaInfo.textContent = `Página ${total ? estado.atual + 1 : 0} de ${total}`;
    tela.pagAnt.disabled = !total;
    tela.pagProx.disabled = !total;
    tela.tocar.disabled = !total;
    tela.tocar.textContent = estado.lendo ? '⏸' : '▶';
    tela.tocar.setAttribute('aria-label', estado.lendo ? 'Pausar' : 'Ler');
    const temOriginal = !!(estado.fonte && estado.fonte.desenharOriginal);
    tela.modo.disabled = !temOriginal;
    tela.modo.textContent = modoOriginal() ? '📝 Ver texto' : '📄 Ver página original';
    tela.modo.title = temOriginal ? 'Trocar entre o texto e a página original' : 'Só para PDF e imagens';
  }

  // ---------- rolagem: a tela segue a leitura, mas você pode rolar livre ----------
  function rolarAte(y, el) {
    estado.autoRolando = true;
    clearTimeout(rolarAte.t);
    if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    else window.scrollTo({ top: y });
    // Fim da rolagem automática: evento scrollend (navegadores novos) ou tempo limite
    rolarAte.t = setTimeout(() => { estado.autoRolando = false; }, 1200);
  }
  window.addEventListener('scrollend', () => {
    clearTimeout(rolarAte.t);
    rolarAte.t = setTimeout(() => { estado.autoRolando = false; }, 50);
  });

  function soltarDaLeitura() {
    if (!estado.lendo || !estado.seguir) return;
    estado.seguir = false;
    tela.voltar.hidden = false;
  }
  // Qualquer rolagem feita por você (roda do mouse, dedo, teclado, barra de rolagem)
  window.addEventListener('wheel', soltarDaLeitura, { passive: true });
  window.addEventListener('touchmove', soltarDaLeitura, { passive: true });
  window.addEventListener('scroll', () => { if (!estado.autoRolando) soltarDaLeitura(); }, { passive: true });

  tela.voltar.onclick = () => {
    estado.seguir = true;
    tela.voltar.hidden = true;
    const s = spanAtual();
    if (s) rolarAte(0, s);
  };

  const spanAtual = () => (estado.spans[estado.atual] || [])[estado.pos];

  function destacar(i, forcarRolagem) {
    tela.leitura.querySelectorAll('.pal.lendo').forEach(e => e.classList.remove('lendo'));
    estado.pos = i;
    const s = spanAtual();
    if (!s) return;
    classe(s, 'lendo', true);
    if (estado.seguir || forcarRolagem) {
      const r = s.getBoundingClientRect();
      const barra = document.querySelector('.controles').getBoundingClientRect().bottom;
      if (forcarRolagem || r.top < barra + 10 || r.bottom > window.innerHeight - 40) rolarAte(0, s);
    }
    if (estado.fonte) gravar(estado.fonte.chave, { pagina: estado.atual, palavra: i });
  }

  function marcarFrase(ini, fim) {
    for (const s of estado.frase) classe(s, 'na-frase', false);
    estado.frase = (estado.spans[estado.atual] || []).slice(ini, fim + 1).filter(Boolean);
    for (const s of estado.frase) classe(s, 'na-frase', true);
  }

  // ---------- voz ----------
  async function falarDe(i) {
    if (!estado.lendo) return;
    const pagina = estado.prontas[estado.atual];
    if (!pagina || i >= pagina.palavras.length) {
      // Acabou a página: segue para a próxima (já está na tela ou é carregada agora)
      if (estado.atual + 1 >= estado.fonte.total) {
        parar();
        status('Fim do livro. 🎉');
        return;
      }
      const geracao = estado.geracao;
      while (estado.ultima <= estado.atual) {
        if (!(await anexarProxima())) { parar(); return; }
      }
      if (!estado.lendo || geracao !== estado.geracao) return;
      estado.atual++;
      atualizarBotoes();
      falarDe(0);
      return;
    }
    const fim = Texto.fimDaFrase(pagina, i);
    const { texto, offsets } = Texto.montarFala(pagina.palavras, i, fim);
    const fala = new SpeechSynthesisUtterance(texto);
    const voz = vozes.find(v => v.name === tela.voz.value);
    if (voz) { fala.voice = voz; fala.lang = voz.lang; } else fala.lang = 'pt-BR';
    fala.rate = +tela.velocidade.value;
    const geracao = ++estado.geracao;
    fala.onboundary = e => {
      if (geracao !== estado.geracao || (e.name && e.name !== 'word')) return;
      estado.recebeuPalavra = true;
      destacar(i + Texto.palavraNoChar(offsets, e.charIndex));
    };
    fala.onend = () => {
      if (geracao !== estado.geracao || !estado.lendo) return;
      falarDe(fim + 1);
    };
    fala.onerror = e => {
      if (geracao !== estado.geracao || e.error === 'interrupted' || e.error === 'canceled') return;
      parar();
      status('A voz parou com erro: ' + e.error);
    };
    marcarFrase(i, fim);
    destacar(i);
    sintese.speak(fala);
  }

  function tocar(apartirDe) {
    if (!estado.fonte || !sintese) return;
    estado.lendo = true;
    estado.seguir = true;
    tela.voltar.hidden = true;
    estado.geracao++;
    sintese.cancel();
    atualizarBotoes();
    const i = apartirDe === undefined ? estado.pos : apartirDe;
    // Pequena pausa: alguns navegadores ignoram uma fala pedida logo após o cancel()
    setTimeout(() => falarDe(i), 60);
    // Algumas vozes não avisam palavra por palavra: aí só a frase fica marcada
    estado.recebeuPalavra = false;
    clearTimeout(tocar.aviso);
    tocar.aviso = setTimeout(() => {
      if (estado.lendo && !estado.recebeuPalavra) status('Esta voz não avisa palavra por palavra: destaco a frase inteira. As vozes "Microsoft" costumam funcionar melhor.');
    }, 4000);
  }

  // Pausar = parar e lembrar a palavra (o pause() do navegador falha em vários casos)
  function parar() {
    estado.lendo = false;
    estado.geracao++;
    if (sintese) sintese.cancel();
    tela.voltar.hidden = true;
    atualizarBotoes();
  }

  function reiniciarSeLendo() { if (estado.lendo) tocar(estado.pos); }

  tela.tocar.onclick = () => (estado.lendo ? parar() : tocar());

  async function trocarPagina(delta) {
    const continuar = estado.lendo;
    parar();
    if (await irParaPagina(estado.atual + delta) && continuar) tocar(0);
  }
  // ---------- voltar e avançar um trecho (uma frase) ----------
  // Vai para a palavra i da página n. Lendo: continua a voz dali. Pausado: só move a marca.
  async function irParaTrecho(n, i) {
    const continuar = estado.lendo;
    if (n !== estado.atual) {
      if (n < estado.primeira) {
        // página de antes não está na tela: refaz a tela a partir dela
        parar();
        if (await irParaPagina(n, i) && continuar) tocar(i);
        return;
      }
      while (estado.ultima < n) {
        if (!(await anexarProxima())) return;
      }
      estado.atual = n;
      atualizarBotoes();
    }
    if (continuar) { tocar(i); return; }
    const pagina = estado.prontas[n];
    if (pagina) marcarFrase(i, Texto.fimDaFrase(pagina, i));
    destacar(i, true);
  }

  async function trechoProximo() {
    const pagina = estado.prontas[estado.atual];
    if (!pagina) return;
    const fim = Texto.fimDaFrase(pagina, estado.pos);
    if (fim + 1 < pagina.palavras.length) return irParaTrecho(estado.atual, fim + 1);
    if (estado.atual + 1 < estado.fonte.total) return irParaTrecho(estado.atual + 1, 0);
    status('Você já está no último trecho.');
  }

  // Como no player de música: se já passou do começo da frase, volta para o começo dela;
  // se está no começo, volta para a frase de antes (até na página anterior).
  async function trechoAnterior() {
    const pagina = estado.prontas[estado.atual];
    if (!pagina) return;
    const ini = Texto.inicioDaFrase(pagina, estado.pos);
    if (estado.pos - ini >= 2) return irParaTrecho(estado.atual, ini);
    if (ini > 0) return irParaTrecho(estado.atual, Texto.inicioDaFrase(pagina, ini - 1));
    if (estado.atual === 0) { status('Você já está no começo.'); return irParaTrecho(0, 0); }
    try {
      const antes = await prepararPagina(estado.atual - 1);
      return irParaTrecho(estado.atual - 1, Texto.inicioDaFrase(antes, antes.palavras.length - 1));
    } catch (e) {
      status(`Erro na página ${estado.atual}: ${e.message}`);
    }
  }

  tela.pagAnt.onclick = trechoAnterior;
  tela.pagProx.onclick = trechoProximo;

  // Clicar numa palavra (de qualquer página na tela): lê a partir dela
  tela.leitura.addEventListener('click', e => {
    const s = e.target.closest('.pal');
    if (!s) return;
    estado.atual = +s.closest('.pagina').dataset.pag;
    atualizarBotoes();
    tocar(+s.dataset.i);
  });

  // Trocar entre texto e página original, sem perder o lugar da leitura
  tela.modo.onclick = async () => {
    prefs.modo = prefs.modo === 'original' ? 'texto' : 'original';
    salvarPrefs();
    const continuar = estado.lendo;
    parar();
    if (await irParaPagina(estado.atual, estado.pos) && continuar) tocar();
    atualizarBotoes();
  };

  // Atalhos: espaço = ler/pausar; setas = trecho; Shift + setas = página
  document.addEventListener('keydown', e => {
    if (e.target.closest('select, input, textarea, dialog') || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code === 'Space') { e.preventDefault(); if (estado.fonte) tela.tocar.click(); }
    else if (!estado.fonte) return;
    else if (e.key === 'ArrowRight' && e.shiftKey) { if (estado.atual + 1 < estado.fonte.total) trocarPagina(1); }
    else if (e.key === 'ArrowLeft' && e.shiftKey) { if (estado.atual > 0) trocarPagina(-1); }
    else if (e.key === 'ArrowRight') trechoProximo();
    else if (e.key === 'ArrowLeft') trechoAnterior();
    else if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) soltarDaLeitura();
  });
  // Botão com foco + espaço: o navegador "clica" no keyup. Sem isto, o espaço
  // pausava (keydown) e clicava o botão de novo (keyup).
  document.addEventListener('keyup', e => {
    if (e.code === 'Space' && e.target.closest('button')) e.preventDefault();
  });

  // ---------- abrir: botão, arrastar e exemplo ----------
  tela.entrada.onchange = () => { abrirArquivos(tela.entrada.files); tela.entrada.value = ''; };
  let arrastando = 0;
  window.addEventListener('dragenter', e => { if (e.dataTransfer.types.includes('Files')) { arrastando++; tela.soltar.hidden = false; } });
  window.addEventListener('dragleave', () => { if (--arrastando <= 0) { arrastando = 0; tela.soltar.hidden = true; } });
  window.addEventListener('dragover', e => e.preventDefault());
  window.addEventListener('drop', e => {
    e.preventDefault();
    arrastando = 0;
    tela.soltar.hidden = true;
    abrirArquivos(e.dataTransfer.files);
  });

  const EXEMPLO = [
    'Bem-vindo ao Leitor de Livros! Este é um texto de exemplo para você testar.',
    '',
    'Aperte o botão de tocar e escute. Repare que a palavra que está sendo lida fica marcada em amarelo, e a frase inteira ganha um fundo mais claro. É como um karaokê de livro.',
    '',
    'Clique em qualquer palavra deste parágrafo e a leitura começa dali. A barra de espaço pausa e continua. Os botões de voltar e avançar, e as setas do teclado, pulam uma frase por vez.',
    '',
    'Durante a leitura, você pode rolar a página à vontade. Para a tela voltar a acompanhar a voz, toque em "Voltar para a leitura".',
    '',
    'Você pode abrir arquivos em PDF, fotos de páginas e textos simples. Se o PDF for escaneado, o programa reconhece as letras da imagem sozinho. Quando você fechar e abrir o mesmo arquivo de novo, ele lembra onde você parou.',
  ].join('\n');
  tela.exemplo.onclick = () => { parar(); iniciar(Object.assign(fonteDeTexto(EXEMPLO), { nome: 'Exemplo', chave: 'leitor:marca:exemplo' })); };

  // Sair da página no meio da leitura: cala a voz
  window.addEventListener('pagehide', () => { if (sintese) sintese.cancel(); });

  aplicarVisual();
  atualizarBotoes();
  if (new URLSearchParams(location.search).has('exemplo')) tela.exemplo.click();
})();
