// Testes da troca de senha do painel (src/painel.js) com SQLite de verdade (node:sqlite),
// num adaptador que imita a interface do D1 da Cloudflare.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { tratarSenhaPainel, validarSenhaNova } from "../src/painel.js";
import { tratarAparenciaAdmin } from "../src/aparencia.js";
import { tratarSorteiosAdmin } from "../src/sorteios.js";
import worker from "../src/worker.js";

let sqlite;
function bancoD1() {
  sqlite = new DatabaseSync(":memory:");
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

const MESTRA = "chave-mestra-do-dono-123";
const NOVA = "minha senha nova 2026";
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

let db;
let ipSeq = 0;
beforeEach(() => {
  db = bancoD1();
});

const envDe = (site = "fulana", extra = {}) => ({ SORTEIOS_DB: db, SITE: site, PAINEL_SENHA: MESTRA, PADRAO, ...extra });

function req(caminho, corpo, ip) {
  ip = ip || `10.9.${ipSeq >> 8}.${++ipSeq & 255}`;
  return new Request("https://fulana.pages.dev" + caminho, {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip },
    body: JSON.stringify(corpo),
  });
}

async function trocar(senha, nova, env = envDe(), ip) {
  const resp = await tratarSenhaPainel(req("/api/painel-senha", { senha, acao: "trocar", nova }, ip), env);
  return { status: resp.status, corpo: await resp.json() };
}
const aparencia = async (senha, env = envDe()) => (await tratarAparenciaAdmin(req("/api/aparencia-admin", { senha, acao: "ler" }), env)).status;
const sorteios = async (senha, env = envDe()) => (await tratarSorteiosAdmin(req("/api/sorteios-admin", { senha, acao: "listar" }), env)).status;

test("senha nova: mínimo de 12, máximo de 200, sem caractere de controle", () => {
  assert.match(validarSenhaNova("curta"), /pelo menos 12/);
  assert.match(validarSenhaNova(undefined), /pelo menos 12/);
  assert.match(validarSenhaNova("a".repeat(201)), /no máximo 200/);
  assert.match(validarSenhaNova("senha com\nquebra"), /inválido/);
  assert.equal(validarSenhaNova("senha boa de doze"), null);
  assert.equal(validarSenhaNova("çãé senha com acento 🙂"), null);
});

test("troca: a senha nova abre as duas abas na hora, e a chave mestra continua valendo", async () => {
  assert.equal(await aparencia(NOVA), 401, "antes de trocar, a senha nova não entra");
  const r = await trocar(MESTRA, NOVA);
  assert.equal(r.status, 200);
  assert.deepEqual(r.corpo, { ok: true });
  assert.equal(await aparencia(NOVA), 200);
  assert.equal(await sorteios(NOVA), 200);
  assert.equal(await aparencia(MESTRA), 200, "a chave mestra do dono continua entrando");
});

test("troca de novo: a senha anterior da dona para de valer", async () => {
  await trocar(MESTRA, NOVA);
  const outra = "outra senha bem comprida";
  assert.equal((await trocar(NOVA, outra)).status, 200, "dá para trocar usando a própria senha");
  assert.equal(await aparencia(outra), 200);
  assert.equal(await aparencia(NOVA), 401);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM painel_senhas").get().n, 1);
});

test("banco guarda só o resumo com sal, nunca a senha", async () => {
  await trocar(MESTRA, NOVA);
  const linha = sqlite.prepare("SELECT * FROM painel_senhas").get();
  assert.equal(linha.site, "fulana");
  assert.match(linha.sal, /^[0-9a-f]{32}$/);
  assert.match(linha.resumo, /^[0-9a-f]{64}$/);
  assert.ok(linha.voltas >= 10000);
  assert.ok(!JSON.stringify(linha).includes(NOVA));
  // Mesma senha em outro site: sal diferente, resumo diferente
  await trocar(MESTRA, NOVA, envDe("ciclana"));
  const outra = sqlite.prepare("SELECT * FROM painel_senhas WHERE site = 'ciclana'").get();
  assert.notEqual(outra.sal, linha.sal);
  assert.notEqual(outra.resumo, linha.resumo);
});

test("a senha da dona de um site não abre o painel de outro site", async () => {
  await trocar(MESTRA, NOVA, envDe("fulana"));
  assert.equal(await aparencia(NOVA, envDe("ciclana")), 401);
  assert.equal((await trocar(NOVA, "tentando trocar a de la", envDe("ciclana"))).status, 401);
});

test("recusa: senha atual errada, senha nova curta e ação desconhecida", async () => {
  const errada = await trocar("senha-que-nao-existe", NOVA);
  assert.equal(errada.status, 401);
  assert.equal(await aparencia(NOVA), 401, "nada mudou");
  const curta = await trocar(MESTRA, "curta");
  assert.equal(curta.status, 400);
  assert.match(curta.corpo.erro, /pelo menos 12/);
  const resp = await tratarSenhaPainel(req("/api/painel-senha", { senha: MESTRA, acao: "apagar" }), envDe());
  assert.equal(resp.status, 400);
  const conferir = await tratarSenhaPainel(req("/api/painel-senha", { senha: MESTRA, acao: "conferir" }), envDe());
  assert.equal(conferir.status, 200);
});

test("sem a chave mestra cadastrada, o painel continua fechado mesmo com senha própria", async () => {
  await trocar(MESTRA, NOVA);
  assert.equal(await aparencia(NOVA, envDe("fulana", { PAINEL_SENHA: undefined })), 503);
});

test("senha errada na troca conta para a trava de 5 tentativas", async () => {
  const ip = "10.77.0.1";
  for (let i = 0; i < 5; i++) assert.equal((await trocar("errada-" + i, NOVA, envDe(), ip)).status, 401);
  assert.equal((await trocar(MESTRA, NOVA, envDe(), ip)).status, 429);
});

test("worker: /api/painel-senha chega na troca de senha", async () => {
  const resp = await worker.fetch(req("/api/painel-senha", { senha: MESTRA, acao: "trocar", nova: NOVA }), envDe(), {});
  assert.equal(resp.status, 200);
  assert.equal(await aparencia(NOVA), 200);
});
