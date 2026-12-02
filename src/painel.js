// ============================================================
//  PAINEL DO SITE — entrada comum das abas (Sorteios e Aparência).
//
//  Confere método, origem, formato e senha antes de qualquer ação.
//  A senha fica num Secret do site: PAINEL_SENHA (ou SORTEIO_SENHA,
//  nome usado pelos primeiros sites com sorteio). Cinco senhas
//  erradas do mesmo IP travam o painel por 15 minutos, somando
//  todas as abas.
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
  if (!(await senhaConfere(corpo.senha, senha))) {
    contarELimitar(senhasErradas, ip, LIMITE_SENHA_ERRADA, JANELA_SENHA);
    return { resposta: responder(401, { erro: "Senha errada." }) };
  }
  return { corpo };
}
