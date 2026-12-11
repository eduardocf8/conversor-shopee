// Só aceita link https da própria Shopee (nunca "javascript:" ou outro site)
function ehLinkShopee(link) {
  try {
    const url = new URL(link);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" &&
      ["shopee.com.br", "shp.ee"].some((d) => host === d || host.endsWith("." + d));
  } catch (e) {
    return false;
  }
}

// Texto original do botão (vem da configuração do cliente, já no HTML)
const textoBotao = document.getElementById("btn").textContent;

async function converter() {
  const link = document.getElementById("link").value.trim();
  const btn = document.getElementById("btn");
  const erro = document.getElementById("erro");
  const resultado = document.getElementById("resultado");

  erro.classList.remove("mostrar");
  resultado.classList.remove("mostrar");

  if (!link) {
    erro.textContent = "Cole o link do produto primeiro.";
    erro.classList.add("mostrar");
    return;
  }

  btn.disabled = true;
  btn.textContent = "Gerando...";

  try {
    const resp = await fetch("/api/converter", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link: link }),
    });
    const dados = await resp.json();

    if (!resp.ok || dados.erro) {
      erro.textContent = dados.erro || "Algo deu errado. Tente de novo.";
      erro.classList.add("mostrar");
    } else if (!ehLinkShopee(dados.link)) {
      erro.textContent = "Algo deu errado. Tente de novo.";
      erro.classList.add("mostrar");
    } else {
      document.getElementById("linkBox").textContent = dados.link;
      document.getElementById("abrir").href = dados.link;
      resultado.classList.add("mostrar");
    }
  } catch (e) {
    erro.textContent = "Erro de conexão. Tente novamente.";
    erro.classList.add("mostrar");
  }

  btn.disabled = false;
  btn.textContent = textoBotao;
}

function copiar() {
  const texto = document.getElementById("linkBox").textContent;
  navigator.clipboard.writeText(texto);
  const btn = document.querySelector(".copiar");
  const original = btn.textContent;
  btn.textContent = "Copiado! ✓";
  setTimeout(() => { btn.textContent = original; }, 1500);
}

document.getElementById("btn").addEventListener("click", converter);
document.getElementById("copiar").addEventListener("click", copiar);
// Esconde a foto se ela não carregar (inclusive se já falhou antes deste script rodar)
const foto = document.querySelector(".foto");
function esconderFoto() { foto.style.display = "none"; }
foto.addEventListener("error", esconderFoto);
if (foto.complete && foto.naturalWidth === 0) esconderFoto();

// Permite gerar apertando Enter
document.getElementById("link").addEventListener("keypress", function(e) {
  if (e.key === "Enter") converter();
});

// ===== Sorteio (só existe na página dos clientes com sorteio ligado) =====
// As mesmas regras são conferidas de novo no servidor (src/sorteio.js).
const sorteioForm = document.getElementById("sorteioForm");
if (sorteioForm) {
  const campoNome = document.getElementById("sNome");
  const campoPedido = document.getElementById("sPedido");
  const campoWhats = document.getElementById("sWhats");
  const campoAceite = document.getElementById("sAceite");
  const botaoSorteio = document.getElementById("sBotao");
  const erroSorteio = document.getElementById("sErro");

  // Máscara de celular: (xx) xxxxx-xxxx, só números, no máximo 11
  function mascaraCelular(valor) {
    const n = valor.replace(/\D/g, "").slice(0, 11);
    if (n.length <= 2) return n.length ? `(${n}` : "";
    if (n.length <= 7) return `(${n.slice(0, 2)}) ${n.slice(2)}`;
    return `(${n.slice(0, 2)}) ${n.slice(2, 7)}-${n.slice(7)}`;
  }
  campoWhats.addEventListener("input", () => {
    campoWhats.value = mascaraCelular(campoWhats.value);
  });

  const nomeLimpo = () => campoNome.value.trim().replace(/\s+/g, " ");
  const pedidoLimpo = () => campoPedido.value.toUpperCase().replace(/[\s#-]/g, "");
  const whatsLimpo = () => campoWhats.value.replace(/\D/g, "");

  function validarSorteio() {
    const nome = nomeLimpo();
    if (nome.length < 5 || nome.split(" ").length < 2 || !/^[\p{L}\s'.-]+$/u.test(nome)) {
      return { campo: campoNome, erro: "Digite seu nome completo (nome e sobrenome)." };
    }
    if (!/^[A-Z0-9]{10,20}$/.test(pedidoLimpo())) {
      return { campo: campoPedido, erro: "Confira o número do pedido: ele tem letras e números, sem espaços." };
    }
    const whats = whatsLimpo();
    if (whats.length !== 11) {
      return { campo: campoWhats, erro: `O celular precisa ter 11 números com o DDD (você digitou ${whats.length}).` };
    }
    if (!/^[1-9][1-9]9\d{8}$/.test(whats)) {
      return { campo: campoWhats, erro: "Confira o celular: DDD + número começando com 9, ex: (11) 91234-5678." };
    }
    if (!campoAceite.checked) {
      return { campo: campoAceite, erro: "Marque a autorização para participar." };
    }
    return null;
  }

  function mostrarErroSorteio(mensagem, campo) {
    [campoNome, campoPedido, campoWhats].forEach((c) => c.classList.remove("invalido"));
    erroSorteio.textContent = mensagem;
    erroSorteio.classList.add("mostrar");
    if (campo && campo !== campoAceite) campo.classList.add("invalido");
    if (campo) campo.focus();
  }

  sorteioForm.addEventListener("submit", async (evento) => {
    evento.preventDefault();
    erroSorteio.classList.remove("mostrar");
    const problema = validarSorteio();
    if (problema) return mostrarErroSorteio(problema.erro, problema.campo);

    const textoOriginal = botaoSorteio.textContent;
    botaoSorteio.disabled = true;
    botaoSorteio.textContent = "Enviando...";
    try {
      // Modo painel usa /api/sorteios; o modo antigo (sem o atributo) continua em /api/sorteio
      const resp = await fetch(sorteioForm.dataset.endpoint || "/api/sorteio", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nome: nomeLimpo(),
          pedido: pedidoLimpo(),
          whatsapp: whatsLimpo(),
          aceite: campoAceite.checked,
          site: document.getElementById("sSite").value,
          // Vários sorteios ao mesmo tempo: em qual deles é a inscrição
          ...(sorteioForm.dataset.sorteio ? { sorteio: Number(sorteioForm.dataset.sorteio) } : {}),
        }),
      });
      const dados = await resp.json();
      if (!resp.ok || !dados.ok) {
        const campos = { nome: campoNome, pedido: campoPedido, whatsapp: campoWhats, aceite: campoAceite };
        mostrarErroSorteio(dados.erro || "Não consegui salvar agora. Tente de novo.", campos[dados.campo]);
      } else {
        const sucesso = document.createElement("p");
        sucesso.className = "sucesso";
        sucesso.textContent = `Pronto! O pedido ${dados.pedido || pedidoLimpo()} está participando do sorteio. Boa sorte! 🍀`;
        if (sorteioForm.dataset.sorteio) {
          // Lista de sorteios: o formulário continua servindo para os outros sorteios
          sorteioForm.dispatchEvent(new CustomEvent("inscrito", { detail: sucesso }));
          botaoSorteio.disabled = false;
          botaoSorteio.textContent = textoOriginal;
          return;
        }
        sorteioForm.replaceWith(sucesso);
        return;
      }
    } catch (e) {
      mostrarErroSorteio("Erro de conexão. Tente de novo.");
    }
    botaoSorteio.disabled = false;
    botaoSorteio.textContent = textoOriginal;
  });
}

// ===== Sorteio no modo painel: o que aparece vem do painel da dona (/api/sorteios) =====
const sorteioPainel = document.getElementById("sorteioPainel");
if (sorteioPainel) {
  const dataHora = (iso) => {
    const d = new Date(iso);
    const dia = d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" });
    const hora = d.toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
    return `${dia} às ${hora}`;
  };
  const textos = {
    aberto: (s) => ["Comprou pelo meu link? Participe do sorteio!", `Registre o número do seu pedido até ${dataHora(s.fim)}. Cada pedido vale uma chance, e o resultado sai no meu Instagram.`],
    agendado: (s) => ["Comprou pelo meu link? Participe do sorteio!", `As inscrições abrem em ${dataHora(s.inicio)}. Depois da sua compra, volte aqui para registrar o pedido.`],
    pausado: () => ["Inscrições pausadas", "As inscrições voltam em breve. Fique de olho no meu Instagram."],
    encerrado: () => ["Inscrições encerradas", "O resultado sai no meu Instagram. Fique de olho!"],
  };

  // "31/12" quando fecha às 23:59; senão "12/12 às 18:00"
  const ate = (iso) => {
    const d = new Date(iso);
    return d.getHours() === 23 && d.getMinutes() === 59 ? d.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit" }) : dataHora(iso);
  };
  const resumos = {
    aberto: (s) => `${s.premio ? `Prêmio: ${s.premio} · ` : ""}até ${ate(s.fim)}`,
    agendado: (s) => `${s.premio ? `Prêmio: ${s.premio} · ` : ""}abre ${dataHora(s.inicio)}`,
    pausado: () => "Inscrições pausadas",
    encerrado: () => "Encerrado · resultado no meu Instagram",
  };
  const avisos = {
    agendado: (s) => `As inscrições abrem em ${dataHora(s.inicio)}. Depois da sua compra, volte aqui para registrar o pedido.`,
    pausado: () => "As inscrições voltam em breve. Fique de olho no meu Instagram.",
    encerrado: () => "O resultado sai no meu Instagram. Fique de olho!",
  };

  // Vários sorteios: uma lista enxuta; cada sorteio abre ao tocar (um de cada vez)
  function montarLista(lista) {
    const form = document.getElementById("sorteioForm");
    const campoPedido = document.getElementById("sPedido");
    sorteioPainel.classList.add("modo-lista");
    for (const id of ["spSelo", "spTexto", "spPremio", "spRegulamento"]) document.getElementById(id).remove();
    document.getElementById("spTitulo").textContent = "🎁 Comprou pelo meu link? Participe!";
    document.getElementById("sNome").placeholder = "Seu nome e sobrenome";
    document.querySelector('label[for="sPedido"]').textContent = "ID do pedido";
    campoPedido.nextElementSibling.textContent = "Shopee → Eu → Minhas compras → toque no pedido.";

    const inscritos = new Map(); // sorteio -> mensagem de sucesso
    const itens = [];
    function abrir(alvo) {
      for (const it of itens) {
        const abre = it === alvo && !it.el.classList.contains("aberto");
        it.el.classList.toggle("aberto", abre);
        it.cab.setAttribute("aria-expanded", String(abre));
        it.corpo.classList.toggle("escondido", !abre);
        if (abre && it.s.estado === "aberto") {
          document.getElementById("sErro").classList.remove("mostrar");
          form.dataset.sorteio = String(it.s.id);
          if (inscritos.has(it.s.id)) {
            form.classList.add("escondido");
          } else {
            campoPedido.value = "";
            it.corpo.prepend(form);
            form.classList.remove("escondido");
          }
        }
      }
    }
    form.addEventListener("inscrito", (e) => {
      const it = itens.find((x) => String(x.s.id) === form.dataset.sorteio);
      if (!it) return;
      inscritos.set(it.s.id, e.detail);
      form.classList.add("escondido");
      it.corpo.prepend(e.detail);
    });

    for (const s of lista) {
      if (!resumos[s.estado]) continue;
      const el = document.createElement("div");
      el.className = "item";
      const cab = document.createElement("button");
      cab.type = "button";
      cab.className = "cab";
      cab.setAttribute("aria-expanded", "false");
      const nome = document.createElement("span");
      nome.className = "nome";
      const b = document.createElement("b");
      b.textContent = s.nome;
      const small = document.createElement("small");
      small.textContent = resumos[s.estado](s);
      nome.append(b, small);
      const seta = document.createElement("span");
      seta.className = "seta";
      seta.setAttribute("aria-hidden", "true");
      seta.textContent = "▼";
      cab.append(nome, seta);
      const corpo = document.createElement("div");
      corpo.className = "corpo escondido";
      if (avisos[s.estado]) {
        const p = document.createElement("p");
        p.className = "intro";
        p.textContent = avisos[s.estado](s);
        corpo.append(p);
      }
      if (s.regulamento && /^https:\/\//.test(s.regulamento) && s.estado !== "encerrado") {
        const a = document.createElement("a");
        a.className = "regras";
        a.href = s.regulamento;
        a.target = "_blank";
        a.rel = "noopener noreferrer";
        a.textContent = "Ver o regulamento";
        corpo.append(a);
      }
      el.append(cab, corpo);
      const item = { s, el, cab, corpo };
      cab.addEventListener("click", () => abrir(item));
      itens.push(item);
      sorteioPainel.append(el);
    }
    if (!itens.length) return;
    sorteioPainel.classList.remove("escondido");
    if (itens.length === 1) abrir(itens[0]);
  }

  fetch("/api/sorteios")
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      if (s && s.estado === "lista" && Array.isArray(s.sorteios)) return montarLista(s.sorteios);
      if (!s || !textos[s.estado]) return; // nenhum sorteio: o quadro fica escondido
      const [titulo, texto] = textos[s.estado](s);
      document.getElementById("spSelo").textContent = `🎁 ${String(s.nome).toUpperCase()}`;
      document.getElementById("spTitulo").textContent = titulo;
      document.getElementById("spTexto").textContent = texto;
      document.getElementById("spPremio").textContent = s.premio && s.estado !== "encerrado" ? `Prêmio: ${s.premio}` : "";
      const regulamento = document.getElementById("spRegulamento");
      if (s.regulamento && /^https:\/\//.test(s.regulamento)) {
        regulamento.href = s.regulamento;
        regulamento.classList.remove("escondido");
      }
      if (s.estado === "aberto") document.getElementById("sorteioForm").classList.remove("escondido");
      sorteioPainel.classList.remove("escondido");
    })
    .catch(() => {});
}
