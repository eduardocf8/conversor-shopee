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
    mostrarAba(abasPainel[0].nome);
  } catch (e) {
    aviso(e.message, "erro");
  }
  $("entrar").disabled = false;
});
campoSenha.addEventListener("keypress", (e) => {
  if (e.key === "Enter") $("entrar").click();
});
