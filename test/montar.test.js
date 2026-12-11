// Testes do montador de sites por cliente (scripts/montar.js).
// Rodar com: npm test

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { montar, ConfigInvalida } = require("../scripts/montar.js");

const RAIZ_REAL = path.join(__dirname, "..");
const BASE = JSON.parse(fs.readFileSync(path.join(RAIZ_REAL, "clientes/exemplo/config.json"), "utf8"));
const FOTO = fs.readFileSync(path.join(RAIZ_REAL, "clientes/exemplo/foto.jpg"));

// Cria um projeto temporário com o modelo real e um cliente com a config dada
function projeto(config, { foto = FOTO, cliente = "teste" } = {}) {
  const raiz = fs.mkdtempSync(path.join(os.tmpdir(), "montar-"));
  fs.cpSync(path.join(RAIZ_REAL, "modelo"), path.join(raiz, "modelo"), { recursive: true });
  const pasta = path.join(raiz, "clientes", cliente);
  fs.mkdirSync(pasta, { recursive: true });
  fs.writeFileSync(path.join(pasta, "config.json"), typeof config === "string" ? config : JSON.stringify(config));
  if (foto) fs.writeFileSync(path.join(pasta, "foto.jpg"), foto);
  return raiz;
}

function montarCom(config, opcoes = {}) {
  const raiz = projeto(config, opcoes);
  const destino = montar(opcoes.cliente || "teste", { raiz, publicar: opcoes.publicar });
  return {
    html: fs.readFileSync(path.join(destino, "public/index.html"), "utf8"),
    wrangler: JSON.parse(fs.readFileSync(path.join(destino, "wrangler.jsonc"), "utf8")),
    destino,
  };
}

const com = (mudancas) => ({ ...structuredClone(BASE), ...mudancas });

test("monta os clientes do repositório sem sobrar marcador", () => {
  for (const cliente of fs.readdirSync(path.join(RAIZ_REAL, "clientes"))) {
    const saida = fs.mkdtempSync(path.join(os.tmpdir(), "dist-"));
    const destino = montar(cliente, { saida });
    const html = fs.readFileSync(path.join(destino, "public/index.html"), "utf8");
    assert.ok(!html.includes("{{"), `${cliente}: sobrou marcador`);
    assert.ok(!html.includes("FAIXA_CUPONS"), `${cliente}: sobrou marcador da faixa`);
    for (const arquivo of ["app.js", "_headers", "foto.jpg"]) {
      assert.ok(fs.existsSync(path.join(destino, "public", arquivo)), `${cliente}: falta ${arquivo}`);
    }
  }
});

test("textos e cores do cliente vão pra página", () => {
  const { html, wrangler } = montarCom(com({ titulo: "Links da Fulana", subtitulo: "Sub", texto_botao: "Gerar!", cores: { principal: "#123456", escura: "#000000", fundo: "#ffffff" }, sub_id: "fulana1" }));
  assert.ok(html.includes("<title>Links da Fulana</title>"));
  assert.ok(html.includes("<h1>Links da Fulana</h1>"));
  assert.ok(html.includes('<button id="btn">Gerar!</button>'));
  assert.ok(html.includes("--laranja: #123456;"));
  assert.equal(wrangler.name, BASE.cloudflare.nome_projeto);
});

test("tipo workers: wrangler.jsonc de Worker com SUB_ID nas vars", () => {
  const { wrangler, destino } = montarCom(com({ sub_id: "fulana1", cloudflare: { ...BASE.cloudflare, tipo: "workers" } }));
  assert.equal(wrangler.main, "../../src/worker.js");
  assert.equal(wrangler.vars.SUB_ID, "fulana1");
  assert.deepEqual(wrangler.assets.run_worker_first, ["/api/*"]);
  assert.equal(wrangler.ratelimits[0].name, "LIMITADOR");
  assert.ok(!fs.existsSync(path.join(destino, "functions")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))).tipo, "workers");
});

test("tipo pages: wrangler.jsonc de Pages e função com o SUB_ID do cliente", () => {
  const { wrangler, destino } = montarCom(com({ sub_id: "fulana1", cloudflare: { ...BASE.cloudflare, tipo: "pages" } }));
  assert.equal(wrangler.pages_build_output_dir, "./public");
  assert.equal(wrangler.main, undefined);
  // Pages recusa a publicação se a configuração tiver "ratelimits"
  assert.equal(wrangler.ratelimits, undefined);
  const funcao = fs.readFileSync(path.join(destino, "functions/api/converter.js"), "utf8");
  assert.ok(funcao.includes('const SUB_ID = "fulana1";'));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))), {
    conta: BASE.cloudflare.conta,
    tipo: "pages",
    nome: BASE.cloudflare.nome_projeto,
    account_id: BASE.cloudflare.account_id,
    sorteio_banco: null,
    sorteios_banco: null,
  });
});

test("função do Pages gerada converte de verdade usando o SUB_ID do cliente", async () => {
  const raiz = projeto(com({ sub_id: "subDoCliente", cloudflare: { ...BASE.cloudflare, tipo: "pages" } }), { cliente: "teste-funcao" });
  const saida = fs.mkdtempSync(path.join(os.tmpdir(), "dist-"));
  try {
    const destino = montar("teste-funcao", { raiz, saida });
    // Fora do repositório o import relativo não acha src/; aponta pro src/ real só neste teste
    const arquivo = path.join(destino, "functions/api/converter.js");
    fs.writeFileSync(arquivo, fs.readFileSync(arquivo, "utf8").replace("../../../../src/converter.js", path.join(RAIZ_REAL, "src/converter.js")));
    const { onRequest } = await import(arquivo);
    let query;
    global.fetch = async (url, opts) => {
      query = JSON.parse(opts.body).query;
      return new Response(JSON.stringify({ data: { generateShortLink: { shortLink: "https://s.shopee.com.br/OK" } } }));
    };
    const request = new Request("https://fulana.pages.dev/api/converter", {
      method: "POST",
      headers: { "content-type": "application/json", "cf-connecting-ip": "1.2.3.4" },
      body: JSON.stringify({ link: "https://shopee.com.br/a-i.1.2" }),
    });
    const resposta = await onRequest({ request, env: { SHOPEE_APP_ID: "a", SHOPEE_SECRET: "b", SUB_ID: "tentativa-de-troca" } });
    assert.equal(resposta.status, 200);
    assert.ok(query.includes('subIds:["subDoCliente"]'), query);
  } finally {
    fs.rmSync(saida, { recursive: true, force: true });
  }
});

test("faixa de cupons liga e desliga", () => {
  const ligada = montarCom(com({ mostrar_faixa_cupons: true, texto_faixa_cupons: "Últimos cupons!" })).html;
  assert.ok(ligada.includes('<div class="urgencia">Últimos cupons!</div>'));
  const desligada = montarCom(com({ mostrar_faixa_cupons: false, texto_faixa_cupons: "Últimos cupons!" })).html;
  assert.ok(!desligada.includes('class="urgencia"'));
  assert.ok(!desligada.includes("Últimos cupons!"));
});

test("faixa ligada exige texto", () => {
  assert.throws(() => montarCom(com({ mostrar_faixa_cupons: true, texto_faixa_cupons: "  " })), ConfigInvalida);
});

test("textos com HTML/JS são escapados (sem XSS pela config)", () => {
  const ataque = `"><script>alert(1)</script><img src=x onerror=alert(2)>'`;
  const { html } = montarCom(com({ titulo: ataque, subtitulo: ataque, descricao: ataque, texto_botao: ataque.slice(0, 40), nome: ataque, mostrar_faixa_cupons: true, texto_faixa_cupons: ataque }));
  assert.ok(!html.includes("<script>alert"));
  assert.ok(!html.includes("<img src=x"));
  assert.ok(!/content="[^"]*"><script/.test(html));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;"));
  // única tag <script> é a do app.js
  assert.equal((html.match(/<script/g) || []).length, 1);
});

test("título com \\n (quebra de linha) quebra a linha na página e vira ' • ' na aba", () => {
  const { html } = montarCom(com({ titulo: "Gerador de Links Shopee\nNathy <Z>" }));
  assert.ok(html.includes("<h1>Gerador de Links Shopee<br>Nathy &lt;Z&gt;</h1>"), html.match(/<h1>.*<\/h1>/)[0]);
  assert.ok(html.includes("<title>Gerador de Links Shopee • Nathy &lt;Z&gt;</title>"));
  assert.ok(html.includes('<meta property="og:title" content="Gerador de Links Shopee • Nathy &lt;Z&gt;">'));
  assert.equal((html.match(/<h1>.*<\/h1>/)[0].match(/<br>/g) || []).length, 1);
  assert.throws(() => montarCom(com({ titulo: "a\nb\nc" })), /quebra de linha/);
});

test("fonte opcional: sem o campo usa a padrão; com fredoka copia os arquivos e aplica na página", () => {
  const padrao = montarCom(com({}));
  assert.ok(!padrao.html.includes("@font-face"));
  assert.ok(!fs.existsSync(path.join(padrao.destino, "public/fontes")));

  const { html, destino } = montarCom(com({ fonte: "fredoka" }));
  for (const peso of [400, 600, 700]) {
    const arquivo = `fredoka-latin-${peso}-normal.woff2`;
    assert.ok(html.includes(`url("fontes/${arquivo}")`), arquivo);
    const bytes = fs.readFileSync(path.join(destino, "public/fontes", arquivo));
    assert.equal(bytes.subarray(0, 4).toString(), "wOF2", `${arquivo} não é woff2`);
  }
  assert.ok(html.includes('body, button, input { font-family: "Fredoka"'));
});

test("fonte desconhecida ou com CSS embutido é recusada", () => {
  for (const fonte of ["Fredoka", "comic", "fredoka; } body { display:none", "../fredoka", "", 1]) {
    assert.throws(() => montarCom(com({ fonte })), ConfigInvalida, String(fonte));
  }
});

test("cabeçalhos de segurança permitem só fontes do próprio site", () => {
  const headers = fs.readFileSync(path.join(RAIZ_REAL, "modelo/_headers"), "utf8");
  assert.ok(headers.includes("font-src 'self'"));
  assert.ok(headers.includes("default-src 'none'"));
});

test("cores opcionais: fundo da página e faixa de cupons", () => {
  const padrao = montarCom(com({}));
  assert.ok(!/--fundo-pagina:|--faixa-fundo:|--faixa-texto:/.test(padrao.html));

  const { html } = montarCom(com({ cores: { ...BASE.cores, fundo_pagina: "#2e1605", faixa_fundo: "#341a06", faixa_texto: "#ffffff" } }));
  assert.ok(html.includes("--fundo-pagina: #2e1605;"));
  assert.ok(html.includes("--faixa-fundo: #341a06;"));
  assert.ok(html.includes("--faixa-texto: #ffffff;"));
  assert.ok(html.includes("background: var(--fundo-pagina, var(--fundo));"));

  for (const valor of ["red", "#fff", "#000000; } body { display:none"]) {
    assert.throws(() => montarCom(com({ cores: { ...BASE.cores, faixa_texto: valor } })), ConfigInvalida, valor);
  }
  assert.throws(() => montarCom(com({ cores: { ...BASE.cores, fundo_paginaa: "#000000" } })), /Campo desconhecido/);
});

const SORTEIO = { selo: "🎁 SORTEIO", titulo: "Comprou pelo meu link?", texto: "Registre o pedido." };

test("sorteio desligado: nada de formulário, área do dono, funções nem banco", () => {
  const { html, destino } = montarCom(com({ cloudflare: { ...BASE.cloudflare, tipo: "pages" } }));
  assert.ok(!html.includes("sorteioForm"));
  assert.ok(!html.includes("<!--SORTEIO") && !html.includes("SORTEIO_"));
  assert.ok(!fs.existsSync(path.join(destino, "public/sorteio-admin.html")));
  assert.ok(!fs.existsSync(path.join(destino, "functions/api/sorteio.js")));
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))).sorteio_banco, null);
});

test("sorteio ligado: formulário, área do dono, funções e nome do banco", () => {
  const { html, destino } = montarCom(com({ nome: "fulana", sorteio: SORTEIO, cloudflare: { ...BASE.cloudflare, tipo: "pages", nome_projeto: "fulana" } }));
  assert.ok(html.includes('id="sorteioForm"'));
  assert.ok(html.includes("<h2>Comprou pelo meu link?</h2>"));
  assert.ok(html.includes('placeholder="Insira seu nome completo"'));
  assert.ok(html.includes("Autorizo fulana a usar"));
  assert.ok(!html.includes("Ver o regulamento"), "sem regulamento, sem link");
  assert.ok(!html.includes("{{") && !html.includes("SORTEIO_"));
  for (const arquivo of ["public/sorteio-admin.html", "public/sorteio-admin.js", "functions/api/sorteio.js", "functions/api/sorteio-admin.js"]) {
    assert.ok(fs.existsSync(path.join(destino, arquivo)), arquivo);
  }
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))).sorteio_banco, "sorteio-fulana");
});

test("painel de sorteios: quadro, painel, funções com o SITE e banco da conta", () => {
  const { html, destino } = montarCom(com({ nome: "fulana", sorteio_painel: true, cloudflare: { ...BASE.cloudflare, tipo: "pages", nome_projeto: "fulana" } }));
  assert.ok(html.includes('id="sorteioPainel"'));
  assert.ok(html.includes('data-endpoint="/api/sorteios"'));
  assert.ok(html.includes("Autorizo fulana a usar"));
  assert.ok(!html.includes("<!--SORTEIO") && !html.includes("{{"));
  const painel = fs.readFileSync(path.join(destino, "public/painel.html"), "utf8");
  assert.ok(painel.includes("sorteios-admin.js") && painel.includes("Começar um sorteio novo"));
  assert.ok(!painel.includes("painel-aparencia.js") && !painel.includes('id="aba-aparencia"'), "sem a aba Aparência");
  assert.ok(!painel.includes('class="abas"'), "uma aba só: sem os botões de abas");
  assert.ok(!painel.includes("<!--"), "sem marcador sobrando");
  assert.ok(fs.existsSync(path.join(destino, "public/sorteios-admin.js")));
  assert.ok(fs.existsSync(path.join(destino, "public/painel.js")));
  assert.ok(!fs.existsSync(path.join(destino, "public/sorteio-admin.html")), "o painel novo fica em /painel");
  assert.ok(!fs.existsSync(path.join(destino, "functions/index.js")), "sem aparência, a página inicial não passa por função");
  for (const arquivo of ["sorteios.js", "sorteios-admin.js"]) {
    const codigo = fs.readFileSync(path.join(destino, "functions/api", arquivo), "utf8");
    assert.ok(codigo.includes('const SITE = "fulana";'), arquivo);
  }
  assert.ok(!fs.existsSync(path.join(destino, "functions/api/sorteio.js")), "sem as funções do modo antigo");
  const trocaSenha = fs.readFileSync(path.join(destino, "functions/api/painel-senha.js"), "utf8");
  assert.ok(trocaSenha.includes('const SITE = "fulana";') && trocaSenha.includes("tratarSenhaPainel"));
  assert.ok(painel.includes('id="abrirTrocaSenha"') && painel.includes('id="trocaSenha"'));
  const pub = JSON.parse(fs.readFileSync(path.join(destino, "publicar.json")));
  assert.equal(pub.sorteios_banco, "sorteios");
  assert.equal(pub.sorteio_banco, null);
});

test("painel e modo antigo não podem ser ligados juntos", () => {
  assert.throws(() => montarCom(com({ sorteio: SORTEIO, sorteio_painel: true })), /não os dois/);
  assert.throws(() => montarCom(com({ sorteio_painel: "sim" })), ConfigInvalida);
});

test("modo antigo continua igual: sem o quadro do painel, mesmas funções e banco", () => {
  const { html, destino } = montarCom(com({ sorteio: { ...SORTEIO, base: "dezembro" }, cloudflare: { ...BASE.cloudflare, tipo: "pages", nome_projeto: "vegrassi" } }));
  assert.ok(!html.includes("sorteioPainel"));
  assert.ok(!html.includes("data-endpoint"), "o formulário antigo continua mandando para /api/sorteio");
  assert.ok(fs.readFileSync(path.join(destino, "functions/api/sorteio.js"), "utf8").includes("tratarInscricao"));
  assert.ok(!fs.existsSync(path.join(destino, "functions/api/sorteios.js")));
  assert.ok(!fs.existsSync(path.join(destino, "functions/api/painel-senha.js")), "a Vegrassi não ganha a troca de senha");
  const pub = JSON.parse(fs.readFileSync(path.join(destino, "publicar.json")));
  assert.equal(pub.sorteio_banco, "sorteio-vegrassi-dezembro");
  assert.equal(pub.sorteios_banco, null);
});

test("sorteio: \"base\" nova vira um banco novo; inválida é recusada", () => {
  const { destino } = montarCom(com({ sorteio: { ...SORTEIO, base: "dezembro" }, cloudflare: { ...BASE.cloudflare, nome_projeto: "fulana" } }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))).sorteio_banco, "sorteio-fulana-dezembro");
  for (const base of ["Dezembro", "dez embro", "-dez", "a".repeat(31), ""]) {
    assert.throws(() => montarCom(com({ sorteio: { ...SORTEIO, base } })), ConfigInvalida, base);
  }
});

test("sorteio: regulamento opcional e validado, textos escapados", () => {
  const { html } = montarCom(com({ sorteio: { ...SORTEIO, titulo: "<script>x</script>", regulamento: "https://exemplo.com/regras" } }));
  assert.ok(html.includes('href="https://exemplo.com/regras"'));
  assert.ok(html.includes("&lt;script&gt;x&lt;/script&gt;"));
  for (const regulamento of ["javascript:alert(1)", "http://exemplo.com", 'https://x.com/"onmouseover=1', ""]) {
    assert.throws(() => montarCom(com({ sorteio: { ...SORTEIO, regulamento } })), ConfigInvalida, regulamento);
  }
  assert.throws(() => montarCom(com({ sorteio: { ...SORTEIO, premio: "x" } })), /Campo desconhecido "sorteio.premio"/);
  assert.throws(() => montarCom(com({ sorteio: { selo: "x", texto: "" } })), /Falta o campo "sorteio.titulo"/);
  assert.throws(() => montarCom(com({ __opcional: true })), /Campo desconhecido/);
});

test("marcadores {{...}} digitados no texto não são processados de novo", () => {
  const { html } = montarCom(com({ titulo: "{{COR_PRINCIPAL}} $1 $& {{X}}" }));
  assert.ok(html.includes("<h1>{{COR_PRINCIPAL}} $1 $&amp; {{X}}</h1>"));
});

test("cor fora do formato #RRGGBB é recusada (sem injeção de CSS)", () => {
  for (const principal of ["red", "#fff", "#ee4d2d;} body{display:none", "#ee4d2dzz", "url(x)", "", 123]) {
    assert.throws(() => montarCom(com({ cores: { ...BASE.cores, principal } })), ConfigInvalida, String(principal));
  }
});

test("sub_id, tipo, nome do projeto e account_id são validados", () => {
  for (const sub_id of ["com espaço", "acentuação", "a-b", "", "x".repeat(101)]) {
    assert.throws(() => montarCom(com({ sub_id })), ConfigInvalida, sub_id);
  }
  for (const nome_projeto of ["Maiusculo", "-comeca", "termina-", "tem_underline", "a".repeat(59), "../x", ""]) {
    assert.throws(() => montarCom(com({ cloudflare: { ...BASE.cloudflare, nome_projeto } })), ConfigInvalida, nome_projeto);
  }
  for (const conta of ["Clientes", "outra", "", null]) {
    assert.throws(() => montarCom(com({ cloudflare: { ...BASE.cloudflare, conta } })), ConfigInvalida, String(conta));
  }
  for (const tipo of ["Pages", "vercel", "", true]) {
    assert.throws(() => montarCom(com({ cloudflare: { ...BASE.cloudflare, tipo } })), ConfigInvalida, String(tipo));
  }
  for (const account_id of ["123", "G".repeat(32), "a".repeat(33)]) {
    assert.throws(() => montarCom(com({ cloudflare: { ...BASE.cloudflare, account_id } })), ConfigInvalida, account_id);
  }
});

test("publicar exige account_id; com ele, vai pro wrangler", () => {
  assert.throws(() => montarCom(com({ cloudflare: { ...BASE.cloudflare, account_id: "" } }), { publicar: true }), /account_id/);
  const id = "0123456789abcdef0123456789abcdef";
  const workers = montarCom(com({ cloudflare: { ...BASE.cloudflare, tipo: "workers", account_id: id } }), { publicar: true });
  assert.equal(workers.wrangler.account_id, id);
  const pages = montarCom(com({ cloudflare: { ...BASE.cloudflare, tipo: "pages", account_id: id } }), { publicar: true });
  assert.equal(JSON.parse(fs.readFileSync(path.join(pages.destino, "publicar.json"))).account_id, id);
});

test("campo faltando, sobrando ou com tipo errado é recusado", () => {
  const semTitulo = com({});
  delete semTitulo.titulo;
  assert.throws(() => montarCom(semTitulo), /Falta o campo "titulo"/);
  assert.throws(() => montarCom(com({ titlo: "x" })), /Campo desconhecido "titlo"/);
  assert.throws(() => montarCom(com({ mostrar_faixa_cupons: "sim" })), ConfigInvalida);
  assert.throws(() => montarCom(com({ cores: "laranja" })), ConfigInvalida);
  assert.throws(() => montarCom(com({ titulo: "x".repeat(81) })), ConfigInvalida);
  assert.throws(() => montarCom("{ isso não é json"), /JSON válido/);
  assert.throws(() => montarCom("[]"), ConfigInvalida);
});

test("foto precisa ser JPEG de verdade e pequena", () => {
  assert.throws(() => montarCom(com({}), { foto: null }), /Falta a foto/);
  assert.throws(() => montarCom(com({}), { foto: Buffer.from("<svg onload=alert(1)>") }), /JPEG/);
  const grande = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(1024 * 1024 + 1)]);
  assert.throws(() => montarCom(com({}), { foto: grande }), /reduza/);
});

test("nome de cliente não permite sair da pasta clientes/", () => {
  const raiz = projeto(com({}));
  for (const cliente of ["../modelo", "..", "/etc", "a/b", "", undefined, "Teste"]) {
    assert.throws(() => montar(cliente, { raiz }), ConfigInvalida, String(cliente));
  }
});

test("aparência no painel: abas, funções com SITE e padrão, fontes e banco", () => {
  const titulo = "Achadinhos\nda Bia";
  const { html, destino } = montarCom(
    com({ nome: "bia", titulo, sorteio_painel: true, aparencia_painel: true, fonte: "fredoka", cloudflare: { ...BASE.cloudflare, tipo: "pages", nome_projeto: "bia" } }),
  );
  assert.ok(!html.includes("{{"));
  const painel = fs.readFileSync(path.join(destino, "public/painel.html"), "utf8");
  for (const trecho of ['class="abas"', 'id="aba-aparencia"', 'id="aba-sorteios"', "painel-aparencia.js", "sorteios-admin.js", "fontes/painel/lora-latin-700-normal.woff2"]) {
    assert.ok(painel.includes(trecho), trecho);
  }
  assert.ok(!painel.includes("<!--"));
  assert.equal(painel.split("<style>").length, 2, "um bloco de estilo só");
  assert.equal(painel.split("</style>").length, 2, "um fechamento de estilo só");
  assert.ok(painel.indexOf("painel-aparencia.js") < painel.indexOf("sorteios-admin.js"), "Aparência é a primeira aba");
  const { FONTES_PAINEL } = require("../scripts/montar.js");
  for (const { arquivo } of Object.values(FONTES_PAINEL)) assert.ok(fs.existsSync(path.join(destino, "public/fontes/painel", arquivo)), arquivo);
  assert.ok(fs.existsSync(path.join(destino, "public/fontes/fredoka-latin-400-normal.woff2")), "a fonte do config continua");
  const index = fs.readFileSync(path.join(destino, "functions/index.js"), "utf8");
  assert.ok(index.includes('const SITE = "bia";') && index.includes("aplicarAparencia") && index.includes('"../../../src/aparencia.js"'));
  const adminCodigo = fs.readFileSync(path.join(destino, "functions/api/aparencia-admin.js"), "utf8");
  const padrao = JSON.parse(adminCodigo.match(/const PADRAO = (.*);\n/)[1]);
  assert.equal(padrao.titulo, titulo);
  assert.equal(padrao.fonte, "fredoka");
  assert.equal(padrao.alinhamento, "centro");
  assert.equal(padrao.cores.cartao, "#ffffff");
  assert.equal(padrao.cores.principal, BASE.cores.principal.toLowerCase());
  assert.ok(fs.readFileSync(path.join(destino, "functions/api/foto.js"), "utf8").includes('const SITE = "bia";'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))).sorteios_banco, "sorteios");
});

test("aparência sem sorteios: só a aba Aparência, mesmo banco do painel", () => {
  const { destino } = montarCom(com({ aparencia_painel: true, cloudflare: { ...BASE.cloudflare, tipo: "pages" } }));
  const painel = fs.readFileSync(path.join(destino, "public/painel.html"), "utf8");
  assert.ok(painel.includes('id="aba-aparencia"') && !painel.includes('id="aba-sorteios"') && !painel.includes('class="abas"'));
  assert.ok(!fs.existsSync(path.join(destino, "public/sorteios-admin.js")));
  assert.ok(!fs.existsSync(path.join(destino, "functions/api/sorteios.js")));
  assert.ok(fs.existsSync(path.join(destino, "functions/api/painel-senha.js")), "troca de senha também sem sorteios");
  assert.equal(JSON.parse(fs.readFileSync(path.join(destino, "publicar.json"))).sorteios_banco, "sorteios");
});

test("aparência só em sites do tipo pages", () => {
  assert.throws(() => montarCom(com({ aparencia_painel: true, cloudflare: { ...BASE.cloudflare, tipo: "workers" } })), /tipo "pages"/);
  assert.throws(() => montarCom(com({ aparencia_painel: 1 })), ConfigInvalida);
});

test("lista de fontes do painel é a mesma no montador e no servidor", async () => {
  const { FONTES_PAINEL } = require("../scripts/montar.js");
  const { FONTES_PAINEL: doServidor } = await import("../src/aparencia.js");
  const servidor = Object.fromEntries(Object.entries(doServidor).filter(([, f]) => f.familia).map(([id, f]) => [id, { pasta: f.pasta, arquivo: f.arquivo }]));
  assert.deepEqual(FONTES_PAINEL, servidor);
});

// ---------- Vários sorteios e cópia do sorteio antigo (site da vegrassi) ----------

const PAGES = (nome = "fulana") => ({ nome, sorteio_painel: true, cloudflare: { ...BASE.cloudflare, tipo: "pages", nome_projeto: nome } });
const MIGRAR = { banco: "sorteio-fulana-dezembro", nome: "Sorteio dezembro", inicio: "2026-12-01T00:00-03:00", fim: "2026-12-31T23:59-03:00" };

test("sorteios_simultaneos: só com mais de 1 o código ganha SORTEIOS_MAXIMO", () => {
  const ler = (destino, arquivo) => fs.readFileSync(path.join(destino, "functions/api", arquivo), "utf8");
  const um = montarCom(com(PAGES()));
  for (const arquivo of ["sorteios.js", "sorteios-admin.js"]) assert.ok(!ler(um.destino, arquivo).includes("SORTEIOS_MAXIMO"), arquivo);
  const tres = montarCom(com({ ...PAGES(), sorteios_simultaneos: 3 }));
  for (const arquivo of ["sorteios.js", "sorteios-admin.js"]) {
    const codigo = ler(tres.destino, arquivo);
    assert.ok(codigo.includes("const SORTEIOS_MAXIMO = 3;") && codigo.includes("SITE, SORTEIOS_MAXIMO }"), arquivo);
  }
  for (const valor of [0, 4, 2.5, "3"]) assert.throws(() => montarCom(com({ ...PAGES(), sorteios_simultaneos: valor })), ConfigInvalida, String(valor));
  assert.throws(() => montarCom(com({ sorteios_simultaneos: 2 })), /sorteio_painel/);
});

test("migrar_sorteio: vai pro publicar.json com as datas em UTC", () => {
  const { destino } = montarCom(com({ ...PAGES(), migrar_sorteio: MIGRAR }));
  const pub = JSON.parse(fs.readFileSync(path.join(destino, "publicar.json")));
  assert.deepEqual(pub.migracao, {
    banco_antigo: "sorteio-fulana-dezembro",
    site: "fulana",
    nome: "Sorteio dezembro",
    inicio: "2026-12-01T03:00:00.000Z",
    fim: "2027-01-01T02:59:00.000Z",
  });
  const sem = montarCom(com(PAGES()));
  assert.equal(JSON.parse(fs.readFileSync(path.join(sem.destino, "publicar.json"))).migracao, undefined);
});

test("migrar_sorteio: validações", () => {
  const tenta = (m, extra = {}) => () => montarCom(com({ ...PAGES(), ...extra, migrar_sorteio: { ...MIGRAR, ...m } }));
  assert.throws(tenta({ banco: "sorteios" }), ConfigInvalida, "banco precisa começar com sorteio-");
  assert.throws(tenta({ banco: "sorteio-X;DROP" }), ConfigInvalida);
  assert.throws(tenta({ inicio: "2026-12-01T00:00" }), ConfigInvalida, "data sem fuso");
  assert.throws(tenta({ fim: "2026-11-30T00:00-03:00" }), ConfigInvalida, "fim antes do início");
  assert.throws(tenta({ nome: "" }), ConfigInvalida);
  assert.throws(tenta({ extra: 1 }), ConfigInvalida, "campo sobrando");
  assert.throws(() => montarCom(com({ migrar_sorteio: MIGRAR })), /sorteio_painel/);
  assert.throws(tenta({}, { cloudflare: { ...BASE.cloudflare, tipo: "workers", nome_projeto: "fulana" } }), ConfigInvalida, "só pages");
});
