// Testes do painel de sorteios (src/sorteios.js) com SQLite de verdade (node:sqlite),
// num adaptador que imita a interface do D1 da Cloudflare.

import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { tratarSorteiosPublico, tratarSorteiosAdmin, estadoDe, sorteioDaVez, sorteiosDaVez, maximoDe, validarSorteio } from "../src/sorteios.js";

function bancoD1() {
  const sqlite = new DatabaseSync(":memory:");
  return {
    sqlite,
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
let db;
let ipSeq = 0;
beforeEach(() => {
  db = bancoD1();
});

const envDe = (site = "fulana", extra = {}) => ({ SORTEIOS_DB: db, SITE: site, SORTEIO_SENHA: SENHA, ...extra });
const MIN = 60 * 1000;
const em = (minutos) => new Date(Date.now() + minutos * MIN).toISOString();

function req(caminho, corpo, { metodo = "POST", ip, headers = {} } = {}) {
  ip = ip || `10.9.${ipSeq >> 8}.${++ipSeq & 255}`;
  const init = { method: metodo, headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...headers } };
  if (metodo !== "GET") init.body = JSON.stringify(corpo);
  return new Request("https://fulana.pages.dev" + caminho, init);
}

async function admin(acao, extra = {}, env = envDe(), opcoes) {
  const resp = await tratarSorteiosAdmin(req("/api/sorteios-admin", { senha: SENHA, acao, ...extra }, opcoes), env);
  const tipo = resp.headers.get("content-type") || "";
  return { status: resp.status, corpo: tipo.includes("json") ? await resp.json() : await resp.text() };
}

async function publico(env = envDe()) {
  const resp = await tratarSorteiosPublico(req("/api/sorteios", null, { metodo: "GET" }), env);
  return resp.json();
}

const VALIDO = { nome: "Maria da Silva", pedido: "251201ABCD1234", whatsapp: "11912345678", aceite: true };
async function inscrever(corpo = VALIDO, env = envDe()) {
  const resp = await tratarSorteiosPublico(req("/api/sorteios", corpo), env);
  return { status: resp.status, corpo: await resp.json() };
}

const criar = (dados, env) => admin("criar", { nome: "Sorteio dezembro", inicio: em(-60), fim: em(60 * 24), premio: "Kit", regulamento: "", ...dados }, env);

// ---------- Regras de período ----------

test("estado: agendado, aberto, pausado, encerrado (inclusive encerrado antes da hora)", () => {
  const s = { inicio: "2026-12-10T00:00:00.000Z", fim: "2026-12-20T00:00:00.000Z", pausado: 0, encerrado_em: null, apagado_em: null };
  assert.equal(estadoDe(s, "2026-12-09T00:00:00.000Z"), "agendado");
  assert.equal(estadoDe(s, "2026-12-15T00:00:00.000Z"), "aberto");
  assert.equal(estadoDe({ ...s, pausado: 1 }, "2026-12-15T00:00:00.000Z"), "pausado");
  assert.equal(estadoDe(s, "2026-12-20T00:00:00.000Z"), "encerrado");
  assert.equal(estadoDe({ ...s, encerrado_em: "2026-12-12T00:00:00.000Z" }, "2026-12-15T00:00:00.000Z"), "encerrado");
  assert.equal(estadoDe({ ...s, apagado_em: "x" }, "2026-12-15T00:00:00.000Z"), "apagado");
});

test("sorteio da vez: o aberto; senão o próximo agendado; senão o último encerrado", () => {
  const a = { id: 1, inicio: "2026-11-01T00:00:00.000Z", fim: "2026-11-30T00:00:00.000Z" };
  const b = { id: 2, inicio: "2026-12-01T00:00:00.000Z", fim: "2026-12-31T00:00:00.000Z" };
  const c = { id: 3, inicio: "2027-01-01T00:00:00.000Z", fim: "2027-01-31T00:00:00.000Z" };
  assert.equal(sorteioDaVez([a, b, c], "2026-12-05T00:00:00.000Z").id, 2);
  assert.equal(sorteioDaVez([a, c], "2026-12-05T00:00:00.000Z").id, 3);
  assert.equal(sorteioDaVez([a, b], "2027-02-01T00:00:00.000Z").id, 2);
  assert.equal(sorteioDaVez([{ ...b, apagado_em: "x" }], "2027-02-01T00:00:00.000Z"), null);
});

test("validação dos dados do sorteio", () => {
  const agora = new Date().toISOString();
  const ok = { nome: "Black Friday", inicio: em(-10), fim: em(10) };
  assert.ok(validarSorteio(ok, agora).dados);
  assert.match(validarSorteio({ ...ok, nome: "" }, agora).erro, /nome/);
  assert.match(validarSorteio({ ...ok, nome: "x".repeat(41) }, agora).erro, /nome/);
  assert.match(validarSorteio({ ...ok, fim: ok.inicio }, agora).erro, /depois da abertura/);
  assert.match(validarSorteio({ ...ok, inicio: em(-100), fim: em(-50) }, agora).erro, /futuro/);
  assert.match(validarSorteio({ ...ok, inicio: "ontem" }, agora).erro, /data/);
  assert.match(validarSorteio({ ...ok, regulamento: "javascript:alert(1)" }, agora).erro, /https/);
  assert.match(validarSorteio({ ...ok, premio: "p".repeat(81) }, agora).erro, /prêmio/);
});

// ---------- Fluxo completo ----------

test("sem sorteio: o site não mostra o quadro e não aceita inscrição", async () => {
  assert.deepEqual(await publico(), { estado: "nenhum" });
  assert.equal((await inscrever()).status, 409);
});

test("criar, inscrever, contar, exportar e apagar", async () => {
  assert.equal((await criar()).status, 200);
  const s = await publico();
  assert.equal(s.estado, "aberto");
  assert.equal(s.nome, "Sorteio dezembro");
  assert.equal(s.premio, "Kit");

  assert.equal((await inscrever()).status, 200);
  const repetido = await inscrever({ ...VALIDO, nome: "Outra Pessoa", pedido: "251201abcd1234" });
  assert.equal(repetido.status, 409);
  assert.equal(repetido.corpo.campo, "pedido");
  assert.equal((await inscrever({ ...VALIDO, pedido: "251201EFGH5678", nome: "João Souza" })).status, 200);

  const { corpo: lista } = await admin("listar");
  assert.equal(lista.sorteios.length, 1);
  assert.equal(lista.sorteios[0].inscricoes, 2);
  assert.equal(lista.sorteios[0].da_vez, true);

  const csv = await admin("exportar", { id: lista.sorteios[0].id });
  assert.equal(csv.status, 200);
  assert.ok(csv.corpo.includes('"Maria da Silva";"251201ABCD1234";"(11) 91234-5678"'));
  assert.ok(csv.corpo.includes("João Souza"));

  assert.equal((await admin("apagar", { id: lista.sorteios[0].id })).status, 400, "sem APAGAR não apaga");
  assert.equal((await admin("apagar", { id: lista.sorteios[0].id, confirmacao: "APAGAR" })).status, 200);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sorteio_inscricoes").get().n, 0);
  const depois = (await admin("listar")).corpo.sorteios[0];
  assert.equal(depois.estado, "apagado");
  assert.deepEqual(await publico(), { estado: "nenhum" }, "apagado some do site");
});

test("um sorteio aberto por vez: períodos que se cruzam são recusados; agendar o próximo pode", async () => {
  await criar({ nome: "Dezembro", inicio: em(-60), fim: em(600) });
  const cruzado = await criar({ nome: "12.12", inicio: em(300), fim: em(900) });
  assert.equal(cruzado.status, 409);
  assert.match(cruzado.corpo.erro, /Dezembro/);
  assert.equal((await criar({ nome: "Janeiro", inicio: em(600), fim: em(1200) })).status, 200, "encostado no fim pode");
  assert.equal((await publico()).nome, "Dezembro");
});

test("encerrar antes da hora libera o período para outro sorteio", async () => {
  await criar({ nome: "Dezembro", inicio: em(-60), fim: em(600) });
  const id = (await admin("listar")).corpo.sorteios[0].id;
  assert.equal((await admin("encerrar", { id })).status, 200);
  assert.equal((await publico()).estado, "encerrado");
  assert.equal((await inscrever()).status, 409);
  assert.equal((await criar({ nome: "12.12", inicio: em(1), fim: em(300) })).status, 200);
  assert.equal((await publico()).nome, "12.12");
  assert.equal((await publico()).estado, "agendado");
});

test("pausar e retomar", async () => {
  await criar();
  const id = (await admin("listar")).corpo.sorteios[0].id;
  await admin("pausar", { id, pausado: true });
  assert.equal((await publico()).estado, "pausado");
  assert.equal((await inscrever()).status, 409);
  await admin("pausar", { id, pausado: false });
  assert.equal((await inscrever()).status, 200);
});

test("agendado: aparece no site mas ainda não aceita inscrição", async () => {
  await criar({ inicio: em(60), fim: em(120) });
  const s = await publico();
  assert.equal(s.estado, "agendado");
  assert.equal((await inscrever()).status, 409);
});

test("editar: muda dados, respeita o cruzamento e não mexe nas inscrições", async () => {
  await criar({ nome: "Dezembro", inicio: em(-60), fim: em(600) });
  await criar({ nome: "Janeiro", inicio: em(700), fim: em(900) });
  await inscrever();
  const [jan, dez] = (await admin("listar")).corpo.sorteios;
  assert.equal(jan.nome, "Janeiro");
  const edita = (extra) => admin("editar", { id: dez.id, nome: "Dezembro!", inicio: dez.inicio, fim: dez.fim, premio: "Novo", regulamento: "https://x.com/r", ...extra });
  assert.equal((await edita({ fim: em(800) })).status, 409, "esticar até cruzar com janeiro");
  assert.equal((await edita()).status, 200);
  const s = await publico();
  assert.equal(s.nome, "Dezembro!");
  assert.equal(s.premio, "Novo");
  assert.equal(s.regulamento, "https://x.com/r");
  assert.equal((await admin("listar")).corpo.sorteios.find((x) => x.id === dez.id).inscricoes, 1);
});

test("um site nunca vê nem mexe nos sorteios de outro", async () => {
  await criar({ nome: "Da Fulana" }, envDe("fulana"));
  await inscrever(VALIDO, envDe("fulana"));
  const ciclana = envDe("ciclana");
  assert.deepEqual(await publico(ciclana), { estado: "nenhum" });
  assert.equal((await admin("listar", {}, ciclana)).corpo.sorteios.length, 0);
  const idFulana = (await admin("listar")).corpo.sorteios[0].id;
  for (const acao of ["exportar", "encerrar", "pausar"]) {
    assert.equal((await admin(acao, { id: idFulana, pausado: true }, ciclana)).status, 404, acao);
  }
  assert.equal((await admin("apagar", { id: idFulana, confirmacao: "APAGAR" }, ciclana)).status, 404);
  assert.equal((await admin("editar", { id: idFulana, nome: "x", inicio: em(-1), fim: em(10) }, ciclana)).status, 404);
  // e o mesmo período pode existir em sites diferentes
  assert.equal((await criar({ nome: "Da Ciclana" }, ciclana)).status, 200);
  assert.equal((await admin("listar")).corpo.sorteios[0].inscricoes, 1);
});

test("painel: senha errada, sem senha cadastrada, bloqueio por tentativas e outro site", async () => {
  const errada = await tratarSorteiosAdmin(req("/api/sorteios-admin", { senha: "x", acao: "listar" }), envDe());
  assert.equal(errada.status, 401);
  assert.equal((await admin("listar", {}, envDe("fulana", { SORTEIO_SENHA: "curta" }))).status, 503);
  const ip = "203.0.113.77";
  for (let i = 0; i < 5; i++) await tratarSorteiosAdmin(req("/api/sorteios-admin", { senha: "x" + i, acao: "listar" }, { ip }), envDe());
  assert.equal((await admin("listar", {}, envDe(), { ip })).status, 429);
  assert.equal((await admin("listar", {}, envDe(), { headers: { origin: "https://evil.com" } })).status, 403);
});

test("inscrição: validações e proteções iguais às do modo antigo", async () => {
  await criar();
  for (const [mudanca, campo] of [[{ nome: "Maria" }, "nome"], [{ pedido: "12" }, "pedido"], [{ whatsapp: "1191234567" }, "whatsapp"], [{ aceite: false }, "aceite"]]) {
    const r = await inscrever({ ...VALIDO, ...mudanca });
    assert.equal(r.status, 400);
    assert.equal(r.corpo.campo, campo);
  }
  assert.equal((await inscrever({ ...VALIDO, site: "robo" })).status, 200);
  assert.equal(db.sqlite.prepare("SELECT COUNT(*) AS n FROM sorteio_inscricoes").get().n, 0, "robô não grava");
  const r = await tratarSorteiosPublico(req("/api/sorteios", VALIDO, { headers: { origin: "https://evil.com" } }), envDe());
  assert.equal(r.status, 403);
});

test("sem banco ligado: site esconde o quadro, painel avisa", async () => {
  assert.deepEqual(await publico({ SITE: "fulana" }), { estado: "nenhum" });
  assert.equal((await admin("listar", {}, { SITE: "fulana", SORTEIO_SENHA: SENHA })).status, 503);
});

// ---------- Vários sorteios ao mesmo tempo (sorteios_simultaneos) ----------

const envVarios = (extra = {}) => envDe("fulana", { SORTEIOS_MAXIMO: 3, ...extra });

test("máximo de sorteios: 1 por padrão, até 3, valores estranhos voltam para 1", () => {
  assert.equal(maximoDe({}), 1);
  assert.equal(maximoDe({ SORTEIOS_MAXIMO: 3 }), 3);
  assert.equal(maximoDe({ SORTEIOS_MAXIMO: "2" }), 2);
  assert.equal(maximoDe({ SORTEIOS_MAXIMO: 9 }), 1);
  assert.equal(maximoDe({ SORTEIOS_MAXIMO: "abc" }), 1);
});

test("sorteios da vez: os que ainda não acabaram, por data de início; senão o último", () => {
  const base = Date.now();
  const agora = new Date(base).toISOString();
  const s = (id, ini, fim, extra = {}) => ({ id, inicio: new Date(base + ini * MIN).toISOString(), fim: new Date(base + fim * MIN).toISOString(), ...extra });
  const lista = [s(1, -100, 100), s(2, -50, 50), s(3, 10, 200), s(4, -300, -200), s(5, -10, 10, { apagado_em: "x" })];
  assert.deepEqual(sorteiosDaVez(lista, agora, 3).map((x) => x.id), [1, 2, 3]);
  assert.deepEqual(sorteiosDaVez(lista, agora, 2).map((x) => x.id), [1, 2]);
  assert.deepEqual(sorteiosDaVez([s(4, -300, -200)], agora, 3).map((x) => x.id), [4]);
});

test("vários sorteios: o site recebe a lista e cada inscrição vai para o sorteio escolhido", async () => {
  const env = envVarios();
  assert.deepEqual(await publico(env), { estado: "nenhum" });
  assert.equal((await criar({ nome: "Sorteio dezembro", inicio: em(-600), fim: em(6000) }, env)).status, 200);
  assert.equal((await criar({ nome: "Sorteio 12/12", inicio: em(-60), fim: em(600), premio: "Kit de maquiagem" }, env)).status, 200);

  const site = await publico(env);
  assert.equal(site.estado, "lista");
  assert.deepEqual(site.sorteios.map((x) => [x.nome, x.estado]), [["Sorteio dezembro", "aberto"], ["Sorteio 12/12", "aberto"]]);
  const [dez, doze] = site.sorteios;

  const semEscolher = await inscrever(VALIDO, env);
  assert.equal(semEscolher.status, 400, "com dois abertos, precisa dizer qual");

  assert.equal((await inscrever({ ...VALIDO, sorteio: doze.id }, env)).status, 200);
  assert.equal((await inscrever({ ...VALIDO, sorteio: doze.id }, env)).status, 409, "repetido no mesmo sorteio");
  assert.equal((await inscrever({ ...VALIDO, sorteio: dez.id }, env)).status, 200, "o mesmo pedido pode entrar no outro sorteio");
  assert.equal((await inscrever({ ...VALIDO, sorteio: 999 }, env)).status, 409, "sorteio que não existe");

  const { corpo } = await admin("listar", {}, env);
  assert.equal(corpo.maximo, 3);
  const contagem = Object.fromEntries(corpo.sorteios.map((x) => [x.nome, [x.inscricoes, x.da_vez]]));
  assert.deepEqual(contagem, { "Sorteio dezembro": [1, true], "Sorteio 12/12": [1, true] });
});

test("vários sorteios: com um só aberto, a inscrição sem escolher vai para ele", async () => {
  const env = envVarios();
  await criar({ nome: "Dezembro", inicio: em(-60), fim: em(600) }, env);
  await criar({ nome: "Janeiro", inicio: em(700), fim: em(1200) }, env);
  const site = await publico(env);
  assert.deepEqual(site.sorteios.map((x) => x.estado), ["aberto", "agendado"]);
  assert.equal((await inscrever(VALIDO, env)).status, 200);
  const janeiro = site.sorteios[1].id;
  assert.equal((await inscrever({ ...VALIDO, pedido: "251201EFGH5678", sorteio: janeiro }, env)).status, 409, "agendado ainda não aceita");
});

test("vários sorteios: até 3 ao mesmo tempo; o 4º é recusado com a regra clara", async () => {
  const env = envVarios();
  for (const nome of ["A", "B", "C"]) assert.equal((await criar({ nome, inicio: em(-60), fim: em(600) }, env)).status, 200);
  const quarto = await criar({ nome: "D", inicio: em(-30), fim: em(300) }, env);
  assert.equal(quarto.status, 409);
  assert.match(quarto.corpo.erro, /no máximo 3 sorteios ao mesmo tempo/);
  assert.match(quarto.corpo.erro, /"A"/);
  assert.equal((await criar({ nome: "D", inicio: em(600), fim: em(900) }, env)).status, 200, "depois que acabam, pode");
});

test("sem SORTEIOS_MAXIMO o site continua no modo de um sorteio só", async () => {
  await criar({ nome: "Dezembro", inicio: em(-60), fim: em(600) });
  const site = await publico();
  assert.equal(site.estado, "aberto");
  assert.equal(site.nome, "Dezembro");
  assert.equal((await admin("listar")).corpo.maximo, 1);
});
