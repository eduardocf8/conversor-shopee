// ============================================================
//  PAINEL DE SORTEIOS — a dona do site cria, agenda, pausa,
//  encerra, exporta e apaga os sorteios sozinha.
//
//  Um banco D1 por conta Cloudflare (binding SORTEIOS_DB), com
//  os sorteios de todos os sites da conta; toda consulta filtra
//  pelo site (env.SITE, fixado no código de cada site), então um
//  site nunca enxerga os sorteios de outro.
//  Um sorteio aberto por vez: os períodos não podem se cruzar.
//  Nada de dado pessoal vai para os logs.
//
//  O modo antigo (src/sorteio.js, um banco por sorteio) continua
//  intacto para quem ainda usa.
// ============================================================

import { responder, veioDeOutroSite, lerCorpoLimitado } from "./converter.js";
import { entrarNoPainel, contarELimitar, ipDe } from "./painel.js";
import {
  normalizarNome,
  nomeValido,
  normalizarPedido,
  pedidoValido,
  normalizarWhatsapp,
  whatsappValido,
  formatarWhatsapp,
  gerarCsv,
} from "./sorteio.js";

const TAMANHO_MAXIMO_CORPO = 4 * 1024;
const LIMITE_INSCRICOES = 10; // por IP a cada 10 min
const tentativas = { inscricao: new Map() };

// ---------- Banco ----------

export const TABELAS = [
  `CREATE TABLE IF NOT EXISTS sorteios (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    site TEXT NOT NULL,
    nome TEXT NOT NULL,
    inicio TEXT NOT NULL,
    fim TEXT NOT NULL,
    premio TEXT NOT NULL DEFAULT '',
    regulamento TEXT NOT NULL DEFAULT '',
    pausado INTEGER NOT NULL DEFAULT 0,
    encerrado_em TEXT,
    apagado_em TEXT,
    criado_em TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS sorteios_por_site ON sorteios (site)`,
  `CREATE TABLE IF NOT EXISTS sorteio_inscricoes (
    sorteio_id INTEGER NOT NULL,
    site TEXT NOT NULL,
    pedido TEXT NOT NULL,
    nome TEXT NOT NULL,
    whatsapp TEXT NOT NULL,
    criado_em TEXT NOT NULL,
    PRIMARY KEY (sorteio_id, pedido)
  )`,
];

const bancosProntos = new WeakSet();
async function garantirTabelas(db) {
  if (bancosProntos.has(db)) return;
  for (const sql of TABELAS) await db.prepare(sql).run();
  bancosProntos.add(db);
}

// ---------- Regras de período ----------

// Quando o sorteio deixa de aceitar inscrições: no fim marcado ou quando foi encerrado antes
export function fimEfetivo(s) {
  return s.encerrado_em && s.encerrado_em < s.fim ? s.encerrado_em : s.fim;
}

export function estadoDe(s, agora) {
  if (s.apagado_em) return "apagado";
  if (agora < s.inicio) return "agendado";
  if (agora < fimEfetivo(s)) return s.pausado ? "pausado" : "aberto";
  return "encerrado";
}

// O sorteio que o site mostra agora: o aberto (ou pausado); senão o próximo agendado;
// senão o último que terminou (mostra "encerrado" até a dona criar outro ou apagar).
export function sorteioDaVez(lista, agora) {
  const vivos = lista.filter((s) => !s.apagado_em);
  const atual = vivos.find((s) => s.inicio <= agora && agora < fimEfetivo(s));
  if (atual) return atual;
  const proximos = vivos.filter((s) => s.inicio > agora).sort((a, b) => (a.inicio < b.inicio ? -1 : 1));
  if (proximos.length) return proximos[0];
  const passados = vivos.sort((a, b) => (fimEfetivo(a) > fimEfetivo(b) ? -1 : 1));
  return passados[0] || null;
}

// Quantos sorteios o site pode ter ao mesmo tempo (SORTEIOS_MAXIMO vem do código gerado; 1 a 3)
export function maximoDe(env) {
  const n = Number(env.SORTEIOS_MAXIMO);
  return Number.isInteger(n) && n >= 1 && n <= 3 ? n : 1;
}

// Com mais de um sorteio por vez: os que estão acontecendo e os agendados, em ordem de abertura
// (até o máximo); sem nenhum, o último que terminou. Com um só, o mesmo de sorteioDaVez.
export function sorteiosDaVez(lista, agora, maximo = 1) {
  if (maximo <= 1) {
    const s = sorteioDaVez(lista, agora);
    return s ? [s] : [];
  }
  const vivos = lista.filter((s) => !s.apagado_em);
  const ativos = vivos
    .filter((s) => agora < fimEfetivo(s))
    .sort((a, b) => (a.inicio < b.inicio ? -1 : a.inicio > b.inicio ? 1 : a.id - b.id))
    .slice(0, maximo);
  if (ativos.length) return ativos;
  const s = sorteioDaVez(vivos, agora);
  return s ? [s] : [];
}

function seCruzam(a, b) {
  return a.inicio < fimEfetivo(b) && b.inicio < fimEfetivo(a);
}

async function listarDoSite(db, site) {
  const { results } = await db.prepare("SELECT * FROM sorteios WHERE site = ? ORDER BY inicio").bind(site).all();
  return results || [];
}

// ---------- Validação dos dados de um sorteio (painel) ----------

const temControle = (t) => /[\u0000-\u001f\u007f]/.test(t);

function lerDataIso(valor) {
  if (typeof valor !== "string" || valor.length > 40) return null;
  const data = new Date(valor);
  return Number.isNaN(data.getTime()) ? null : data.toISOString();
}

export function validarSorteio(corpo, agora) {
  const nome = String(corpo.nome ?? "").trim().replace(/\s+/g, " ");
  if (!nome || [...nome].length > 40 || temControle(nome)) return { erro: "Dê um nome de até 40 caracteres ao sorteio." };
  const inicio = lerDataIso(corpo.inicio);
  const fim = lerDataIso(corpo.fim);
  if (!inicio || !fim) return { erro: "Preencha a data e a hora de abertura e de fechamento." };
  if (fim <= inicio) return { erro: "O fechamento precisa ser depois da abertura." };
  if (fim <= agora) return { erro: "O fechamento precisa ser no futuro." };
  const premio = String(corpo.premio ?? "").trim();
  if ([...premio].length > 80 || temControle(premio)) return { erro: "O prêmio pode ter até 80 caracteres." };
  const regulamento = String(corpo.regulamento ?? "").trim();
  if (regulamento && !/^https:\/\/[^\s"'<>]{1,300}$/.test(regulamento)) {
    return { erro: "O link do regulamento precisa começar com https://" };
  }
  return { dados: { nome, inicio, fim, premio, regulamento } };
}

// ---------- Página pública: GET (sorteio da vez) e POST (inscrição) em /api/sorteios ----------

export async function tratarSorteiosPublico(request, env) {
  if (!env.SORTEIOS_DB || !env.SITE) {
    return request.method === "GET"
      ? responder(200, { estado: "nenhum" })
      : responder(503, { erro: "As inscrições ainda não estão abertas." });
  }
  if (request.method === "GET") return mostrarSorteioDaVez(env);
  if (request.method === "POST") return inscrever(request, env);
  return responder(405, { erro: "Método não permitido" }, { Allow: "GET, POST" });
}

const paraSite = (s, agora) => ({
  id: s.id,
  estado: estadoDe(s, agora),
  nome: s.nome,
  inicio: s.inicio,
  fim: fimEfetivo(s),
  premio: s.premio,
  regulamento: s.regulamento,
});

async function mostrarSorteioDaVez(env) {
  await garantirTabelas(env.SORTEIOS_DB);
  const agora = new Date().toISOString();
  const lista = await listarDoSite(env.SORTEIOS_DB, env.SITE);
  const maximo = maximoDe(env);
  if (maximo > 1) {
    // Vários sorteios: a página mostra uma lista que abre um de cada vez
    const daVez = sorteiosDaVez(lista, agora, maximo);
    if (!daVez.length) return responder(200, { estado: "nenhum" });
    return responder(200, { estado: "lista", sorteios: daVez.map((s) => paraSite(s, agora)) });
  }
  const s = sorteioDaVez(lista, agora);
  if (!s) return responder(200, { estado: "nenhum" });
  return responder(200, {
    estado: estadoDe(s, agora),
    nome: s.nome,
    inicio: s.inicio,
    fim: fimEfetivo(s),
    premio: s.premio,
    regulamento: s.regulamento,
  });
}

async function inscrever(request, env) {
  if (contarELimitar(tentativas.inscricao, ipDe(request), LIMITE_INSCRICOES, 10 * 60 * 1000)) {
    return responder(429, { erro: "Muitas tentativas em pouco tempo. Espere alguns minutos e tente de novo." });
  }
  if (veioDeOutroSite(request)) return responder(403, { erro: "Origem não permitida." });
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return responder(415, { erro: "Formato não suportado." });
  }
  const bruto = await lerCorpoLimitado(request, TAMANHO_MAXIMO_CORPO);
  if (bruto === null) return responder(413, { erro: "Dados grandes demais." });
  let corpo;
  try {
    corpo = JSON.parse(bruto);
  } catch (e) {
    return responder(400, { erro: "Confira os dados e tente de novo." });
  }
  if (!corpo || typeof corpo !== "object") return responder(400, { erro: "Confira os dados e tente de novo." });
  if (corpo.site) return responder(200, { ok: true }); // campo-armadilha: só robô preenche

  const nome = normalizarNome(corpo.nome);
  const pedido = normalizarPedido(corpo.pedido);
  const whatsapp = normalizarWhatsapp(corpo.whatsapp);
  if (!nomeValido(nome)) return responder(400, { erro: "Digite seu nome completo (nome e sobrenome).", campo: "nome" });
  if (!pedidoValido(pedido)) return responder(400, { erro: "Confira o número do pedido: ele tem letras e números, sem espaços.", campo: "pedido" });
  if (!whatsappValido(whatsapp)) return responder(400, { erro: "Digite o celular com DDD: (xx) 9xxxx-xxxx.", campo: "whatsapp" });
  if (corpo.aceite !== true) return responder(400, { erro: "Marque a autorização para participar.", campo: "aceite" });

  const db = env.SORTEIOS_DB;
  try {
    await garantirTabelas(db);
    const agora = new Date().toISOString();
    const lista = await listarDoSite(db, env.SITE);
    let s;
    if (corpo.sorteio !== undefined && corpo.sorteio !== null) {
      // A página diz em qual sorteio é a inscrição (sites com mais de um sorteio por vez)
      s = lista.find((x) => x.id === corpo.sorteio && !x.apagado_em);
    } else if (maximoDe(env) > 1) {
      const abertos = lista.filter((x) => estadoDe(x, agora) === "aberto");
      if (abertos.length > 1) return responder(400, { erro: "Escolha o sorteio e tente de novo." });
      s = abertos[0];
    } else {
      s = sorteioDaVez(lista, agora);
    }
    if (!s || estadoDe(s, agora) !== "aberto") {
      return responder(409, { erro: "As inscrições não estão abertas agora." });
    }
    await db
      .prepare("INSERT INTO sorteio_inscricoes (sorteio_id, site, pedido, nome, whatsapp, criado_em) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(s.id, env.SITE, pedido, nome, formatarWhatsapp(whatsapp), agora)
      .run();
  } catch (e) {
    if (/UNIQUE|PRIMARY KEY|constraint/i.test(String(e && e.message))) {
      return responder(409, { erro: "Esse pedido já está participando do sorteio.", campo: "pedido" });
    }
    console.error("[sorteios] falha ao gravar inscrição:", e && e.message);
    return responder(500, { erro: "Não consegui salvar agora. Tente de novo em instantes." });
  }
  return responder(200, { ok: true, pedido });
}

// ---------- Painel da dona: POST /api/sorteios-admin ----------

async function buscarDoSite(db, site, id) {
  if (!Number.isInteger(id) || id <= 0) return null;
  return db.prepare("SELECT * FROM sorteios WHERE site = ? AND id = ?").bind(site, id).first();
}

export async function tratarSorteiosAdmin(request, env) {
  const { corpo, resposta } = await entrarNoPainel(request, env, TAMANHO_MAXIMO_CORPO);
  if (resposta) return resposta;

  const db = env.SORTEIOS_DB;
  const site = env.SITE;
  await garantirTabelas(db);
  const agora = new Date().toISOString();

  if (corpo.acao === "listar") {
    const lista = await listarDoSite(db, site);
    const { results } = await db
      .prepare("SELECT sorteio_id, COUNT(*) AS total FROM sorteio_inscricoes WHERE site = ? GROUP BY sorteio_id")
      .bind(site)
      .all();
    const totais = new Map((results || []).map((r) => [r.sorteio_id, Number(r.total)]));
    const maximo = maximoDe(env);
    const daVez = new Set(sorteiosDaVez(lista, agora, maximo).map((s) => s.id));
    return responder(200, {
      agora,
      maximo,
      sorteios: lista
        .map((s) => ({
          id: s.id,
          nome: s.nome,
          inicio: s.inicio,
          fim: s.fim,
          fim_efetivo: fimEfetivo(s),
          premio: s.premio,
          regulamento: s.regulamento,
          estado: estadoDe(s, agora),
          inscricoes: totais.get(s.id) || 0,
          da_vez: daVez.has(s.id),
        }))
        .reverse(),
    });
  }

  if (corpo.acao === "criar" || corpo.acao === "editar") {
    const { erro, dados } = validarSorteio(corpo, agora);
    if (erro) return responder(400, { erro });
    let existente = null;
    if (corpo.acao === "editar") {
      existente = await buscarDoSite(db, site, corpo.id);
      if (!existente || existente.apagado_em) return responder(404, { erro: "Sorteio não encontrado." });
    }
    const novo = { ...dados, encerrado_em: existente ? existente.encerrado_em : null };
    const maximo = maximoDe(env);
    const conflitos = (await listarDoSite(db, site)).filter((s) => !s.apagado_em && (!existente || s.id !== existente.id) && seCruzam(novo, s));
    if (conflitos.length >= maximo) {
      if (maximo === 1) {
        return responder(409, { erro: `Esse período se cruza com o sorteio "${conflitos[0].nome}". Só pode haver um sorteio aberto por vez.` });
      }
      const nomes = conflitos.map((s) => `"${s.nome}"`).join(", ");
      return responder(409, { erro: `Esse período se cruza com ${nomes}. Dá para ter no máximo ${maximo} sorteios ao mesmo tempo.` });
    }
    if (existente) {
      await db
        .prepare("UPDATE sorteios SET nome = ?, inicio = ?, fim = ?, premio = ?, regulamento = ? WHERE site = ? AND id = ?")
        .bind(dados.nome, dados.inicio, dados.fim, dados.premio, dados.regulamento, site, existente.id)
        .run();
    } else {
      await db
        .prepare("INSERT INTO sorteios (site, nome, inicio, fim, premio, regulamento, criado_em) VALUES (?, ?, ?, ?, ?, ?, ?)")
        .bind(site, dados.nome, dados.inicio, dados.fim, dados.premio, dados.regulamento, agora)
        .run();
    }
    return responder(200, { ok: true });
  }

  const s = await buscarDoSite(db, site, corpo.id);
  if (!s || (s.apagado_em && corpo.acao !== "exportar")) return responder(404, { erro: "Sorteio não encontrado." });

  if (corpo.acao === "pausar") {
    await db.prepare("UPDATE sorteios SET pausado = ? WHERE site = ? AND id = ?").bind(corpo.pausado ? 1 : 0, site, s.id).run();
    return responder(200, { ok: true });
  }
  if (corpo.acao === "encerrar") {
    if (!s.encerrado_em) {
      await db.prepare("UPDATE sorteios SET encerrado_em = ? WHERE site = ? AND id = ?").bind(agora, site, s.id).run();
    }
    return responder(200, { ok: true });
  }
  if (corpo.acao === "exportar") {
    const { results } = await db
      .prepare("SELECT nome, pedido, whatsapp, criado_em FROM sorteio_inscricoes WHERE site = ? AND sorteio_id = ? ORDER BY criado_em")
      .bind(site, s.id)
      .all();
    const arquivo = `inscricoes-${s.nome.normalize("NFD").replace(/[^\w]+/g, "-").replace(/^-|-$/g, "").toLowerCase() || "sorteio"}.csv`;
    return new Response(gerarCsv(results || []), {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${arquivo}"`,
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }
  if (corpo.acao === "apagar") {
    if (corpo.confirmacao !== "APAGAR") return responder(400, { erro: "Para apagar, digite APAGAR no campo de confirmação." });
    await db.prepare("DELETE FROM sorteio_inscricoes WHERE site = ? AND sorteio_id = ?").bind(site, s.id).run();
    await db.prepare("UPDATE sorteios SET apagado_em = ? WHERE site = ? AND id = ?").bind(agora, site, s.id).run();
    return responder(200, { ok: true });
  }
  return responder(400, { erro: "Ação desconhecida." });
}
