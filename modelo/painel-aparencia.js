// Aba Aparência do painel do site: foto (posição e zoom), textos, alinhamento, cores e fonte,
// com prévia ao vivo. Usa $, campoSenha, aviso, limparAviso e abasPainel do painel.js.
(() => {
  const PALETAS = [
    { nome: "Shopee", principal: "#ee4d2d", cartao: "#ffffff", pagina: "#fff5f2" },
    { nome: "Bordô", principal: "#8b2252", cartao: "#fdf2f6", pagina: "#f7e4ec" },
    { nome: "Rosa", principal: "#db2777", cartao: "#ffffff", pagina: "#fdf2f8" },
    { nome: "Marrom", principal: "#7c4a2d", cartao: "#fffaf5", pagina: "#f3e9df" },
    { nome: "Lilás", principal: "#7c3aed", cartao: "#ffffff", pagina: "#f5f3ff" },
    { nome: "Azul", principal: "#2563eb", cartao: "#ffffff", pagina: "#eff6ff" },
    { nome: "Verde", principal: "#15803d", cartao: "#ffffff", pagina: "#f0fdf4" },
    { nome: "Preto", principal: "#111827", cartao: "#ffffff", pagina: "#f3f4f6" },
  ];
  const SISTEMA = `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const LADO_RECORTE = 400; // foto que vai para o site (px)
  const LADO_ORIGINAL = 1200; // maior lado da foto guardada para ajustar depois (px)
  const MAXIMO_ORIGINAL = 650 * 1024;
  const ZOOM_MAXIMO = 4;

  // Textos publicados do "Como funciona?" (modelo/index.html); o passo 3 segue o botão
  const CF_TITULO = "📋 Como funciona?";
  const CF_PASSOS = ["Copie o link do produto na Shopee", "Cole o link no campo acima", null, "Abra o produto — o cupom aparece no carrinho"];
  const semEmoji = (t) => t.replace(/^[^\p{L}\p{N}]+/u, "").trim() || t;
  const passoDoBotao = (botao) => `Clique em "${semEmoji(botao)}"`;
  const comoFuncionaPadrao = (botao) => ({ titulo: CF_TITULO, passos: CF_PASSOS.map((p) => p ?? passoDoBotao(botao)) });
  let botaoAnterior = "";

  let padrao = null;
  let fontes = [];
  const estado = { dados: null, foto: { bmp: null, zoom: 1, cx: 0, cy: 0, alterada: false } };
  const previas = [];

  // ---------- Conversa com o servidor ----------

  async function chamarAparencia(acao, extra = {}) {
    const resp = await fetch("/api/aparencia-admin", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ senha: campoSenha.value, acao, ...extra }),
    });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(dados.erro || "Algo deu errado. Tente de novo.");
    return dados;
  }

  // ---------- Cores ----------

  const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const paraHex = (cs) => "#" + cs.map((c) => Math.round(Math.min(255, Math.max(0, c))).toString(16).padStart(2, "0")).join("");
  const misturar = (a, b, pesoA) => paraHex(rgb(a).map((c, i) => c * pesoA + rgb(b)[i] * (1 - pesoA)));
  const escurecer = (hex, quanto = 0.15) => paraHex(rgb(hex).map((c) => c * (1 - quanto)));
  function luminancia(hex) {
    const [r, g, b] = rgb(hex).map((c) => {
      const v = c / 255;
      return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }
  function contraste(a, b) {
    const [x, y] = [luminancia(a), luminancia(b)].sort((m, n) => n - m);
    return (x + 0.05) / (y + 0.05);
  }

  // ---------- Foto: posição e zoom ----------

  const tela = $("recorte");
  const TAM = 240; // lado da área de ajuste (px na tela)
  const DIAMETRO = 216; // círculo que aparece no site

  function prepararTela(canvas, lado) {
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    canvas.width = Math.round(lado * dpr);
    canvas.height = Math.round(lado * dpr);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingQuality = "high";
    return ctx;
  }
  const ctxRecorte = prepararTela(tela, TAM);

  const escala = () => (DIAMETRO / Math.min(estado.foto.bmp.width, estado.foto.bmp.height)) * estado.foto.zoom;
  const metadeNaFoto = () => DIAMETRO / 2 / escala();

  function prender() {
    const f = estado.foto;
    const meio = metadeNaFoto();
    f.cx = Math.min(Math.max(f.cx, meio), f.bmp.width - meio);
    f.cy = Math.min(Math.max(f.cy, meio), f.bmp.height - meio);
  }

  function desenharRecorte() {
    const f = estado.foto;
    ctxRecorte.fillStyle = "#111";
    ctxRecorte.fillRect(0, 0, TAM, TAM);
    if (!f.bmp) return;
    const s = escala();
    ctxRecorte.drawImage(f.bmp, TAM / 2 - f.cx * s, TAM / 2 - f.cy * s, f.bmp.width * s, f.bmp.height * s);
    ctxRecorte.save();
    ctxRecorte.beginPath();
    ctxRecorte.rect(0, 0, TAM, TAM);
    ctxRecorte.arc(TAM / 2, TAM / 2, DIAMETRO / 2, 0, Math.PI * 2, true);
    ctxRecorte.fillStyle = "rgba(0,0,0,.55)";
    ctxRecorte.fill("evenodd");
    ctxRecorte.beginPath();
    ctxRecorte.arc(TAM / 2, TAM / 2, DIAMETRO / 2, 0, Math.PI * 2);
    ctxRecorte.strokeStyle = "#fff";
    ctxRecorte.lineWidth = 2;
    ctxRecorte.stroke();
    ctxRecorte.restore();
  }

  // Desenha a parte escolhida da foto num quadrado de `lado` px
  function desenharEscolhida(ctx, lado) {
    const f = estado.foto;
    if (!f.bmp) return;
    const meio = metadeNaFoto();
    ctx.drawImage(f.bmp, f.cx - meio, f.cy - meio, meio * 2, meio * 2, 0, 0, lado, lado);
  }

  function aoMudarFoto() {
    estado.foto.alterada = true;
    $("zoom").value = String(estado.foto.zoom);
    desenharRecorte();
    atualizarPrevias();
  }

  function definirZoom(novo) {
    const f = estado.foto;
    if (!f.bmp) return;
    f.zoom = Math.min(Math.max(novo, 1), ZOOM_MAXIMO);
    prender();
    aoMudarFoto();
  }

  function usarFoto(bmp, ajuste) {
    const f = estado.foto;
    f.bmp = bmp;
    f.zoom = ajuste ? ajuste.zoom : 1;
    f.cx = ajuste ? ajuste.x * bmp.width : bmp.width / 2;
    f.cy = ajuste ? ajuste.y * bmp.height : bmp.height / 2;
    prender();
    f.alterada = false;
    $("zoom").value = String(f.zoom);
    desenharRecorte();
  }

  let arrasto = null;
  tela.addEventListener("pointerdown", (e) => {
    if (!estado.foto.bmp) return;
    tela.setPointerCapture(e.pointerId);
    arrasto = { x: e.clientX, y: e.clientY };
  });
  tela.addEventListener("pointermove", (e) => {
    if (!arrasto) return;
    const s = escala();
    estado.foto.cx -= (e.clientX - arrasto.x) / s;
    estado.foto.cy -= (e.clientY - arrasto.y) / s;
    arrasto = { x: e.clientX, y: e.clientY };
    prender();
    aoMudarFoto();
  });
  const soltar = () => (arrasto = null);
  tela.addEventListener("pointerup", soltar);
  tela.addEventListener("pointercancel", soltar);
  tela.addEventListener(
    "wheel",
    (e) => {
      if (!estado.foto.bmp) return;
      e.preventDefault();
      definirZoom(estado.foto.zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08));
    },
    { passive: false },
  );
  $("zoom").addEventListener("input", () => definirZoom(Number($("zoom").value)));
  $("zoomMenos").addEventListener("click", () => definirZoom(estado.foto.zoom - 0.2));
  $("zoomMais").addEventListener("click", () => definirZoom(estado.foto.zoom + 0.2));
  $("centralizar").addEventListener("click", () => {
    const f = estado.foto;
    if (!f.bmp) return;
    f.cx = f.bmp.width / 2;
    f.cy = f.bmp.height / 2;
    prender();
    aoMudarFoto();
  });
  $("arquivoFoto").addEventListener("change", async () => {
    const arquivo = $("arquivoFoto").files[0];
    $("arquivoFoto").value = "";
    if (!arquivo) return;
    limparAviso();
    try {
      if (!arquivo.type.startsWith("image/")) throw new Error();
      const bmp = await createImageBitmap(arquivo);
      usarFoto(bmp, null);
      aoMudarFoto();
    } catch (e) {
      aviso("Não consegui abrir essa foto. Use uma foto JPG ou PNG.", "erro");
    }
  });

  async function emBase64(canvas, qualidade) {
    const blob = await new Promise((ok) => canvas.toBlob(ok, "image/jpeg", qualidade));
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return { base64: btoa(bin), tamanho: bytes.length };
  }

  async function fotoParaEnviar() {
    const f = estado.foto;
    const recorte = document.createElement("canvas");
    recorte.width = recorte.height = LADO_RECORTE;
    const ctx = recorte.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    desenharEscolhida(ctx, LADO_RECORTE);

    // Guarda a foto inteira (menor) para dar para ajustar de novo depois
    let lado = LADO_ORIGINAL;
    let original;
    for (let tentativa = 0; tentativa < 6; tentativa++) {
      const fator = Math.min(1, lado / Math.max(f.bmp.width, f.bmp.height));
      const c = document.createElement("canvas");
      c.width = Math.round(f.bmp.width * fator);
      c.height = Math.round(f.bmp.height * fator);
      const cx = c.getContext("2d");
      cx.imageSmoothingQuality = "high";
      cx.drawImage(f.bmp, 0, 0, c.width, c.height);
      original = await emBase64(c, 0.85);
      if (original.tamanho <= MAXIMO_ORIGINAL) break;
      lado = Math.round(lado * 0.8);
    }
    return {
      recorte: (await emBase64(recorte, 0.9)).base64,
      original: original.base64,
      ajuste: { zoom: f.zoom, x: f.cx / f.bmp.width, y: f.cy / f.bmp.height },
    };
  }

  // ---------- Formulário ----------

  function lerFormulario() {
    return {
      titulo: $("aTitulo").value,
      subtitulo: $("aSub").value,
      texto_botao: $("aBotao").value,
      faixa: $("aFaixa").checked,
      texto_faixa: $("aTextoFaixa").value,
      como_funciona: { titulo: $("cfTitulo").value, passos: [1, 2, 3, 4].map((n) => $(`cfPasso${n}`).value) },
      alinhamento: estado.dados.alinhamento,
      fonte: estado.dados.fonte,
      cores: { principal: $("corPrincipal").value, cartao: $("corCartao").value, pagina: $("corPagina").value },
    };
  }

  function preencherFormulario(d) {
    estado.dados = JSON.parse(JSON.stringify(d));
    $("aTitulo").value = d.titulo;
    $("aSub").value = d.subtitulo;
    $("aBotao").value = d.texto_botao;
    $("aFaixa").checked = d.faixa;
    $("aTextoFaixa").value = d.texto_faixa;
    const cf = d.como_funciona || comoFuncionaPadrao(d.texto_botao);
    $("cfTitulo").value = cf.titulo;
    cf.passos.forEach((p, i) => ($(`cfPasso${i + 1}`).value = p));
    botaoAnterior = d.texto_botao;
    $("corPrincipal").value = d.cores.principal;
    $("corCartao").value = d.cores.cartao;
    $("corPagina").value = d.cores.pagina;
    atualizarTudo();
  }

  function atualizarTudo() {
    Object.assign(estado.dados, lerFormulario());
    const d = estado.dados;
    $("aTextoFaixa").disabled = !d.faixa;
    for (const b of document.querySelectorAll("#alinhamento button")) b.classList.toggle("sel", b.dataset.alinhamento === d.alinhamento);
    for (const b of document.querySelectorAll("#fontes .fonte")) b.classList.toggle("sel", b.dataset.fonte === d.fonte);
    for (const b of document.querySelectorAll("#paletas .pal")) {
      const p = PALETAS[Number(b.dataset.paleta)];
      b.classList.toggle("sel", p.principal === d.cores.principal && p.cartao === d.cores.cartao && p.pagina === d.cores.pagina);
    }
    $("hexPrincipal").textContent = d.cores.principal.toUpperCase();
    $("hexCartao").textContent = d.cores.cartao.toUpperCase();
    $("hexPagina").textContent = d.cores.pagina.toUpperCase();
    for (const b of document.querySelectorAll("#fontes .aa")) b.textContent = d.titulo.split("\n")[0] || "Abc";
    atualizarPrevias();
  }

  // Passo 3 acompanha o botão enquanto ainda for o texto automático
  $("aBotao").addEventListener("input", () => {
    if ($("cfPasso3").value === passoDoBotao(botaoAnterior)) $("cfPasso3").value = passoDoBotao($("aBotao").value);
    botaoAnterior = $("aBotao").value;
  });
  for (const id of ["aTitulo", "aSub", "aBotao", "aTextoFaixa", "cfTitulo", "cfPasso1", "cfPasso2", "cfPasso3", "cfPasso4", "corPrincipal", "corCartao", "corPagina"]) $(id).addEventListener("input", atualizarTudo);
  $("aFaixa").addEventListener("change", atualizarTudo);
  for (const b of document.querySelectorAll("#alinhamento button")) {
    b.addEventListener("click", () => {
      estado.dados.alinhamento = b.dataset.alinhamento;
      atualizarTudo();
    });
  }

  function montarPaletas() {
    const area = $("paletas");
    area.textContent = "";
    PALETAS.forEach((p, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "pal";
      b.dataset.paleta = String(i);
      const bolas = document.createElement("span");
      bolas.className = "bolas";
      for (const c of [p.principal, p.pagina]) {
        const bola = document.createElement("i");
        bola.style.background = c;
        bolas.append(bola);
      }
      b.append(bolas, document.createTextNode(p.nome));
      b.addEventListener("click", () => {
        $("corPrincipal").value = p.principal;
        $("corCartao").value = p.cartao;
        $("corPagina").value = p.pagina;
        atualizarTudo();
      });
      area.append(b);
    });
  }

  const familiaDe = (id) => {
    const f = fontes.find((x) => x.id === id);
    return f && f.familia ? `"${f.familia}", ${SISTEMA}` : SISTEMA;
  };

  function montarFontes() {
    const area = $("fontes");
    area.textContent = "";
    for (const f of fontes) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "fonte";
      b.dataset.fonte = f.id;
      const aa = document.createElement("span");
      aa.className = "aa";
      aa.style.fontFamily = familiaDe(f.id);
      const nome = document.createElement("small");
      nome.textContent = f.nome;
      b.append(aa, nome);
      b.addEventListener("click", () => {
        estado.dados.fonte = f.id;
        atualizarTudo();
      });
      area.append(b);
    }
  }

  // ---------- Prévia ----------

  function montarPrevia(area) {
    area.textContent = "";
    const site = document.createElement("div");
    site.className = "site";
    const cx = document.createElement("div");
    cx.className = "cx";
    const foto = document.createElement("canvas");
    const titulo = document.createElement("h3");
    const sub = document.createElement("p");
    const faixa = document.createElement("div");
    faixa.className = "faixa";
    const campo = document.createElement("div");
    campo.className = "campo";
    campo.textContent = "Cole aqui o link do produto...";
    const botao = document.createElement("div");
    botao.className = "bt";
    cx.append(foto, titulo, sub, faixa, campo, botao);
    site.append(cx);
    area.append(site);
    previas.push({ site, cx, foto, ctx: prepararTela(foto, 72), titulo, sub, faixa, botao });
  }

  function atualizarPrevias() {
    const d = estado.dados;
    if (!d) return;
    const escura = escurecer(d.cores.principal);
    const lado = { esquerda: "left", centro: "center", direita: "right" }[d.alinhamento];
    const margem = { esquerda: "0 auto 10px 0", centro: "0 auto 10px", direita: "0 0 10px auto" }[d.alinhamento];
    for (const p of previas) {
      p.site.style.background = d.cores.pagina;
      p.cx.style.background = d.cores.cartao;
      p.foto.style.borderColor = d.cores.principal;
      p.foto.style.margin = margem;
      p.titulo.style.color = d.cores.principal;
      p.titulo.style.fontFamily = familiaDe(d.fonte);
      p.titulo.style.textAlign = lado;
      p.sub.style.textAlign = lado;
      p.titulo.textContent = "";
      d.titulo.split("\n").forEach((linha, i) => {
        if (i) p.titulo.append(document.createElement("br"));
        p.titulo.append(document.createTextNode(linha));
      });
      p.sub.textContent = d.subtitulo;
      p.faixa.textContent = d.texto_faixa;
      p.faixa.style.display = d.faixa ? "block" : "none";
      p.faixa.style.background = misturar(d.cores.principal, d.cores.cartao, 0.08);
      p.faixa.style.color = escura;
      p.botao.textContent = d.texto_botao;
      p.botao.style.background = d.cores.principal;
      p.botao.style.fontFamily = familiaDe(d.fonte);
      p.ctx.clearRect(0, 0, 72, 72);
      desenharEscolhida(p.ctx, 72);
    }
  }

  // ---------- Carregar, salvar e voltar ao original ----------

  async function carregarFoto(foto) {
    const endereco = foto ? `/api/foto?tipo=original&v=${encodeURIComponent(foto.versao)}` : "/foto.jpg";
    try {
      const resp = await fetch(endereco);
      if (!resp.ok) throw new Error();
      usarFoto(await createImageBitmap(await resp.blob()), foto ? foto.ajuste : null);
    } catch (e) {
      estado.foto.bmp = null;
      desenharRecorte();
    }
  }

  async function carregarAparencia() {
    const r = await chamarAparencia("ler");
    padrao = r.padrao;
    fontes = r.fontes;
    if (!previas.length) {
      montarPrevia($("previaMovel"));
      montarPrevia($("previaLado"));
      montarPaletas();
    }
    montarFontes();
    await carregarFoto(r.foto);
    preencherFormulario(r.dados || padrao);
  }

  function avisosDeLeitura(d) {
    const avisos = [];
    if (contraste("#ffffff", d.cores.principal) < 3) avisos.push("o texto branco do botão fica difícil de ler na cor principal");
    if (contraste(d.cores.principal, d.cores.cartao) < 3) avisos.push("o título fica difícil de ler no fundo do cartão");
    return avisos;
  }

  $("salvarAparencia").addEventListener("click", async () => {
    limparAviso();
    const d = lerFormulario();
    const avisos = avisosDeLeitura(d);
    if (avisos.length && !window.confirm(`Atenção: ${avisos.join(" e ")}. Salvar mesmo assim?`)) return;
    $("salvarAparencia").disabled = true;
    try {
      const extra = { dados: d };
      if (estado.foto.alterada && estado.foto.bmp) extra.foto = await fotoParaEnviar();
      await chamarAparencia("salvar", extra);
      estado.foto.alterada = false;
      aviso("Pronto! O site já está com a aparência nova.", "ok");
    } catch (e) {
      aviso(e.message, "erro");
    }
    $("salvarAparencia").disabled = false;
  });

  $("voltarOriginal").addEventListener("click", async () => {
    limparAviso();
    if (!window.confirm("Voltar o site para a aparência original? O que foi mudado aqui, inclusive a foto, é desfeito.")) return;
    $("voltarOriginal").disabled = true;
    try {
      await chamarAparencia("original");
      await carregarAparencia();
      aviso("O site voltou para a aparência original.", "ok");
    } catch (e) {
      aviso(e.message, "erro");
    }
    $("voltarOriginal").disabled = false;
  });

  abasPainel.push({ nome: "aparencia", carregar: carregarAparencia });
})();
