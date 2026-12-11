#!/usr/bin/env node
// Monta o site de um cliente a partir do modelo.
//
//   node scripts/montar.js <cliente>             -> gera dist/<cliente>/
//   node scripts/montar.js <cliente> --publicar  -> idem, exigindo account_id (usado no deploy)
//
// Lê clientes/<cliente>/config.json e clientes/<cliente>/foto.jpg, valida tudo
// e escreve em dist/<cliente>/:
//   public/          a página
//   wrangler.jsonc   configuração da Cloudflare
//   functions/       (só no tipo "pages") o conversor como Pages Function
//   publicar.json    conta, tipo, nome, account_id e banco do sorteio, lidos pelo workflow de publicação

const fs = require("fs");
const path = require("path");

const RAIZ = path.join(__dirname, "..");
const TAMANHO_MAXIMO_FOTO = 1024 * 1024;

class ConfigInvalida extends Error {}

const texto = (min, max) => (v, campo) => {
  if (typeof v !== "string") throw new ConfigInvalida(`"${campo}" precisa ser um texto.`);
  const n = [...v].length;
  if (n < min || n > max) throw new ConfigInvalida(`"${campo}" precisa ter entre ${min} e ${max} caracteres (tem ${n}).`);
};
const padrao = (regex, explicacao) => (v, campo) => {
  if (typeof v !== "string" || !regex.test(v)) throw new ConfigInvalida(`"${campo}" inválido: ${explicacao}.`);
};
const booleano = (v, campo) => {
  if (typeof v !== "boolean") throw new ConfigInvalida(`"${campo}" precisa ser true ou false.`);
};
// Campo que pode ficar de fora do config.json
const opcional = (regra) => {
  if (typeof regra === "function") return Object.assign((v, campo) => regra(v, campo), { opcional: true });
  // Grupo de campos opcional (ex: "sorteio"): marca escondida, não vira campo aceito no config
  return Object.defineProperty({ ...regra }, "__opcional", { value: true, enumerable: false });
};
const ehOpcional = (regra) => Boolean(regra.opcional || regra.__opcional);

// Fontes disponíveis, hospedadas junto com o site (modelo/fontes/<nome>/), pesos usados pela página
const FONTES = {
  fredoka: { familia: "Fredoka", arquivo: (peso) => `fredoka-latin-${peso}-normal.woff2`, pesos: [400, 600, 700] },
};

// Fontes da aba Aparência do painel (mesma lista de src/aparencia.js; o teste confere)
const FONTES_PAINEL = {
  fredoka: { pasta: "fredoka", arquivo: "fredoka-latin-700-normal.woff2" },
  poppins: { pasta: "poppins", arquivo: "poppins-latin-700-normal.woff2" },
  montserrat: { pasta: "montserrat", arquivo: "montserrat-latin-700-normal.woff2" },
  nunito: { pasta: "nunito", arquivo: "nunito-latin-700-normal.woff2" },
  quicksand: { pasta: "quicksand", arquivo: "quicksand-latin-700-normal.woff2" },
  playfair: { pasta: "playfair-display", arquivo: "playfair-display-latin-700-normal.woff2" },
  lora: { pasta: "lora", arquivo: "lora-latin-700-normal.woff2" },
};

const cor = padrao(/^#[0-9a-fA-F]{6}$/, "use uma cor no formato #RRGGBB, ex: #ee4d2d");

const ESQUEMA = {
  nome: texto(1, 60),
  titulo: texto(1, 80),
  subtitulo: texto(0, 120),
  descricao: texto(0, 200),
  texto_botao: texto(1, 40),
  mostrar_faixa_cupons: booleano,
  texto_faixa_cupons: texto(0, 80),
  cores: {
    principal: cor,
    escura: cor,
    fundo: cor,
    // Opcionais: sem elas, a página usa "fundo" e a faixa de cupons usa tons da cor principal
    fundo_pagina: opcional(cor),
    faixa_fundo: opcional(cor),
    faixa_texto: opcional(cor),
  },
  fonte: opcional(padrao(new RegExp(`^(?:${Object.keys(FONTES).join("|")})$`), `fontes disponíveis: ${Object.keys(FONTES).join(", ")} (ou tire o campo pra usar a padrão)`)),
  // Opcional: formulário de inscrição no sorteio (nome, número do pedido e WhatsApp)
  sorteio: opcional({
    selo: texto(1, 40),
    titulo: texto(1, 100),
    texto: texto(0, 300),
    // Nome da base (ex: "dezembro"): trocar começa uma base nova, vazia; a antiga fica guardada na Cloudflare
    base: opcional(padrao(/^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/, "só letras minúsculas, números e hífen, ex: dezembro")),
    regulamento: opcional(padrao(/^https:\/\/[^\s"'<>]{1,300}$/, "use um link completo começando com https://")),
  }),
  // Opcional: sorteios controlados pela dona do site no painel (/painel), um banco por conta
  sorteio_painel: opcional(booleano),
  // Opcional: quantos sorteios o painel deixa acontecer ao mesmo tempo (1 a 3; sem o campo, 1)
  sorteios_simultaneos: opcional((v, campo) => {
    if (!Number.isInteger(v) || v < 1 || v > 3) throw new ConfigInvalida(`"${campo}" precisa ser 1, 2 ou 3.`);
  }),
  // Opcional: copia as inscrições de um sorteio do modo antigo (banco próprio) para o painel,
  // como um sorteio com nome e período. O banco antigo não é apagado.
  migrar_sorteio: opcional({
    banco: padrao(/^sorteio-[a-z0-9-]{1,50}$/, 'nome do banco antigo, ex: "sorteio-vegrassi-dezembro"'),
    nome: texto(1, 40),
    inicio: padrao(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?[-+]\d{2}:\d{2}$/, "data com fuso, ex: 2026-12-01T00:00-03:00"),
    fim: padrao(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?[-+]\d{2}:\d{2}$/, "data com fuso, ex: 2026-12-31T23:59-03:00"),
  }),
  // Opcional: a dona do site muda foto, textos, cores, fonte e alinhamento no painel (/painel)
  aparencia_painel: opcional(booleano),
  sub_id: padrao(/^[A-Za-z0-9]{1,100}$/, "só letras sem acento e números (exigência da Shopee)"),
  cloudflare: {
    conta: padrao(/^(?:clientes|pessoal)$/, 'use "clientes" (conta Cloudflare dos clientes) ou "pessoal" (sua conta)'),
    tipo: padrao(/^(?:pages|workers)$/, 'use "pages" (endereço nome.pages.dev) ou "workers" (nome.<conta>.workers.dev)'),
    nome_projeto: padrao(/^[a-z0-9](?:[a-z0-9-]{0,56}[a-z0-9])?$/, "só letras minúsculas, números e hífen, até 58 caracteres (vira o endereço do site)"),
    account_id: padrao(/^(?:[0-9a-f]{32})?$/, "copie o Account ID do painel da Cloudflare (32 letras/números)"),
  },
};

function validar(obj, esquema, prefixo = "") {
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
    throw new ConfigInvalida(`"${prefixo || "config"}" precisa ser um objeto { }.`);
  }
  for (const chave of Object.keys(obj)) {
    if (!Object.prototype.hasOwnProperty.call(esquema, chave) || chave === "__opcional") throw new ConfigInvalida(`Campo desconhecido "${prefixo}${chave}" (erro de digitação?).`);
  }
  for (const [chave, regra] of Object.entries(esquema)) {
    const campo = prefixo + chave;
    if (!(chave in obj)) {
      if (ehOpcional(regra)) continue;
      throw new ConfigInvalida(`Falta o campo "${campo}".`);
    }
    if (typeof regra === "function") regra(obj[chave], campo);
    else validar(obj[chave], regra, campo + ".");
  }
}

function escaparHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function lerConfig(cliente, raiz = RAIZ) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(cliente || "")) {
    throw new ConfigInvalida(`Nome de cliente inválido: "${cliente}". Use o nome da pasta em clientes/ (letras minúsculas, números e hífen).`);
  }
  const pasta = path.join(raiz, "clientes", cliente);
  const arquivo = path.join(pasta, "config.json");
  if (!fs.existsSync(arquivo)) throw new ConfigInvalida(`Não achei ${path.relative(raiz, arquivo)}.`);
  let config;
  try {
    config = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  } catch (e) {
    throw new ConfigInvalida(`config.json não é um JSON válido: ${e.message}`);
  }
  validar(config, ESQUEMA);
  if ((config.titulo.match(/\n/g) || []).length > 1) {
    throw new ConfigInvalida(`"titulo" pode ter no máximo uma quebra de linha (\\n).`);
  }
  if (config.sorteio && config.sorteio_painel) {
    throw new ConfigInvalida(`Use "sorteio" (modo antigo) ou "sorteio_painel": true, não os dois.`);
  }
  if ((config.sorteios_simultaneos || config.migrar_sorteio) && !config.sorteio_painel) {
    throw new ConfigInvalida(`"sorteios_simultaneos" e "migrar_sorteio" precisam de "sorteio_painel": true.`);
  }
  if (config.migrar_sorteio && config.cloudflare.tipo !== "pages") {
    throw new ConfigInvalida(`"migrar_sorteio" só funciona em sites do tipo "pages".`);
  }
  if (config.migrar_sorteio && !(new Date(config.migrar_sorteio.fim) > new Date(config.migrar_sorteio.inicio))) {
    throw new ConfigInvalida(`"migrar_sorteio.fim" precisa ser depois de "migrar_sorteio.inicio".`);
  }
  if (config.aparencia_painel && config.cloudflare.tipo !== "pages") {
    throw new ConfigInvalida(`"aparencia_painel" só funciona em sites do tipo "pages".`);
  }
  if (config.mostrar_faixa_cupons && !config.texto_faixa_cupons.trim()) {
    throw new ConfigInvalida(`"texto_faixa_cupons" não pode ficar vazio com a faixa ligada.`);
  }

  const foto = path.join(pasta, "foto.jpg");
  if (!fs.existsSync(foto)) throw new ConfigInvalida(`Falta a foto: ${path.relative(raiz, foto)}.`);
  const bytes = fs.readFileSync(foto);
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    throw new ConfigInvalida("foto.jpg não é um JPEG de verdade (converta a imagem pra JPG).");
  }
  if (bytes.length > TAMANHO_MAXIMO_FOTO) {
    throw new ConfigInvalida(`foto.jpg tem ${(bytes.length / 1024 / 1024).toFixed(1)} MB; reduza pra menos de 1 MB (ex: 400x400 px).`);
  }
  return { config, foto: bytes };
}

const CORES_OPCIONAIS = { fundo_pagina: "--fundo-pagina", faixa_fundo: "--faixa-fundo", faixa_texto: "--faixa-texto" };

function cssCoresOpcionais(cores) {
  return Object.entries(CORES_OPCIONAIS)
    .filter(([campo]) => cores[campo])
    .map(([campo, variavel]) => `    ${variavel}: ${cores[campo]};`)
    .join("\n");
}

function cssFonte(nome) {
  if (!nome) return "";
  const fonte = FONTES[nome];
  const faces = fonte.pesos
    .map((peso) => `  @font-face { font-family: "${fonte.familia}"; src: url("fontes/${fonte.arquivo(peso)}") format("woff2"); font-weight: ${peso}; font-display: swap; }`)
    .join("\n");
  return `${faces}\n  body, button, input { font-family: "${fonte.familia}", -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }`;
}

function gerarHtml(modelo, config) {
  let html = modelo.replace(/<!--FAIXA_CUPONS-->\n?([\s\S]*?)<!--\/FAIXA_CUPONS-->\n?/, config.mostrar_faixa_cupons ? "$1" : "");
  const sorteio = config.sorteio;
  html = html.replace(/<!--SORTEIO-->\n?([\s\S]*?)<!--\/SORTEIO-->\n?/, sorteio ? "$1" : "");
  html = html.replace(/<!--SORTEIO_PAINEL-->\n?([\s\S]*?)<!--\/SORTEIO_PAINEL-->\n?/, config.sorteio_painel ? "$1" : "");
  html = html.replace(/<!--SORTEIO_REGULAMENTO-->\n?([\s\S]*?)<!--\/SORTEIO_REGULAMENTO-->\n?/, sorteio && sorteio.regulamento ? "$1" : "");
  const valores = {
    NOME: config.nome,
    // Aba do navegador e prévia de link: uma linha só ("\n" vira " • ")
    TITULO: config.titulo.replace(/\s*\n\s*/g, " • "),
    SUBTITULO: config.subtitulo,
    DESCRICAO: config.descricao,
    TEXTO_BOTAO: config.texto_botao,
    TEXTO_FAIXA_CUPONS: config.texto_faixa_cupons,
    COR_PRINCIPAL: config.cores.principal,
    COR_ESCURA: config.cores.escura,
    COR_FUNDO: config.cores.fundo,
  };
  if (sorteio) {
    Object.assign(valores, {
      SORTEIO_SELO: sorteio.selo,
      SORTEIO_TITULO: sorteio.titulo,
      SORTEIO_TEXTO: sorteio.texto,
      SORTEIO_REGULAMENTO: sorteio.regulamento || "",
    });
  }
  html = html.replace(/\{\{([A-Z_]+)\}\}/g, (_, chave) => {
    // Título da página: "\n" no config vira quebra de linha (<br>), depois de escapar o texto
    // CSS da fonte: montado só a partir da lista fixa FONTES, nunca de texto do cliente
    if (chave === "CSS_FONTE") return cssFonte(config.fonte);
    // Cores opcionais: só valores já validados como #RRGGBB
    if (chave === "CSS_CORES_OPCIONAIS") return cssCoresOpcionais(config.cores);
    if (chave === "TITULO_LINHAS") return escaparHtml(config.titulo).replace(/\s*\n\s*/g, "<br>");
    if (!(chave in valores)) throw new Error(`Marcador desconhecido no modelo: {{${chave}}}`);
    return escaparHtml(valores[chave]);
  });
  return html;
}

const LIMITADOR = [{ name: "LIMITADOR", namespace_id: "1001", simple: { limit: 10, period: 60 } }];

function gerarWranglerWorkers(config) {
  const wrangler = {
    $schema: "../../node_modules/wrangler/config-schema.json",
    name: config.cloudflare.nome_projeto,
    main: "../../src/worker.js",
    compatibility_date: "2026-09-01",
    workers_dev: true,
    assets: {
      directory: "./public",
      binding: "ASSETS",
      run_worker_first: ["/api/*"],
    },
    vars: { SUB_ID: config.sub_id, SITE: config.cloudflare.nome_projeto },
    ratelimits: LIMITADOR,
    observability: { enabled: true },
  };
  if (config.cloudflare.account_id) wrangler.account_id = config.cloudflare.account_id;
  return JSON.stringify(wrangler, null, 2) + "\n";
}

// No Pages o account_id vai pela variável CLOUDFLARE_ACCOUNT_ID (ver publicar.yml).
// O Pages não aceita o limitador nativo ("ratelimits"); fica só o limite por IP do converter.js.
function gerarWranglerPages(config) {
  const wrangler = {
    name: config.cloudflare.nome_projeto,
    pages_build_output_dir: "./public",
    compatibility_date: "2026-09-01",
  };
  return JSON.stringify(wrangler, null, 2) + "\n";
}

// Funções do sorteio no Pages (a gravação e a área do dono)
function gerarFuncoesSorteio() {
  const cabecalho = "// Gerado por scripts/montar.js — não edite à mão.\n";
  return {
    "sorteio.js": `${cabecalho}import { tratarInscricao } from "../../../../src/sorteio.js";\n\nexport const onRequest = ({ request, env }) => tratarInscricao(request, env);\n`,
    "sorteio-admin.js": `${cabecalho}import { tratarAdmin } from "../../../../src/sorteio.js";\n\nexport const onRequest = ({ request, env }) => tratarAdmin(request, env);\n`,
  };
}

// Funções do painel de sorteios; o SITE vai no código (separa os sorteios de cada site no banco da conta)
function gerarFuncoesPainel(config) {
  const maximo = config.sorteios_simultaneos > 1 ? config.sorteios_simultaneos : null;
  const cabecalho =
    `// Gerado por scripts/montar.js — não edite à mão.\nconst SITE = ${JSON.stringify(config.cloudflare.nome_projeto)};\n` +
    (maximo ? `const SORTEIOS_MAXIMO = ${maximo};\n` : "");
  const extra = maximo ? "SITE, SORTEIOS_MAXIMO" : "SITE";
  return {
    "sorteios.js": `${cabecalho}import { tratarSorteiosPublico } from "../../../../src/sorteios.js";\n\nexport const onRequest = ({ request, env }) => tratarSorteiosPublico(request, { ...env, ${extra} });\n`,
    "sorteios-admin.js": `${cabecalho}import { tratarSorteiosAdmin } from "../../../../src/sorteios.js";\n\nexport const onRequest = ({ request, env }) => tratarSorteiosAdmin(request, { ...env, ${extra} });\n`,
  };
}

// Como o site foi publicado: ponto de partida da aba Aparência e do botão "Voltar ao original"
function aparenciaPadrao(config) {
  return {
    titulo: config.titulo,
    subtitulo: config.subtitulo,
    texto_botao: config.texto_botao,
    faixa: config.mostrar_faixa_cupons,
    texto_faixa: config.texto_faixa_cupons,
    alinhamento: "centro",
    fonte: config.fonte || "padrao",
    cores: {
      principal: config.cores.principal.toLowerCase(),
      cartao: "#ffffff",
      pagina: (config.cores.fundo_pagina || config.cores.fundo).toLowerCase(),
    },
  };
}

// Funções da aba Aparência: a página inicial (functions/index.js), a foto e o painel
function gerarFuncoesAparencia(config) {
  const cabecalho = `// Gerado por scripts/montar.js — não edite à mão.\nconst SITE = ${JSON.stringify(config.cloudflare.nome_projeto)};\n`;
  return {
    "index.js": `${cabecalho}import { aplicarAparencia } from "../../../src/aparencia.js";\n\nexport const onRequest = (contexto) => aplicarAparencia(contexto.request, { ...contexto.env, SITE }, (pedido) => contexto.next(pedido));\n`,
    "api/foto.js": `${cabecalho}import { tratarFoto } from "../../../../src/aparencia.js";\n\nexport const onRequest = ({ request, env }) => tratarFoto(request, { ...env, SITE });\n`,
    "api/aparencia-admin.js": `${cabecalho}const PADRAO = ${JSON.stringify(aparenciaPadrao(config))};\nimport { tratarAparenciaAdmin } from "../../../../src/aparencia.js";\n\nexport const onRequest = ({ request, env }) => tratarAparenciaAdmin(request, { ...env, SITE, PADRAO });\n`,
  };
}

// Página do painel: só as abas ligadas no config
function gerarPainelHtml(modelo, config) {
  let html = modelo.replace(/<!--ABA_SORTEIOS-->\n?([\s\S]*?)<!--\/ABA_SORTEIOS-->\n?/g, config.sorteio_painel ? "$1" : "");
  html = html.replace(/<!--ABA_APARENCIA-->\n?([\s\S]*?)<!--\/ABA_APARENCIA-->\n?/g, config.aparencia_painel ? "$1" : "");
  html = html.replace(/<!--DUAS_ABAS-->\n?([\s\S]*?)<!--\/DUAS_ABAS-->\n?/g, config.sorteio_painel && config.aparencia_painel ? "$1" : "");
  return html;
}

// O Pages só roda funções da pasta functions/; o SUB_ID vai direto no código
// porque as "vars" do arquivo de configuração não chegam às funções do Pages.
function gerarFuncaoPages(config) {
  return `// Gerado por scripts/montar.js — não edite à mão.
import { tratarConversao } from "../../../../src/converter.js";

const SUB_ID = ${JSON.stringify(config.sub_id)};

export const onRequest = ({ request, env }) => tratarConversao(request, { ...env, SUB_ID });
`;
}

function montar(cliente, { raiz = RAIZ, saida = path.join(raiz, "dist"), publicar = false } = {}) {
  const { config, foto } = lerConfig(cliente, raiz);
  if (publicar && !config.cloudflare.account_id) {
    throw new ConfigInvalida(`Preencha "cloudflare.account_id" em clientes/${cliente}/config.json antes de publicar.`);
  }

  const destino = path.join(saida, cliente);
  const publico = path.join(destino, "public");
  fs.rmSync(destino, { recursive: true, force: true });
  fs.mkdirSync(publico, { recursive: true });

  const modelo = path.join(raiz, "modelo");
  fs.writeFileSync(path.join(publico, "index.html"), gerarHtml(fs.readFileSync(path.join(modelo, "index.html"), "utf8"), config));
  fs.copyFileSync(path.join(modelo, "app.js"), path.join(publico, "app.js"));
  fs.copyFileSync(path.join(modelo, "_headers"), path.join(publico, "_headers"));
  fs.writeFileSync(path.join(publico, "foto.jpg"), foto);
  if (config.sorteio_painel || config.aparencia_painel) {
    // Painel do site: /painel, com as abas ligadas no config
    fs.writeFileSync(path.join(publico, "painel.html"), gerarPainelHtml(fs.readFileSync(path.join(modelo, "painel.html"), "utf8"), config));
    fs.copyFileSync(path.join(modelo, "painel.js"), path.join(publico, "painel.js"));
  }
  if (config.sorteio_painel) {
    fs.copyFileSync(path.join(modelo, "sorteios-admin.js"), path.join(publico, "sorteios-admin.js"));
  }
  if (config.aparencia_painel) {
    fs.copyFileSync(path.join(modelo, "painel-aparencia.js"), path.join(publico, "painel-aparencia.js"));
    fs.mkdirSync(path.join(publico, "fontes", "painel"), { recursive: true });
    for (const { pasta, arquivo } of Object.values(FONTES_PAINEL)) {
      fs.copyFileSync(path.join(modelo, "fontes", pasta, arquivo), path.join(publico, "fontes", "painel", arquivo));
    }
  }
  if (config.sorteio) {
    fs.copyFileSync(path.join(modelo, "sorteio-admin.html"), path.join(publico, "sorteio-admin.html"));
    fs.copyFileSync(path.join(modelo, "sorteio-admin.js"), path.join(publico, "sorteio-admin.js"));
  }
  if (config.fonte) {
    const fonte = FONTES[config.fonte];
    fs.mkdirSync(path.join(publico, "fontes"), { recursive: true });
    for (const peso of fonte.pesos) {
      fs.copyFileSync(path.join(modelo, "fontes", config.fonte, fonte.arquivo(peso)), path.join(publico, "fontes", fonte.arquivo(peso)));
    }
  }
  if (config.cloudflare.tipo === "pages") {
    fs.writeFileSync(path.join(destino, "wrangler.jsonc"), gerarWranglerPages(config));
    fs.mkdirSync(path.join(destino, "functions", "api"), { recursive: true });
    fs.writeFileSync(path.join(destino, "functions", "api", "converter.js"), gerarFuncaoPages(config));
    if (config.sorteio_painel) {
      for (const [arquivo, codigo] of Object.entries(gerarFuncoesPainel(config))) {
        fs.writeFileSync(path.join(destino, "functions", "api", arquivo), codigo);
      }
    }
    if (config.sorteio_painel || config.aparencia_painel) {
      // Troca de senha do painel (vale para as duas abas)
      const cabecalho = `// Gerado por scripts/montar.js — não edite à mão.\nconst SITE = ${JSON.stringify(config.cloudflare.nome_projeto)};\n`;
      fs.writeFileSync(
        path.join(destino, "functions", "api", "painel-senha.js"),
        `${cabecalho}import { tratarSenhaPainel } from "../../../../src/painel.js";\n\nexport const onRequest = ({ request, env }) => tratarSenhaPainel(request, { ...env, SITE });\n`,
      );
    }
    if (config.aparencia_painel) {
      for (const [arquivo, codigo] of Object.entries(gerarFuncoesAparencia(config))) {
        fs.writeFileSync(path.join(destino, "functions", arquivo), codigo);
      }
    }
    if (config.sorteio) {
      for (const [arquivo, codigo] of Object.entries(gerarFuncoesSorteio())) {
        fs.writeFileSync(path.join(destino, "functions", "api", arquivo), codigo);
      }
    }
  } else {
    fs.writeFileSync(path.join(destino, "wrangler.jsonc"), gerarWranglerWorkers(config));
  }
  const dadosPublicacao = {
    conta: config.cloudflare.conta,
    tipo: config.cloudflare.tipo,
    nome: config.cloudflare.nome_projeto,
    account_id: config.cloudflare.account_id,
    // Banco D1 do sorteio: o workflow cria (se faltar) e liga ao site como SORTEIO_DB
    sorteio_banco: config.sorteio
      ? `sorteio-${config.cloudflare.nome_projeto}${config.sorteio.base ? `-${config.sorteio.base}` : ""}`
      : null,
    // Painel do site (sorteios e aparência): um banco por conta Cloudflare, ligado como SORTEIOS_DB
    sorteios_banco: config.sorteio_painel || config.aparencia_painel ? "sorteios" : null,
  };
  if (config.migrar_sorteio) {
    // Lido por scripts/migrar-sorteio.js no workflow (antes e depois de publicar)
    const m = config.migrar_sorteio;
    dadosPublicacao.migracao = {
      banco_antigo: m.banco,
      site: config.cloudflare.nome_projeto,
      nome: m.nome,
      inicio: new Date(m.inicio).toISOString(),
      fim: new Date(m.fim).toISOString(),
    };
  }
  fs.writeFileSync(path.join(destino, "publicar.json"), JSON.stringify(dadosPublicacao, null, 2) + "\n");
  return destino;
}

module.exports = { montar, lerConfig, gerarHtml, escaparHtml, ConfigInvalida, FONTES_PAINEL, aparenciaPadrao };

if (require.main === module) {
  const [cliente, ...opcoes] = process.argv.slice(2);
  try {
    const destino = montar(cliente, { publicar: opcoes.includes("--publicar") });
    console.log(`Site de "${cliente}" montado em ${path.relative(process.cwd(), destino) || "."}`);
  } catch (e) {
    if (e instanceof ConfigInvalida) {
      console.error(`Erro na configuração de "${cliente}": ${e.message}`);
      process.exit(1);
    }
    throw e;
  }
}
