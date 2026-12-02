// ============================================================
//  PAINEL DO SITE — entrada comum das abas (Sorteios e Aparência).
//
//  Confere método, origem, formato e senha antes de qualquer ação.
//  Duas senhas abrem o painel:
//   - a "chave mestra", num Secret do site: PAINEL_SENHA (ou
//     SORTEIO_SENHA, nome usado pelos primeiros sites com sorteio);
//   - a senha que a dona do site escolheu no próprio painel ("Trocar
//     senha"), guardada só como resumo PBKDF2 com sal, no banco.
//  Cinco senhas erradas do mesmo IP travam o painel por 15 minutos,
//  somando todas as abas.
// ============================================================

import { responder, veioDeOutroSite, lerCorpoLimitado } from "./converter.js";

export const TAMANHO_MINIMO_SENHA = 12;
const LIMITE_SENHA_ERRADA = 5;
const JANELA_SENHA = 15 * 60 * 1000;
const senhasErradas = new Map();

// Conta tentativas por IP numa janela de tempo; devolve true quando passou do limite
export function contarELimitar(mapa, ip, limite, janelaMs, registrar = true) {
  const agora = Date.now();
  const recentes = (mapa.get(ip) || []).filter((t) => agora - t < janelaMs);
  if (registrar) recentes.push(agora);
  mapa.set(ip, recentes);
  if (mapa.size > 5000) {
    for (const [chave, tempos] of mapa) {
      if (!tempos.some((t) => agora - t < janelaMs)) mapa.delete(chave);
    }
  }
  return recentes.length > limite;
}

export const ipDe = (request) => request.headers.get("cf-connecting-ip") || "desconhecido";

const senhaDoPainel = (env) => env.PAINEL_SENHA || env.SORTEIO_SENHA || "";

// PBKDF2 com poucas voltas: o plano grátis da Cloudflare dá pouco tempo de CPU por pedido, e o
// ataque de força bruta já esbarra na trava de senhas erradas. Guardar as voltas permite subir depois.
const VOLTAS_PBKDF2 = 10000;
const TAMANHO_MAXIMO_SENHA = 200;
const TABELA_SENHAS = `CREATE TABLE IF NOT EXISTS painel_senhas (
  site TEXT PRIMARY KEY,
  sal TEXT NOT NULL,
  resumo TEXT NOT NULL,
  voltas INTEGER NOT NULL,
  atualizado_em TEXT NOT NULL
)`;

const paraHex = (bytes) => [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
const deHex = (hex) => new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));

async function resumoPbkdf2(senha, sal, voltas) {
  const chave = await crypto.subtle.importKey("raw", new TextEncoder().encode(senha), "PBKDF2", false, ["deriveBits"]);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: sal, iterations: voltas }, chave, 256));
}

function iguais(a, b) {
  if (a.length !== b.length) return false;
  let diferenca = 0;
  for (let i = 0; i < a.length; i++) diferenca |= a[i] ^ b[i];
  return diferenca === 0;
}

// Senha escolhida pela dona do site (null se ela nunca trocou ou se a tabela ainda não existe)
async function senhaPropriaConfere(db, site, digitada) {
  let linha = null;
  try {
    linha = await db.prepare("SELECT sal, resumo, voltas FROM painel_senhas WHERE site = ?").bind(site).first();
  } catch (e) {
    return false;
  }
  if (!linha || typeof digitada !== "string" || !digitada || digitada.length > TAMANHO_MAXIMO_SENHA) return false;
  const resumo = await resumoPbkdf2(digitada, deHex(linha.sal), Number(linha.voltas));
  return iguais(resumo, deHex(linha.resumo));
}

async function sha256(texto) {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(texto)));
}

// Compara pelo resumo (mesmo tamanho sempre), sem parar na primeira diferença
async function senhaConfere(digitada, correta) {
  const [a, b] = await Promise.all([sha256(String(digitada || "")), sha256(correta)]);
  let diferenca = 0;
  for (let i = 0; i < a.length; i++) diferenca |= a[i] ^ b[i];
  return diferenca === 0;
}

// Devolve { corpo } quando pode seguir, ou { resposta } com o erro pronto
export async function entrarNoPainel(request, env, maximoCorpo) {
  if (request.method !== "POST") return { resposta: responder(405, { erro: "Método não permitido" }, { Allow: "POST" }) };
  const ip = ipDe(request);
  if (contarELimitar(senhasErradas, ip, LIMITE_SENHA_ERRADA - 1, JANELA_SENHA, false)) {
    return { resposta: responder(429, { erro: "Muitas senhas erradas. Espere 15 minutos." }) };
  }
  if (veioDeOutroSite(request)) return { resposta: responder(403, { erro: "Origem não permitida." }) };
  if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/json")) {
    return { resposta: responder(415, { erro: "Formato não suportado." }) };
  }
  const senha = senhaDoPainel(env);
  if (senha.length < TAMANHO_MINIMO_SENHA) {
    return { resposta: responder(503, { erro: `A senha do painel ainda não foi cadastrada (mínimo de ${TAMANHO_MINIMO_SENHA} caracteres).` }) };
  }
  if (!env.SORTEIOS_DB || !env.SITE) return { resposta: responder(503, { erro: "O banco do painel não está ligado a este site." }) };

  const bruto = await lerCorpoLimitado(request, maximoCorpo);
  if (bruto === null) return { resposta: responder(413, { erro: "Arquivo grande demais." }) };
  let corpo;
  try {
    corpo = JSON.parse(bruto || "");
  } catch (e) {
    return { resposta: responder(400, { erro: "Pedido inválido." }) };
  }
  if (!corpo || typeof corpo !== "object" || Array.isArray(corpo)) return { resposta: responder(400, { erro: "Pedido inválido." }) };
  const entrou = (await senhaConfere(corpo.senha, senha)) || (await senhaPropriaConfere(env.SORTEIOS_DB, env.SITE, corpo.senha));
  if (!entrou) {
    contarELimitar(senhasErradas, ip, LIMITE_SENHA_ERRADA, JANELA_SENHA);
    return { resposta: responder(401, { erro: "Senha errada." }) };
  }
  return { corpo };
}

// ---------- Trocar senha: POST /api/painel-senha ----------

export function validarSenhaNova(nova) {
  if (typeof nova !== "string" || nova.length < TAMANHO_MINIMO_SENHA) return `A senha nova precisa ter pelo menos ${TAMANHO_MINIMO_SENHA} caracteres.`;
  if (nova.length > TAMANHO_MAXIMO_SENHA) return `A senha nova pode ter no máximo ${TAMANHO_MAXIMO_SENHA} caracteres.`;
  if (/[\u0000-\u001f\u007f]/.test(nova)) return "A senha nova tem um caractere inválido.";
  return null;
}

export async function tratarSenhaPainel(request, env) {
  const { corpo, resposta } = await entrarNoPainel(request, env, 4 * 1024);
  if (resposta) return resposta;
  if (corpo.acao === "conferir") return responder(200, { ok: true });
  if (corpo.acao !== "trocar") return responder(400, { erro: "Ação desconhecida." });
  const problema = validarSenhaNova(corpo.nova);
  if (problema) return responder(400, { erro: problema });
  const sal = crypto.getRandomValues(new Uint8Array(16));
  const resumo = await resumoPbkdf2(corpo.nova, sal, VOLTAS_PBKDF2);
  const db = env.SORTEIOS_DB;
  await db.prepare(TABELA_SENHAS).run();
  await db
    .prepare(
      "INSERT INTO painel_senhas (site, sal, resumo, voltas, atualizado_em) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT(site) DO UPDATE SET sal = excluded.sal, resumo = excluded.resumo, voltas = excluded.voltas, atualizado_em = excluded.atualizado_em",
    )
    .bind(env.SITE, paraHex(sal), paraHex(resumo), VOLTAS_PBKDF2, new Date().toISOString())
    .run();
  return responder(200, { ok: true });
}
