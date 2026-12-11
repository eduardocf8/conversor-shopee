// Aba Sorteios do painel do site ($, campoSenha, aviso e abasPainel vêm do painel.js)
let sorteios = [];
let editandoId = null;

const ROTULOS = { aberto: "● INSCRIÇÕES ABERTAS", agendado: "AGENDADO", pausado: "PAUSADO", encerrado: "ENCERRADO", apagado: "DADOS APAGADOS" };

const qtd = (n) => `${n} ${n === 1 ? "inscrição" : "inscrições"}`;

const dataCurta = (iso) =>
  new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

// "2026-12-12T03:00:00.000Z" -> "2026-12-12T00:00" (hora local, para o campo datetime-local)
function paraCampo(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}
const deCampo = (valor) => (valor ? new Date(valor).toISOString() : "");

async function chamar(acao, extra = {}) {
  return fetch("/api/sorteios-admin", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ senha: campoSenha.value, acao, ...extra }),
  });
}

async function acao(nome, extra, sucesso) {
  limparAviso();
  const resp = await chamar(nome, extra);
  const dados = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(dados.erro || "Algo deu errado. Tente de novo.");
  await carregar();
  if (sucesso) aviso(sucesso, "ok");
  return dados;
}

function botao(texto, classe, aoClicar) {
  const b = document.createElement("button");
  b.textContent = texto;
  if (classe) b.className = classe;
  b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      await aoClicar();
    } catch (e) {
      aviso(e.message, "erro");
    }
    b.disabled = false;
  });
  return b;
}

async function baixar(s) {
  limparAviso();
  const resp = await chamar("exportar", { id: s.id });
  if (!resp.ok) {
    const dados = await resp.json().catch(() => ({}));
    throw new Error(dados.erro || "Não consegui baixar.");
  }
  const nomeArquivo = (resp.headers.get("Content-Disposition") || "").match(/filename="([^"]+)"/);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await resp.blob());
  link.download = nomeArquivo ? nomeArquivo[1] : "inscricoes.csv";
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  aviso("Planilha baixada. Ela abre no Excel ou no Google Planilhas.", "ok");
}

async function apagar(s) {
  const confirmacao = window.prompt(`Apagar ${qtd(s.inscricoes)} de "${s.nome}"? Isso não tem volta. Digite APAGAR para confirmar.`);
  if (confirmacao === null) return;
  if (confirmacao.trim() !== "APAGAR") return aviso("Não apaguei: era preciso digitar APAGAR.", "erro");
  await acao("apagar", { id: s.id, confirmacao: "APAGAR" }, `As inscrições de "${s.nome}" foram apagadas.`);
}

function linha(rotulo, valor) {
  const div = document.createElement("div");
  div.className = "linha";
  const a = document.createElement("span");
  a.textContent = rotulo;
  const b = document.createElement("span");
  b.textContent = valor;
  div.append(a, b);
  return div;
}

// Um quadro para cada sorteio da vez (até 3 nos sites com vários sorteios ao mesmo tempo)
function desenharAtuais(lista) {
  const area = $("atuais");
  area.replaceChildren();
  if (!lista.length) {
    const card = document.createElement("div");
    card.className = "card";
    area.append(card);
    desenharAtual(card, null);
    return;
  }
  for (const s of lista) {
    const card = document.createElement("div");
    card.className = "card";
    area.append(card);
    desenharAtual(card, s);
  }
}

function desenharAtual(card, s) {
  if (!s) {
    const p = document.createElement("p");
    p.className = "vazio";
    p.textContent = "Nenhum sorteio no momento. Crie um logo abaixo: o formulário aparece no site no horário de abertura.";
    card.append(p);
    return;
  }
  const etq = document.createElement("span");
  etq.className = `etq e-${s.estado}`;
  etq.textContent = ROTULOS[s.estado];
  const h2 = document.createElement("h2");
  h2.textContent = s.nome;
  const grande = document.createElement("div");
  grande.className = "grande";
  grande.textContent = s.inscricoes;
  const legenda = document.createElement("div");
  legenda.className = "sub";
  legenda.style.margin = "0 0 8px";
  legenda.textContent = "inscrições até agora";
  card.append(etq, h2, grande, legenda, linha("Abre", dataCurta(s.inicio)), linha("Fecha", dataCurta(s.fim_efetivo)));
  if (s.premio) card.append(linha("Prêmio", s.premio));

  const b1 = document.createElement("div");
  b1.className = "btns";
  b1.append(botao("Baixar planilha", "", () => baixar(s)), botao("Editar", "sec", async () => editar(s)));
  card.append(b1);
  if (s.estado !== "encerrado") {
    const b2 = document.createElement("div");
    b2.className = "btns";
    const pausado = s.estado === "pausado";
    if (s.estado === "aberto" || pausado) {
      b2.append(botao(pausado ? "Retomar inscrições" : "Pausar inscrições", "sec", () =>
        acao("pausar", { id: s.id, pausado: !pausado }, pausado ? "Inscrições retomadas." : "Inscrições pausadas.")));
    }
    b2.append(botao("Encerrar agora", "perigo", async () => {
      if (!window.confirm(`Encerrar "${s.nome}" agora? Ninguém mais consegue se inscrever.`)) return;
      await acao("encerrar", { id: s.id }, "Sorteio encerrado.");
    }));
    card.append(b2);
  } else {
    const b2 = document.createElement("div");
    b2.className = "btns";
    b2.append(botao("Apagar inscrições", "perigo", () => apagar(s)));
    card.append(b2);
  }
}

function desenharAnteriores(lista) {
  const area = $("anteriores");
  area.replaceChildren();
  if (!lista.length) {
    const p = document.createElement("p");
    p.className = "vazio";
    p.textContent = "Ainda não há sorteios anteriores.";
    area.append(p);
    return;
  }
  for (const s of lista) {
    const item = document.createElement("div");
    item.className = "ant";
    const info = document.createElement("div");
    info.textContent = s.nome;
    const det = document.createElement("small");
    det.textContent = `${dataCurta(s.inicio).slice(0, 5)} a ${dataCurta(s.fim_efetivo).slice(0, 5)} · ${s.estado === "apagado" ? "dados apagados" : `${qtd(s.inscricoes)} · ${s.estado}`}`;
    info.append(det);
    const btns = document.createElement("div");
    btns.className = "btns";
    if (s.estado !== "apagado") {
      btns.append(botao("Planilha", "mini sec", () => baixar(s)), botao("Apagar", "mini perigo", () => apagar(s)));
    }
    item.append(info, btns);
    area.append(item);
  }
}

function limparFormulario() {
  editandoId = null;
  for (const id of ["fNome", "fInicio", "fFim", "fPremio", "fRegulamento"]) $(id).value = "";
  $("formTitulo").textContent = "➕ Começar um sorteio novo";
  $("salvar").textContent = "Criar sorteio";
  $("cancelarEdicao").classList.add("escondido");
}

function editar(s) {
  editandoId = s.id;
  $("fNome").value = s.nome;
  $("fInicio").value = paraCampo(s.inicio);
  $("fFim").value = paraCampo(s.fim);
  $("fPremio").value = s.premio;
  $("fRegulamento").value = s.regulamento;
  $("formTitulo").textContent = `✏️ Editar "${s.nome}"`;
  $("salvar").textContent = "Salvar alterações";
  $("cancelarEdicao").classList.remove("escondido");
  $("fNome").scrollIntoView({ block: "center" });
}

async function carregar() {
  const resp = await chamar("listar");
  const dados = await resp.json().catch(() => ({}));
  if (!resp.ok) throw new Error(dados.erro || "Não consegui entrar.");
  sorteios = dados.sorteios;
  const daVez = sorteios.filter((s) => s.da_vez && s.estado !== "apagado").sort((a, b) => (a.inicio < b.inicio ? -1 : 1));
  desenharAtuais(daVez);
  desenharAnteriores(sorteios.filter((s) => !daVez.includes(s)));
  if (dados.maximo > 1) {
    $("regraSorteios").textContent = `Dá para ter até ${dados.maximo} sorteios ao mesmo tempo, cada um com a própria planilha. Os anteriores continuam guardados até você apagar.`;
  }
}

abasPainel.push({ nome: "sorteios", carregar });

$("salvar").addEventListener("click", async () => {
  const dados = {
    nome: $("fNome").value,
    inicio: deCampo($("fInicio").value),
    fim: deCampo($("fFim").value),
    premio: $("fPremio").value,
    regulamento: $("fRegulamento").value,
  };
  $("salvar").disabled = true;
  try {
    if (editandoId) await acao("editar", { id: editandoId, ...dados }, "Alterações salvas.");
    else await acao("criar", dados, "Sorteio criado.");
    limparFormulario();
  } catch (e) {
    aviso(e.message, "erro");
  }
  $("salvar").disabled = false;
});
$("cancelarEdicao").addEventListener("click", limparFormulario);
