#!/usr/bin/env node
// Copia as inscrições de um sorteio do modo antigo (banco D1 próprio, tabela "inscricoes")
// para o painel de sorteios (banco "sorteios" da conta), como um sorteio com nome e período.
//
//   node scripts/migrar-sorteio.js <publicar.json>                       (Cloudflare de verdade)
//   node scripts/migrar-sorteio.js <publicar.json> --local --persist-to <pasta> --config <wrangler.json>
//
// Roda no workflow de publicação duas vezes: antes de publicar (o sorteio já aparece no site novo)
// e depois (pega quem se inscreveu no site antigo nesses segundos). Pode rodar quantas vezes
// quiser: não duplica o sorteio nem as inscrições. O banco antigo só é lido, nunca alterado.
// No fim confere se TODAS as inscrições do banco antigo estão no painel; se faltar uma, sai com erro.
// Nada de dado pessoal no log: só contagens.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const BANCO_NOVO = "sorteios";

// Texto entre aspas simples para o SQL (os dados já foram validados quando a pessoa se inscreveu)
function literal(valor) {
  if (valor === null || valor === undefined) return "NULL";
  if (typeof valor === "number" && Number.isFinite(valor)) return String(valor);
  const texto = String(valor);
  if (/\u0000/.test(texto)) throw new Error("Texto com caractere inválido.");
  return `'${texto.replace(/'/g, "''")}'`;
}

const chaveDe = (m) => `${m.site}:${m.banco_antigo}`;

// Cria (uma vez só) o sorteio no painel e a marca da migração
function sqlCriarSorteio(m, tabelas) {
  const chave = literal(chaveDe(m));
  const site = literal(m.site);
  const nome = literal(m.nome);
  // criado_em fixo = início: junto com site e nome, identifica o sorteio criado por esta migração
  const criado = literal(m.inicio);
  return [
    ...tabelas.map((t) => t.replace(/\s+/g, " ").trim()),
    "CREATE TABLE IF NOT EXISTS sorteio_migracoes (chave TEXT PRIMARY KEY, site TEXT NOT NULL, sorteio_id INTEGER NOT NULL, criado_em TEXT NOT NULL)",
    `INSERT INTO sorteios (site, nome, inicio, fim, premio, regulamento, criado_em) SELECT ${site}, ${nome}, ${literal(m.inicio)}, ${literal(m.fim)}, '', '', ${criado} ` +
      `WHERE NOT EXISTS (SELECT 1 FROM sorteio_migracoes WHERE chave = ${chave}) ` +
      `AND NOT EXISTS (SELECT 1 FROM sorteios WHERE site = ${site} AND nome = ${nome} AND criado_em = ${criado})`,
    `INSERT OR IGNORE INTO sorteio_migracoes (chave, site, sorteio_id, criado_em) ` +
      `SELECT ${chave}, ${site}, id, ${literal(new Date().toISOString())} FROM sorteios WHERE site = ${site} AND nome = ${nome} AND criado_em = ${criado} ORDER BY id LIMIT 1`,
  ]
    .map((linha) => linha + ";")
    .join("\n");
}

// Copia as inscrições (a mesma inscrição nunca entra duas vezes: chave sorteio + pedido)
function sqlCopiar(m, linhas, porComando = 40) {
  const idSorteio = `(SELECT sorteio_id FROM sorteio_migracoes WHERE chave = ${literal(chaveDe(m))})`;
  const comandos = [];
  for (let i = 0; i < linhas.length; i += porComando) {
    const valores = linhas
      .slice(i, i + porComando)
      .map((l) => `(${idSorteio}, ${literal(m.site)}, ${literal(l.pedido)}, ${literal(l.nome)}, ${literal(l.whatsapp)}, ${literal(l.criado_em)})`);
    comandos.push(`INSERT OR IGNORE INTO sorteio_inscricoes (sorteio_id, site, pedido, nome, whatsapp, criado_em) VALUES ${valores.join(", ")};`);
  }
  return comandos.join("\n");
}

const sqlPedidosNovos = (m) =>
  `SELECT pedido FROM sorteio_inscricoes WHERE site = ${literal(m.site)} AND sorteio_id = (SELECT sorteio_id FROM sorteio_migracoes WHERE chave = ${literal(chaveDe(m))})`;

// Quais pedidos do banco antigo ainda não estão no painel
function faltando(antigas, pedidosNovos) {
  const novos = new Set(pedidosNovos);
  return antigas.filter((l) => !novos.has(l.pedido));
}

// ---------- Conversa com o wrangler ----------

function lerJson(texto) {
  const inicio = texto.indexOf("[");
  const fim = texto.lastIndexOf("]");
  if (inicio === -1 || fim < inicio) throw new Error("O wrangler não devolveu JSON.");
  return JSON.parse(texto.slice(inicio, fim + 1));
}

// Nunca mostra o que está entre aspas (pode ser dado de inscrição)
const semDados = (texto) => String(texto || "").replace(/'[^']*'/g, "'…'").slice(0, 2000);

function criarWrangler(opcoes) {
  const base = ["wrangler", "d1", "execute"];
  const local = opcoes.local ? ["--local", ...(opcoes.persistTo ? ["--persist-to", opcoes.persistTo] : [])] : ["--remote"];
  function rodar(args) {
    try {
      return execFileSync("npx", [...base, ...args, ...local, "--config", opcoes.config, "--json", "-y"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 64 * 1024 * 1024,
      });
    } catch (e) {
      const erro = new Error(semDados(e.stderr || e.stdout || e.message));
      erro.saida = semDados((e.stdout || "") + (e.stderr || ""));
      throw erro;
    }
  }
  return {
    consultar(banco, sql) {
      const resposta = lerJson(rodar([banco, "--command", sql]));
      return resposta.flatMap((r) => r.results || []);
    },
    executarArquivo(banco, sql) {
      const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "migracao-"));
      const arquivo = path.join(pasta, "migracao.sql");
      fs.writeFileSync(arquivo, sql, { mode: 0o600 });
      try {
        rodar([banco, "--file", arquivo]);
      } finally {
        fs.rmSync(pasta, { recursive: true, force: true });
      }
    },
  };
}

// Arquivo de configuração só para a migração, com os dois bancos (o do site não muda)
function configComBancos(m) {
  const lista = lerJson(execFileSync("npx", ["wrangler", "d1", "list", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
  const idDe = (nome) => {
    const banco = lista.find((b) => b.name === nome);
    if (!banco) throw new Error(`Não achei o banco "${nome}" na conta.`);
    return banco.uuid;
  };
  const config = {
    name: "migracao-sorteio",
    d1_databases: [
      { binding: "ANTIGO", database_name: m.banco_antigo, database_id: idDe(m.banco_antigo) },
      { binding: "NOVO", database_name: BANCO_NOVO, database_id: idDe(BANCO_NOVO) },
    ],
  };
  const pasta = fs.mkdtempSync(path.join(os.tmpdir(), "migracao-cfg-"));
  const arquivo = path.join(pasta, "wrangler.json");
  fs.writeFileSync(arquivo, JSON.stringify(config));
  return arquivo;
}

async function migrar(m, wrangler) {
  const { TABELAS } = await import("../src/sorteios.js");

  // 1. Lê o banco antigo (só leitura)
  let antigas;
  try {
    antigas = wrangler.consultar(m.banco_antigo, "SELECT pedido, nome, whatsapp, criado_em FROM inscricoes ORDER BY criado_em");
  } catch (e) {
    if (/no such table/i.test(e.message)) antigas = [];
    else throw e;
  }
  console.log(`Inscrições no banco antigo (${m.banco_antigo}): ${antigas.length}`);

  // 2. Cria o sorteio no painel (só na primeira vez) e copia as inscrições
  wrangler.executarArquivo(BANCO_NOVO, sqlCriarSorteio(m, TABELAS));
  if (antigas.length) wrangler.executarArquivo(BANCO_NOVO, sqlCopiar(m, antigas));

  // 3. Confere: todas as inscrições antigas precisam estar no painel
  const novos = wrangler.consultar(BANCO_NOVO, sqlPedidosNovos(m)).map((l) => l.pedido);
  const falta = faltando(antigas, novos);
  console.log(`Inscrições de "${m.nome}" no painel: ${novos.length}`);
  if (falta.length) {
    throw new Error(`${falta.length} inscrição(ões) do banco antigo NÃO estão no painel. Nada foi apagado; rode de novo.`);
  }
  console.log(`Conferido: as ${antigas.length} inscrições do banco antigo estão no painel.`);
  return { antigas: antigas.length, painel: novos.length };
}

module.exports = { literal, sqlCriarSorteio, sqlCopiar, sqlPedidosNovos, faltando, migrar, criarWrangler };

if (require.main === module) {
  const [arquivo, ...resto] = process.argv.slice(2);
  const opcao = (nome) => {
    const i = resto.indexOf(nome);
    return i === -1 ? null : resto[i + 1];
  };
  (async () => {
    const pub = JSON.parse(fs.readFileSync(arquivo, "utf8"));
    if (!pub.migracao) {
      console.log("Sem migração de sorteio neste site.");
      return;
    }
    const local = resto.includes("--local");
    const config = opcao("--config") || configComBancos(pub.migracao);
    await migrar(pub.migracao, criarWrangler({ local, persistTo: opcao("--persist-to"), config }));
  })().catch((e) => {
    console.error(`::error::Migração do sorteio falhou: ${semDados(e.message)}`);
    process.exit(1);
  });
}
