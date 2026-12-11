// Testes da cópia do sorteio antigo para o painel (scripts/migrar-sorteio.js),
// com dois bancos SQLite de verdade no lugar dos bancos D1 da Cloudflare.

import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { TABELAS, tratarSorteiosPublico } from "../src/sorteios.js";

const require = createRequire(import.meta.url);
const { literal, migrar, faltando } = require("../scripts/migrar-sorteio.js");

const M = { banco_antigo: "sorteio-fulana-dezembro", site: "fulana", nome: "Sorteio dezembro", inicio: "2026-12-01T03:00:00.000Z", fim: "2027-01-01T02:59:00.000Z" };

function bancos({ comTabela = true } = {}) {
  const antigo = new DatabaseSync(":memory:");
  if (comTabela) antigo.exec("CREATE TABLE inscricoes (pedido TEXT PRIMARY KEY, nome TEXT NOT NULL, whatsapp TEXT NOT NULL, criado_em TEXT NOT NULL)");
  const novo = new DatabaseSync(":memory:");
  const porNome = { [M.banco_antigo]: antigo, sorteios: novo };
  const wrangler = {
    consultar: (banco, sql) => porNome[banco].prepare(sql).all().map((l) => ({ ...l })),
    executarArquivo: (banco, sql) => {
      assert.equal(banco, "sorteios", "o banco antigo nunca recebe escrita");
      porNome[banco].exec(sql);
    },
  };
  return { antigo, novo, wrangler };
}

const inscrever = (antigo, n, inicio = 0) => {
  const ins = antigo.prepare("INSERT INTO inscricoes VALUES (?, ?, ?, ?)");
  for (let i = inicio; i < inicio + n; i++) ins.run(`2512${String(i).padStart(4, "0")}ABCD${i}`, i === 7 ? "Joana D'Arc" : `Pessoa ${i}`, `1191234${String(i).padStart(4, "0")}`, new Date(Date.UTC(2026, 11, 1, 3, i)).toISOString());
};

const semLog = async (fn) => {
  const original = console.log;
  console.log = () => {};
  try {
    return await fn();
  } finally {
    console.log = original;
  }
};

test("literal: aspas dobradas, números e nulos", () => {
  assert.equal(literal("Joana D'Arc"), "'Joana D''Arc'");
  assert.equal(literal(5), "5");
  assert.equal(literal(null), "NULL");
  assert.throws(() => literal("a\u0000b"));
});

test("faltando: lista só os pedidos que não chegaram", () => {
  assert.deepEqual(faltando([{ pedido: "A" }, { pedido: "B" }], ["A"]), [{ pedido: "B" }]);
});

test("copia todas as inscrições campo a campo e não mexe no banco antigo", async () => {
  const { antigo, novo, wrangler } = bancos();
  inscrever(antigo, 95);
  const antes = antigo.prepare("SELECT * FROM inscricoes ORDER BY pedido").all();

  const r = await semLog(() => migrar(M, wrangler));
  assert.deepEqual(r, { antigas: 95, painel: 95 });

  const sorteios = novo.prepare("SELECT * FROM sorteios").all();
  assert.equal(sorteios.length, 1);
  assert.equal(sorteios[0].nome, "Sorteio dezembro");
  assert.equal(sorteios[0].inicio, M.inicio);
  assert.equal(sorteios[0].fim, M.fim);
  const copiadas = novo.prepare("SELECT pedido, nome, whatsapp, criado_em FROM sorteio_inscricoes WHERE sorteio_id = ? AND site = 'fulana' ORDER BY pedido").all(sorteios[0].id);
  assert.deepEqual(copiadas.map((l) => ({ ...l })), antes.map((l) => ({ ...l })));
  assert.deepEqual(antigo.prepare("SELECT * FROM inscricoes ORDER BY pedido").all(), antes, "banco antigo intacto");
});

test("rodar de novo não duplica nada e pega quem entrou depois", async () => {
  const { antigo, novo, wrangler } = bancos();
  inscrever(antigo, 30);
  await semLog(() => migrar(M, wrangler));
  await semLog(() => migrar(M, wrangler));
  assert.equal(novo.prepare("SELECT COUNT(*) AS n FROM sorteios").get().n, 1);
  assert.equal(novo.prepare("SELECT COUNT(*) AS n FROM sorteio_inscricoes").get().n, 30);

  inscrever(antigo, 3, 30); // entraram no site antigo enquanto ele era trocado
  const r = await semLog(() => migrar(M, wrangler));
  assert.deepEqual(r, { antigas: 33, painel: 33 });
  assert.equal(novo.prepare("SELECT COUNT(*) AS n FROM sorteios").get().n, 1);
});

test("depois de copiado, o sorteio aparece no site e não perde nada com inscrições novas", async () => {
  const { antigo, novo, wrangler } = bancos();
  inscrever(antigo, 10);
  await semLog(() => migrar(M, wrangler));
  // inscrição nova pelo site novo, entre as duas cópias da publicação
  novo.prepare("INSERT INTO sorteio_inscricoes (sorteio_id, site, pedido, nome, whatsapp, criado_em) VALUES (1, 'fulana', 'NOVO1', 'Nova Pessoa', '11999999999', '2026-12-11T10:00:00.000Z')").run();
  const r = await semLog(() => migrar(M, wrangler));
  assert.deepEqual(r, { antigas: 10, painel: 11 });
});

test("banco antigo sem a tabela (ninguém se inscreveu): cria o sorteio vazio", async () => {
  const { novo, wrangler } = bancos({ comTabela: false });
  const r = await semLog(() => migrar(M, wrangler));
  assert.deepEqual(r, { antigas: 0, painel: 0 });
  assert.equal(novo.prepare("SELECT COUNT(*) AS n FROM sorteios").get().n, 1);
});

test("se alguma inscrição não chegar, para com erro (sem mostrar dados)", async () => {
  const { antigo, wrangler } = bancos();
  inscrever(antigo, 5);
  const quebrado = { ...wrangler, executarArquivo: (banco, sql) => wrangler.executarArquivo(banco, sql.split("\n").filter((l) => !l.startsWith("INSERT OR IGNORE INTO sorteio_inscricoes")).join("\n")) };
  await assert.rejects(semLog(() => migrar(M, quebrado)), (e) => /5 inscrição\(ões\)/.test(e.message) && !e.message.includes("Pessoa"));
});

test("as tabelas criadas são as mesmas que o painel usa", async () => {
  const { novo, wrangler } = bancos();
  await semLog(() => migrar(M, wrangler));
  for (const t of TABELAS) novo.exec(t); // CREATE TABLE IF NOT EXISTS: não dá erro
  const nomes = novo.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((l) => l.name);
  for (const nome of ["sorteios", "sorteio_inscricoes", "sorteio_migracoes"]) assert.ok(nomes.includes(nome), nome);
  assert.equal(typeof tratarSorteiosPublico, "function");
});
