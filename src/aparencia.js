// ============================================================
//  APARÊNCIA DO SITE — a dona do site muda foto, textos, cores,
//  fonte e alinhamento no painel (/painel), sem publicar de novo.
//
//  As escolhas ficam no mesmo banco D1 do painel (SORTEIOS_DB),
//  uma linha por site (env.SITE, fixado no código de cada site).
//  A página inicial passa por functions/index.js, que lê a linha
//  e troca só o que foi escolhido, com valores conferidos: cores
//  #RRGGBB, fonte e alinhamento de listas fixas e textos escapados.
//  Sem linha no banco (ou se o banco falhar), a página sai igual
//  à publicada.
// ============================================================

import { responder } from "./converter.js";
import { entrarNoPainel } from "./painel.js";

// Fontes que o painel oferece (arquivos em modelo/fontes/, publicados em /fontes/painel/)
export const FONTES_PAINEL = {
  padrao: { nome: "Padrão", familia: null },
  fredoka: { nome: "Fredoka", familia: "Fredoka", pasta: "fredoka", arquivo: "fredoka-latin-700-normal.woff2" },
  poppins: { nome: "Poppins", familia: "Poppins", pasta: "poppins", arquivo: "poppins-latin-700-normal.woff2" },
  montserrat: { nome: "Montserrat", familia: "Montserrat", pasta: "montserrat", arquivo: "montserrat-latin-700-normal.woff2" },
  nunito: { nome: "Nunito", familia: "Nunito", pasta: "nunito", arquivo: "nunito-latin-700-normal.woff2" },
  quicksand: { nome: "Quicksand", familia: "Quicksand", pasta: "quicksand", arquivo: "quicksand-latin-700-normal.woff2" },
  playfair: { nome: "Playfair", familia: "Playfair Display", pasta: "playfair-display", arquivo: "playfair-display-latin-700-normal.woff2" },
  lora: { nome: "Lora", familia: "Lora", pasta: "lora", arquivo: "lora-latin-700-normal.woff2" },
};
const PILHA_SISTEMA = `-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
const ALINHAMENTOS = ["esquerda", "centro", "direita"];

// Mesmos cabeçalhos do modelo/_headers (o teste confere): resposta de função não recebe os do arquivo
export const CABECALHOS_SITE = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self'; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Strict-Transport-Security": "max-age=63072000",
  "Cross-Origin-Opener-Policy": "same-origin",
};

const TAMANHO_MAXIMO_CORPO = 1400 * 1024;
const TAMANHO_MAXIMO_RECORTE = 150 * 1024;
const TAMANHO_MAXIMO_ORIGINAL = 700 * 1024;

// ---------- Banco ----------

const TABELAS = [
  `CREATE TABLE IF NOT EXISTS aparencia (
    site TEXT PRIMARY KEY,
    dados TEXT NOT NULL,
    atualizado_em TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS aparencia_fotos (
    site TEXT PRIMARY KEY,
    recorte TEXT NOT NULL,
    original TEXT NOT NULL,
    ajuste TEXT NOT NULL,
    versao INTEGER NOT NULL
  )`,
];
const bancosProntos = new WeakSet();
async function garantirTabelas(db) {
  if (bancosProntos.has(db)) return;
  for (const sql of TABELAS) await db.prepare(sql).run();
  bancosProntos.add(db);
}

// ---------- Conferência dos dados ----------

class Invalido extends Error {}

const temControle = (t) => /[\u0000-\u0009\u000b-\u001f\u007f]/.test(t);

function texto(valor, campo, min, max, { quebras = 0 } = {}) {
  if (typeof valor !== "string") throw new Invalido(`Preencha o campo "${campo}".`);
  const limpo = valor.replace(/\r\n?/g, "\n").trim();
  if (temControle(limpo) || (limpo.match(/\n/g) || []).length > quebras) {
    throw new Invalido(quebras ? `"${campo}" pode ter no máximo ${quebras} quebra de linha.` : `"${campo}" precisa ser uma linha só.`);
  }
  if (limpo.length < min) throw new Invalido(`Preencha o campo "${campo}".`);
  if (limpo.length > max) throw new Invalido(`"${campo}" pode ter no máximo ${max} letras.`);
  return limpo;
}

function cor(valor, campo) {
  if (typeof valor !== "string" || !/^#[0-9a-fA-F]{6}$/.test(valor)) throw new Invalido(`Cor inválida em "${campo}".`);
  return valor.toLowerCase();
}

// "Como funciona?" (parte de baixo do site): título e até 4 passos; passo vazio sai do site.
// Sem nada salvo (null), o site fica com os textos publicados e o passo 3 segue o botão.
export const PASSOS_MAXIMO = 4;
function lerComoFunciona(cf) {
  if (cf === undefined || cf === null) return null;
  if (typeof cf !== "object" || Array.isArray(cf) || !Array.isArray(cf.passos) || cf.passos.length !== PASSOS_MAXIMO) {
    throw new Invalido("Dados inválidos em \"Como funciona\".");
  }
  const titulo = texto(cf.titulo, "Título do Como funciona", 1, 60);
  const passos = cf.passos.map((p, i) => texto(p ?? "", `Passo ${i + 1}`, 0, 100));
  if (!passos.some(Boolean)) throw new Invalido("Escreva pelo menos um passo em \"Como funciona\".");
  return { titulo, passos };
}

// Conteúdo do quadro "Como funciona?" com os passos preenchidos, numerados em ordem (1️⃣ 2️⃣ ...)
export function passosEmHtml(cf) {
  const linhas = cf.passos.filter(Boolean).map((p, i) => `${i + 1}\uFE0F\u20E3 ${escaparHtml(p)}`);
  return `\n      <h3>${escaparHtml(cf.titulo)}</h3>\n      ${linhas.join("<br>\n      ")}\n    `;
}

export function validarAparencia(d) {
  if (!d || typeof d !== "object" || Array.isArray(d)) throw new Invalido("Dados inválidos.");
  const cores = d.cores && typeof d.cores === "object" ? d.cores : {};
  const faixa = d.faixa === true;
  const dados = {
    titulo: texto(d.titulo, "Título", 1, 80, { quebras: 1 }),
    subtitulo: texto(d.subtitulo ?? "", "Frase embaixo do título", 0, 120),
    texto_botao: texto(d.texto_botao, "Texto do botão", 1, 40),
    faixa,
    texto_faixa: texto(d.texto_faixa ?? "", "Faixa de cupons", faixa ? 1 : 0, 80),
    como_funciona: lerComoFunciona(d.como_funciona),
    alinhamento: ALINHAMENTOS.includes(d.alinhamento) ? d.alinhamento : null,
    fonte: Object.prototype.hasOwnProperty.call(FONTES_PAINEL, d.fonte) ? d.fonte : null,
    cores: {
      principal: cor(cores.principal, "Principal"),
      cartao: cor(cores.cartao, "Cartão"),
      pagina: cor(cores.pagina, "Página"),
    },
  };
  if (!dados.alinhamento) throw new Invalido("Escolha o alinhamento.");
  if (!dados.fonte) throw new Invalido("Escolha uma fonte da lista.");
  return dados;
}

function base64ParaBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function jpeg(b64, campo, maximo) {
  if (typeof b64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64) || b64.length % 4 !== 0) throw new Invalido(`Foto inválida (${campo}).`);
  if ((b64.length / 4) * 3 > maximo + 3) throw new Invalido("A foto ficou grande demais. Tente outra foto.");
  const bytes = base64ParaBytes(b64);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) throw new Invalido(`Foto inválida (${campo}).`);
  return b64;
}

const numeroEntre = (v, min, max) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max;

export function validarFoto(f) {
  if (!f || typeof f !== "object") throw new Invalido("Foto inválida.");
  const a = f.ajuste || {};
  if (!numeroEntre(a.zoom, 1, 5) || !numeroEntre(a.x, 0, 1) || !numeroEntre(a.y, 0, 1)) throw new Invalido("Ajuste da foto inválido.");
  return {
    recorte: jpeg(f.recorte, "recorte", TAMANHO_MAXIMO_RECORTE),
    original: jpeg(f.original, "original", TAMANHO_MAXIMO_ORIGINAL),
    ajuste: { zoom: a.zoom, x: a.x, y: a.y },
  };
}

// ---------- Como a página muda ----------

// Cor um pouco mais escura (passar o mouse no botão, textos de destaque)
export function escurecer(hex, quanto = 0.15) {
  const n = parseInt(hex.slice(1), 16);
  const canal = (c) => Math.round(c * (1 - quanto)).toString(16).padStart(2, "0");
  return `#${canal(n >> 16)}${canal((n >> 8) & 255)}${canal(n & 255)}`;
}

export const escaparHtml = (s) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

// CSS com os valores já conferidos (cores #RRGGBB, fonte e alinhamento de listas fixas)
export function cssDaAparencia(dados) {
  const { principal, cartao, pagina } = dados.cores;
  const escura = escurecer(principal);
  // --fundo pinta as caixas dentro do cartão (link gerado, sorteio): tom claro da cor principal,
  // nunca a cor da página, que pode ser escura (ex: vegrassi)
  const linhas = [
    `:root { --laranja: ${principal}; --laranja-escuro: ${escura}; --fundo: color-mix(in srgb, ${principal} 6%, ${cartao}); --fundo-pagina: ${pagina}; --faixa-fundo: color-mix(in srgb, ${principal} 8%, ${cartao}); --faixa-texto: ${escura}; }`,
    `.card { background: ${cartao}; }`,
  ];
  const fonte = FONTES_PAINEL[dados.fonte];
  if (fonte.familia) {
    linhas.push(`@font-face { font-family: "${fonte.familia}"; src: url("/fontes/painel/${fonte.arquivo}") format("woff2"); font-weight: 700; font-display: swap; }`);
    linhas.push(`.card > h1, #btn { font-family: "${fonte.familia}", ${PILHA_SISTEMA}; font-weight: 700; }`);
  } else {
    linhas.push(`.card > h1, #btn { font-family: ${PILHA_SISTEMA}; }`);
  }
  // O alinhamento vale para todos os textos do quadro: título, frase, rótulo do campo,
  // "Como funciona?" e o quadro do sorteio (os campos e a caixa de autorização ficam como estão)
  const lado = { esquerda: "left", centro: "center", direita: "right" }[dados.alinhamento];
  if (lado !== "center") {
    const margem = lado === "left" ? "0 auto 14px 0" : "0 0 14px auto";
    linhas.push(`.card > .foto { margin: ${margem}; } .card > h1, .card > .sub { text-align: ${lado}; }`);
  }
  linhas.push(`.card > .label, .passos, .sorteio, .sorteio .label { text-align: ${lado}; }`);
  return linhas.join("\n");
}

export function tituloEmHtml(titulo) {
  return escaparHtml(titulo).replace(/\n/g, "<br>");
}

const tituloEmLinha = (titulo) => titulo.replace(/\s*\n\s*/g, " • ");

// Lê as escolhas do site (ou null). Dado gravado é conferido de novo antes de ir para a página.
async function lerAparencia(db, site) {
  const linha = await db
    .prepare("SELECT a.dados AS dados, f.versao AS versao FROM aparencia a LEFT JOIN aparencia_fotos f ON f.site = a.site WHERE a.site = ?")
    .bind(site)
    .first();
  if (!linha) return null;
  return { dados: validarAparencia(JSON.parse(linha.dados)), versao: linha.versao ?? null };
}

function comCabecalhos(resp, extras = {}) {
  const nova = new Response(resp.body, resp);
  for (const [nome, valor] of Object.entries({ ...CABECALHOS_SITE, ...extras })) nova.headers.set(nome, valor);
  return nova;
}

// Texto do botão para o "Como funciona?", sem o emoji do começo ("💰 Converter link" → "Converter link")
export function textoDoPasso(textoBotao) {
  const limpo = textoBotao.replace(/^[^\p{L}\p{N}]+/u, "").trim();
  return limpo || textoBotao;
}

// Página inicial: aplica as escolhas do painel por cima da página publicada
export async function aplicarAparencia(request, env, next) {
  const comPainel = request.method === "GET" && env.SORTEIOS_DB && env.SITE;
  // Com o painel, a página nunca responde "não mudou" (304): o arquivo publicado é o mesmo, mas a
  // aparência salva pode ter mudado. Sem isso, quem abriu o site antes de a dona salvar pela primeira
  // vez continuava vendo a página antiga guardada no navegador.
  let pedido = request;
  if (comPainel) {
    pedido = new Request(request);
    pedido.headers.delete("If-None-Match");
    pedido.headers.delete("If-Modified-Since");
  }
  const resp = await next(pedido);
  const ehHtml = (resp.headers.get("content-type") || "").includes("text/html");
  if (request.method !== "GET" || resp.status !== 200 || !ehHtml) return resp;
  if (!comPainel) return comCabecalhos(resp);
  if (typeof HTMLRewriter === "undefined") return semValidador(comCabecalhos(resp, { "Cache-Control": "no-cache" }));

  let escolha = null;
  try {
    escolha = await lerAparencia(env.SORTEIOS_DB, env.SITE);
  } catch (e) {
    // Tabela ainda não criada, banco fora do ar ou dado estranho: a página sai como foi publicada
    escolha = null;
  }
  if (!escolha) return semValidador(comCabecalhos(resp, { "Cache-Control": "no-cache" }));

  const { dados, versao } = escolha;
  const faixaHtml = dados.faixa ? `<div class="urgencia">${escaparHtml(dados.texto_faixa)}</div>` : "";
  const reescrita = new HTMLRewriter()
    .on("head", { element: (el) => el.append(`<style id="aparencia">\n${cssDaAparencia(dados)}\n</style>`, { html: true }) })
    .on("title", { element: (el) => el.setInnerContent(tituloEmLinha(dados.titulo)) })
    .on('meta[property="og:title"]', { element: (el) => el.setAttribute("content", tituloEmLinha(dados.titulo)) })
    .on('meta[name="theme-color"]', { element: (el) => el.setAttribute("content", dados.cores.principal) })
    .on(".card > h1", { element: (el) => el.setInnerContent(tituloEmHtml(dados.titulo), { html: true }) })
    .on(".card > .sub", {
      element: (el) => {
        el.setInnerContent(dados.subtitulo);
        if (faixaHtml) el.after(faixaHtml, { html: true });
      },
    })
    .on(".card > .urgencia", { element: (el) => el.remove() })
    .on("#btn", { element: (el) => el.setInnerContent(dados.texto_botao) })
    .on(".passos", { element: (el) => (dados.como_funciona ? el.setInnerContent(passosEmHtml(dados.como_funciona), { html: true }) : null) })
    .on(".passos .passo-botao", { element: (el) => (dados.como_funciona ? null : el.setInnerContent(textoDoPasso(dados.texto_botao))) })
    .on("img.foto", { element: (el) => (versao ? el.setAttribute("src", `/api/foto?v=${Number(versao)}`) : null) });

  return semValidador(comCabecalhos(reescrita.transform(resp), { "Cache-Control": "no-cache" }));
}

function semValidador(resp) {
  resp.headers.delete("ETag");
  resp.headers.delete("Last-Modified");
  return resp;
}

// ---------- Foto: GET /api/foto?v=<versão>[&tipo=original] ----------

export async function tratarFoto(request, env) {
  if (request.method !== "GET" && request.method !== "HEAD") return responder(405, { erro: "Método não permitido" }, { Allow: "GET" });
  if (!env.SORTEIOS_DB || !env.SITE) return responder(404, { erro: "Sem foto." });
  const url = new URL(request.url);
  const original = url.searchParams.get("tipo") === "original";
  let linha = null;
  try {
    linha = await env.SORTEIOS_DB.prepare(`SELECT ${original ? "original" : "recorte"} AS foto, versao FROM aparencia_fotos WHERE site = ?`).bind(env.SITE).first();
  } catch (e) {
    linha = null;
  }
  if (!linha) return responder(404, { erro: "Sem foto." });
  const certa = url.searchParams.get("v") === String(linha.versao);
  return new Response(request.method === "HEAD" ? null : base64ParaBytes(linha.foto), {
    headers: {
      "Content-Type": "image/jpeg",
      "Cache-Control": certa ? "public, max-age=31536000, immutable" : "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
    },
  });
}

// ---------- Painel: POST /api/aparencia-admin ----------

export async function tratarAparenciaAdmin(request, env) {
  const { corpo, resposta } = await entrarNoPainel(request, env, TAMANHO_MAXIMO_CORPO);
  if (resposta) return resposta;
  const db = env.SORTEIOS_DB;
  const site = env.SITE;
  await garantirTabelas(db);

  if (corpo.acao === "ler") {
    let dados = null;
    try {
      const linha = await db.prepare("SELECT dados FROM aparencia WHERE site = ?").bind(site).first();
      dados = linha ? validarAparencia(JSON.parse(linha.dados)) : null;
    } catch (e) {
      dados = null;
    }
    const foto = await db.prepare("SELECT versao, ajuste FROM aparencia_fotos WHERE site = ?").bind(site).first();
    return responder(200, {
      padrao: env.PADRAO || null,
      dados,
      foto: foto ? { versao: foto.versao, ajuste: JSON.parse(foto.ajuste) } : null,
      fontes: Object.entries(FONTES_PAINEL).map(([id, f]) => ({ id, nome: f.nome, familia: f.familia })),
    });
  }

  if (corpo.acao === "salvar") {
    let dados;
    let foto = null;
    try {
      dados = validarAparencia(corpo.dados);
      if (corpo.foto) foto = validarFoto(corpo.foto);
    } catch (e) {
      if (e instanceof Invalido) return responder(400, { erro: e.message });
      throw e;
    }
    const agora = new Date().toISOString();
    let versao = null;
    if (foto) {
      versao = Date.now();
      await db
        .prepare(
          "INSERT INTO aparencia_fotos (site, recorte, original, ajuste, versao) VALUES (?, ?, ?, ?, ?) " +
            "ON CONFLICT(site) DO UPDATE SET recorte = excluded.recorte, original = excluded.original, ajuste = excluded.ajuste, versao = excluded.versao",
        )
        .bind(site, foto.recorte, foto.original, JSON.stringify(foto.ajuste), versao)
        .run();
    }
    await db
      .prepare("INSERT INTO aparencia (site, dados, atualizado_em) VALUES (?, ?, ?) ON CONFLICT(site) DO UPDATE SET dados = excluded.dados, atualizado_em = excluded.atualizado_em")
      .bind(site, JSON.stringify(dados), agora)
      .run();
    return responder(200, { ok: true, dados, versao });
  }

  if (corpo.acao === "original") {
    await db.prepare("DELETE FROM aparencia WHERE site = ?").bind(site).run();
    await db.prepare("DELETE FROM aparencia_fotos WHERE site = ?").bind(site).run();
    return responder(200, { ok: true });
  }

  return responder(400, { erro: "Ação desconhecida." });
}
