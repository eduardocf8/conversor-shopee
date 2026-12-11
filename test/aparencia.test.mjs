// Testes da aba Aparência do painel (src/aparencia.js) com SQLite de verdade (node:sqlite),
// num adaptador que imita a interface do D1 da Cloudflare.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { DatabaseSync } from "node:sqlite";
import {
  validarAparencia,
  validarFoto,
  cssDaAparencia,
  escurecer,
  tituloEmHtml,
  textoDoPasso,
  tratarAparenciaAdmin,
  tratarFoto,
  aplicarAparencia,
  CABECALHOS_SITE,
  passosEmHtml,
} from "../src/aparencia.js";

function bancoD1() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    prepare(sql) {
      let args = [];
      const consulta = {
        bind(...a) {
          args = a;
          return consulta;
        },
        async run() {
          sqlite.prepare(sql).run(...args);
          return {};
        },
        async first() {
          return sqlite.prepare(sql).get(...args) ?? null;
        },
        async all() {
          return { results: sqlite.prepare(sql).all(...args) };
        },
      };
      return consulta;
    },
  };
}

const SENHA = "senha-bem-longa-123";
const PADRAO = {
  titulo: "Gerador da Fulana",
  subtitulo: "Cupom exclusivo",
  texto_botao: "Gerar link",
  faixa: false,
  texto_faixa: "",
  alinhamento: "centro",
  fonte: "padrao",
  cores: { principal: "#ee4d2d", cartao: "#ffffff", pagina: "#fff5f2" },
};
const FOTO = fs.readFileSync(new URL("../clientes/exemplo/foto.jpg", import.meta.url));
const FOTO_B64 = FOTO.toString("base64");

let db;
let ipSeq = 0;
beforeEach(() => {
  db = bancoD1();
});

const envDe = (site = "fulana", extra = {}) => ({ SORTEIOS_DB: db, SITE: site, PAINEL_SENHA: SENHA, PADRAO, ...extra });

function req(caminho, corpo, { metodo = "POST", ip } = {}) {
  ip = ip || `10.8.${ipSeq >> 8}.${++ipSeq & 255}`;
  const init = { method: metodo, headers: { "content-type": "application/json", "cf-connecting-ip": ip } };
  if (metodo !== "GET") init.body = JSON.stringify(corpo);
  return new Request("https://fulana.pages.dev" + caminho, init);
}

async function admin(acao, extra = {}, env = envDe(), senha = SENHA) {
  const resp = await tratarAparenciaAdmin(req("/api/aparencia-admin", { senha, acao, ...extra }), env);
  return { status: resp.status, corpo: await resp.json() };
}

const valido = (mudancas = {}) => ({ ...structuredClone(PADRAO), ...mudancas });

// ---------- Conferência ----------

test("aceita os dados do painel e limpa espaços e cores", () => {
  const d = validarAparencia(valido({ titulo: "  Achadinhos\r\nda Bia ", cores: { principal: "#8B2252", cartao: "#FDF2F6", pagina: "#f7e4ec" } }));
  assert.equal(d.titulo, "Achadinhos\nda Bia");
  assert.equal(d.cores.principal, "#8b2252");
  assert.equal(d.cores.cartao, "#fdf2f6");
});

test("recusa dado fora das regras", () => {
  const ruins = [
    valido({ titulo: "" }),
    valido({ titulo: "a\nb\nc" }),
    valido({ titulo: "x".repeat(81) }),
    valido({ subtitulo: "linha\nquebrada" }),
    valido({ texto_botao: "tab\taqui" }),
    valido({ faixa: true, texto_faixa: "  " }),
    valido({ alinhamento: "justificado" }),
    valido({ fonte: "comic-sans" }),
    valido({ fonte: "__proto__" }),
    valido({ cores: { ...PADRAO.cores, principal: "red" } }),
    valido({ cores: { ...PADRAO.cores, cartao: "#fff" } }),
    valido({ cores: { ...PADRAO.cores, pagina: "#ffffff;}body{display:none" } }),
    null,
    [],
  ];
  for (const d of ruins) assert.throws(() => validarAparencia(d), undefined, JSON.stringify(d));
});

test("foto: só JPEG de verdade, no tamanho certo e com ajuste válido", () => {
  const ok = validarFoto({ recorte: FOTO_B64, original: FOTO_B64, ajuste: { zoom: 1.5, x: 0.5, y: 0.4 } });
  assert.equal(ok.ajuste.zoom, 1.5);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).toString("base64");
  const ruins = [
    { recorte: png, original: FOTO_B64, ajuste: { zoom: 1, x: 0.5, y: 0.5 } },
    { recorte: FOTO_B64, original: "não é base64!", ajuste: { zoom: 1, x: 0.5, y: 0.5 } },
    { recorte: FOTO_B64, original: FOTO_B64, ajuste: { zoom: 9, x: 0.5, y: 0.5 } },
    { recorte: FOTO_B64, original: FOTO_B64, ajuste: { zoom: 1, x: -1, y: 0.5 } },
    { recorte: Buffer.concat([FOTO, Buffer.alloc(160 * 1024)]).toString("base64"), original: FOTO_B64, ajuste: { zoom: 1, x: 0.5, y: 0.5 } },
  ];
  for (const f of ruins) assert.throws(() => validarFoto(f));
});

// ---------- Como a página muda ----------

test("CSS: cores, cor escura calculada, fonte e alinhamento", () => {
  const css = cssDaAparencia(validarAparencia(valido({ fonte: "playfair", alinhamento: "esquerda", cores: { principal: "#8b2252", cartao: "#fdf2f6", pagina: "#f7e4ec" } })));
  assert.ok(css.includes("--laranja: #8b2252;"));
  assert.ok(css.includes(`--laranja-escuro: ${escurecer("#8b2252")};`));
  assert.ok(css.includes("--fundo-pagina: #f7e4ec;"));
  assert.ok(/--fundo: color-mix\(in srgb, #[0-9a-f]{6} 6%, #[0-9a-f]{6}\);/.test(css), "caixas do cartão num tom claro, não na cor da página");
  assert.ok(css.includes(".card { background: #fdf2f6; }"));
  assert.ok(css.includes('url("/fontes/painel/playfair-display-latin-700-normal.woff2")'));
  assert.ok(css.includes('font-family: "Playfair Display"'));
  assert.ok(css.includes("text-align: left"));
  const centro = cssDaAparencia(validarAparencia(valido()));
  assert.ok(!centro.includes("@font-face") && !centro.includes(".card > h1, .card > .sub {"));
  assert.ok(centro.includes(".card > .label, .passos, .sorteio, .sorteio .label { text-align: center; }"), "centro vale para todos os textos");
  assert.ok(css.includes(".card > .label, .passos, .sorteio, .sorteio .label { text-align: left; }"));
  assert.ok(!css.includes("<") && !centro.includes("<"));
  assert.equal(escurecer("#ffffff"), "#d9d9d9");
});

test("passo 3 do Como funciona acompanha o botão, sem o emoji do começo", () => {
  assert.equal(textoDoPasso("💰 Converter link"), "Converter link");
  assert.equal(textoDoPasso("💰 Gerar link com desconto"), "Gerar link com desconto");
  assert.equal(textoDoPasso("Converter link 🔗"), "Converter link 🔗");
  assert.equal(textoDoPasso("🔥🔥"), "🔥🔥");
});

test("título: texto escapado, quebra de linha vira <br>", () => {
  assert.equal(tituloEmHtml('<b>Bia</b> & "cia"\nlinha 2'), "&lt;b&gt;Bia&lt;/b&gt; &amp; &quot;cia&quot;<br>linha 2");
});

test("cabeçalhos de segurança da página são os mesmos do _headers", () => {
  const arquivo = fs.readFileSync(new URL("../modelo/_headers", import.meta.url), "utf8");
  const doArquivo = Object.fromEntries(
    arquivo
      .split("\n")
      .filter((l) => l.startsWith("  "))
      .map((l) => l.trim().split(/:\s(.+)/).slice(0, 2)),
  );
  assert.deepEqual(doArquivo, CABECALHOS_SITE);
});

test("página: sem escolha no banco (ou sem tabela), sai igual à publicada, com os cabeçalhos", async () => {
  const html = "<html><head><title>X</title></head><body><div class=\"card\"><h1>X</h1></div></body></html>";
  const proxima = async () => new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } });
  const resp = await aplicarAparencia(new Request("https://fulana.pages.dev/"), envDe(), proxima);
  assert.equal(await resp.text(), html);
  assert.equal(resp.headers.get("x-frame-options"), "DENY");
  const outro = await aplicarAparencia(new Request("https://fulana.pages.dev/"), envDe(), async () => new Response("nada", { status: 404 }));
  assert.equal(outro.status, 404);
});

// ---------- Painel ----------

test("painel: lê o padrão, salva, lê de novo e volta ao original", async () => {
  let r = await admin("ler");
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo.padrao, PADRAO);
  assert.equal(r.corpo.dados, null);
  assert.equal(r.corpo.foto, null);
  assert.ok(r.corpo.fontes.some((f) => f.id === "lora" && f.familia === "Lora"));

  const novo = valido({ titulo: "Achadinhos da Bia", faixa: true, texto_faixa: "Corre!", alinhamento: "direita", fonte: "lora" });
  r = await admin("salvar", { dados: novo });
  assert.equal(r.status, 200);
  r = await admin("ler");
  assert.equal(r.corpo.dados.titulo, "Achadinhos da Bia");
  assert.equal(r.corpo.dados.fonte, "lora");

  assert.equal((await admin("salvar", { dados: valido({ fonte: "comic" }) })).status, 400);
  assert.equal((await admin("ler")).corpo.dados.fonte, "lora", "dado ruim não estraga o que estava salvo");

  assert.equal((await admin("original")).status, 200);
  assert.equal((await admin("ler")).corpo.dados, null);
});

test("painel: foto salva, servida com cache pela versão e apagada no original", async () => {
  const r = await admin("salvar", { dados: valido(), foto: { recorte: FOTO_B64, original: FOTO_B64, ajuste: { zoom: 2, x: 0.4, y: 0.3 } } });
  assert.equal(r.status, 200);
  const versao = r.corpo.versao;
  const lido = (await admin("ler")).corpo.foto;
  assert.deepEqual(lido, { versao, ajuste: { zoom: 2, x: 0.4, y: 0.3 } });

  const foto = await tratarFoto(req(`/api/foto?v=${versao}`, null, { metodo: "GET" }), envDe());
  assert.equal(foto.status, 200);
  assert.equal(foto.headers.get("content-type"), "image/jpeg");
  assert.match(foto.headers.get("cache-control"), /immutable/);
  assert.deepEqual(Buffer.from(await foto.arrayBuffer()), FOTO);
  const semVersao = await tratarFoto(req("/api/foto?v=1", null, { metodo: "GET" }), envDe());
  assert.equal(semVersao.headers.get("cache-control"), "no-cache");
  const original = await tratarFoto(req(`/api/foto?tipo=original&v=${versao}`, null, { metodo: "GET" }), envDe());
  assert.equal(original.status, 200);

  assert.equal((await tratarFoto(req("/api/foto", null, { metodo: "GET" }), envDe("outro"))).status, 404, "outro site não vê a foto");
  await admin("original");
  assert.equal((await tratarFoto(req("/api/foto", null, { metodo: "GET" }), envDe())).status, 404);
});

test("painel: cada site só vê e muda a própria aparência", async () => {
  await admin("salvar", { dados: valido({ titulo: "Da Fulana" }) }, envDe("fulana"));
  assert.equal((await admin("ler", {}, envDe("ciclana"))).corpo.dados, null);
  await admin("original", {}, envDe("ciclana"));
  assert.equal((await admin("ler", {}, envDe("fulana"))).corpo.dados.titulo, "Da Fulana");
});

test("painel: senha errada, senha antiga (SORTEIO_SENHA), sem senha e ação desconhecida", async () => {
  assert.equal((await admin("ler", {}, envDe(), "errada")).status, 401);
  assert.equal((await admin("ler", {}, envDe("fulana", { PAINEL_SENHA: undefined, SORTEIO_SENHA: SENHA }))).status, 200);
  assert.equal((await admin("ler", {}, envDe("fulana", { PAINEL_SENHA: "curta" }))).status, 503);
  assert.equal((await admin("pular")).status, 400);
  const get = await tratarAparenciaAdmin(req("/api/aparencia-admin", null, { metodo: "GET" }), envDe());
  assert.equal(get.status, 405);
});

// ---------- Como funciona ----------

const CF = { titulo: "💡 Como pegar seu desconto", passos: ["Copie o link", "", "Toque em <b>Converter</b>", "Finalize a compra"] };

test("como funciona: opcional, limpo e conferido", () => {
  assert.equal(validarAparencia(valido()).como_funciona, null, "sem o campo, fica o texto publicado");
  const d = validarAparencia(valido({ como_funciona: { titulo: "  Passo a passo ", passos: [" Um ", "", "Três", ""] } }));
  assert.deepEqual(d.como_funciona, { titulo: "Passo a passo", passos: ["Um", "", "Três", ""] });
  const ruins = [
    { titulo: "", passos: ["a", "b", "c", "d"] },
    { titulo: "x".repeat(61), passos: ["a", "b", "c", "d"] },
    { titulo: "T", passos: ["", "", "", ""] },
    { titulo: "T", passos: ["a", "b", "c"] },
    { titulo: "T", passos: ["a", "b\nc", "d", "e"] },
    { titulo: "T", passos: ["a", "x".repeat(101), "c", "d"] },
    { titulo: "T", passos: [1, "b", "c", "d"] },
    "texto",
    [],
  ];
  for (const cf of ruins) assert.throws(() => validarAparencia(valido({ como_funciona: cf })), undefined, JSON.stringify(cf));
});

test("como funciona: passos vazios saem, números seguem a ordem e o texto é escapado", () => {
  const html = passosEmHtml(CF);
  assert.ok(html.includes("<h3>💡 Como pegar seu desconto</h3>"));
  assert.ok(html.includes("1️⃣ Copie o link<br>"));
  assert.ok(html.includes("2️⃣ Toque em &lt;b&gt;Converter&lt;/b&gt;<br>"));
  assert.ok(html.includes("3️⃣ Finalize a compra"));
  assert.ok(!html.includes("4️⃣"));
});

test("como funciona: salvo no painel e lido de volta", async () => {
  assert.equal((await admin("salvar", { dados: valido({ como_funciona: CF }) })).status, 200);
  assert.deepEqual((await admin("ler")).corpo.dados.como_funciona, CF);
  assert.equal((await admin("salvar", { dados: valido({ como_funciona: { ...CF, passos: ["", "", "", ""] } }) })).status, 400);
});

test("página com painel: nunca responde 304 nem manda validador (a aparência salva pode mudar)", async () => {
  const html = "<html><head><title>X</title></head><body></body></html>";
  let recebido = null;
  const proxima = async (pedido) => {
    recebido = pedido;
    return new Response(html, { headers: { "content-type": "text/html", ETag: '"abc"', "Last-Modified": "Wed, 01 Dec 2026 00:00:00 GMT" } });
  };
  const pedido = new Request("https://fulana.pages.dev/", { headers: { "If-None-Match": '"abc"', "If-Modified-Since": "Wed, 01 Dec 2026 00:00:00 GMT" } });
  const resp = await aplicarAparencia(pedido, envDe(), proxima);
  assert.equal(recebido.headers.get("If-None-Match"), null);
  assert.equal(recebido.headers.get("If-Modified-Since"), null);
  assert.equal(resp.headers.get("ETag"), null);
  assert.equal(resp.headers.get("Last-Modified"), null);
  assert.equal(resp.headers.get("Cache-Control"), "no-cache");
});
