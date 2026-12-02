// Painel do site: entrada com a senha e troca de abas.
// Cada aba (painel-aparencia.js, sorteios-admin.js) se registra em abasPainel.
// A senha é conferida no servidor a cada ação; nada fica guardado no navegador.
const $ = (id) => document.getElementById(id);
const campoSenha = $("senha");
const abasPainel = [];

function aviso(texto, tipo) {
  const msg = $("msg");
  msg.textContent = texto;
  msg.className = `msg mostrar ${tipo}`;
  msg.scrollIntoView({ block: "nearest" });
}
const limparAviso = () => ($("msg").className = "msg");

function mostrarAba(nome) {
  document.body.dataset.aba = nome;
  for (const secao of document.querySelectorAll("section.aba")) secao.classList.toggle("escondido", secao.dataset.aba !== nome);
  for (const b of document.querySelectorAll(".abas button")) {
    b.classList.toggle("ativa", b.dataset.aba === nome);
    b.setAttribute("aria-selected", String(b.dataset.aba === nome));
  }
}

for (const b of document.querySelectorAll(".abas button")) {
  b.addEventListener("click", () => {
    limparAviso();
    mostrarAba(b.dataset.aba);
  });
}

$("entrar").addEventListener("click", async () => {
  limparAviso();
  $("entrar").disabled = true;
  try {
    // Uma aba de cada vez: senha errada conta uma tentativa só
    for (const aba of abasPainel) await aba.carregar();
    $("login").classList.add("escondido");
    $("painel").classList.remove("escondido");
    $("abrirTrocaSenha").classList.remove("escondido");
    mostrarAba(abasPainel[0].nome);
  } catch (e) {
    aviso(e.message, "erro");
  }
  $("entrar").disabled = false;
});
campoSenha.addEventListener("keypress", (e) => {
  if (e.key === "Enter") $("entrar").click();
});

// ---------- Trocar senha ----------

const TAMANHO_MINIMO_SENHA = 12;

function fecharTrocaSenha() {
  $("trocaSenha").classList.add("escondido");
  $("abrirTrocaSenha").classList.remove("ativo");
  for (const id of ["tsAtual", "tsNova", "tsRepetir"]) $(id).value = "";
  mostrarForca();
}

// Barrinha de força: tamanho e mistura de tipos de caractere
function mostrarForca() {
  const s = $("tsNova").value;
  const tipos = [/[a-z]/, /[A-Z]/, /[0-9]/, /[^a-zA-Z0-9]/].filter((r) => r.test(s)).length;
  let pontos = 0;
  if (s.length >= TAMANHO_MINIMO_SENHA) pontos = 1 + (s.length >= 16 ? 1 : 0) + (tipos >= 2 ? 1 : 0) + (s.length >= 20 || tipos >= 3 ? 1 : 0);
  [...$("tsForca").children].forEach((barra, i) => barra.classList.toggle("on", i < pontos));
}

$("abrirTrocaSenha").addEventListener("click", () => {
  limparAviso();
  if (!$("trocaSenha").classList.contains("escondido")) return fecharTrocaSenha();
  $("trocaSenha").classList.remove("escondido");
  $("abrirTrocaSenha").classList.add("ativo");
  $("tsAtual").focus();
});
$("tsCancelar").addEventListener("click", fecharTrocaSenha);
$("tsNova").addEventListener("input", mostrarForca);

$("tsTrocar").addEventListener("click", async () => {
  limparAviso();
  const atual = $("tsAtual").value;
  const nova = $("tsNova").value;
  if (!atual) return aviso("Digite a senha atual.", "erro");
  if (nova.length < TAMANHO_MINIMO_SENHA) return aviso(`A senha nova precisa ter pelo menos ${TAMANHO_MINIMO_SENHA} caracteres.`, "erro");
  if (nova !== $("tsRepetir").value) return aviso("As duas senhas novas não são iguais.", "erro");
  $("tsTrocar").disabled = true;
  try {
    const resp = await fetch("/api/painel-senha", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ senha: atual, acao: "trocar", nova }),
    });
    const dados = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(resp.status === 401 ? "A senha atual está errada." : dados.erro || "Algo deu errado. Tente de novo.");
    campoSenha.value = nova;
    fecharTrocaSenha();
    aviso("Senha trocada! Use a senha nova da próxima vez que entrar.", "ok");
  } catch (e) {
    aviso(e.message, "erro");
  }
  $("tsTrocar").disabled = false;
});
