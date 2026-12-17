(() => {
  "use strict";

  /* ---------- utilitários ---------- */
  const $ = id => document.getElementById(id);
  const R = v => (Number(v) || 0).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const DIAS = ["Seg", "Ter", "Qua", "Qui", "Sex", "Sáb", "Dom"];
  const pad = n => String(n).padStart(2, "0");
  const dt = s => new Date(s + "T12:00:00Z");
  const add = (s, n) => { const d = dt(s); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const hoje = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const br = s => s.split("-").reverse().join("/");
  const nomeDia = s => DIAS[(dt(s).getUTCDay() + 6) % 7];
  const segunda = s => add(s, -((dt(s).getUTCDay() + 6) % 7));   // segunda-feira da semana da data

  /* Faixas de desempenho do dia, em relação à meta diária */
  const FAIXA_PERTO = 0.7;   // abaixo disso: vermelho
  const FAIXA_META = 1;      // a partir daqui: verde
  const FAIXA_MUITO = 1.3;   // a partir daqui: RGB

  let U = {};
  try { U = JSON.parse(localStorage.getItem("uber-semanal-conexao") || "{}"); } catch (_) { /* sem conexão salva */ }
  const S = { dias: [], semanas: [], config: { metaSemanal: 0, diasTrab: 6, dizimo: 10 } };

  /* ---------- API (Apps Script) ---------- */
  const status = t => { $("status").textContent = t; };
  async function api(action, payload) {
    if (!U.url) throw new Error("Conecte a planilha primeiro.");
    const r = payload
      ? await fetch(U.url, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ token: U.token, action, ...payload }) })
      : await fetch(`${U.url}?action=${action}&token=${encodeURIComponent(U.token)}`);
    let d;
    try { d = JSON.parse(await r.text()); } catch (_) { throw new Error("Resposta inesperada. Confira a URL /exec e o acesso “Qualquer pessoa”."); }
    if (!d.ok) throw new Error(d.error);
    return d;
  }
  async function enviar(action, payload) {
    status("Salvando…");
    try { await api(action, payload); status("Sincronizado"); }
    catch (e) { status("Erro ao salvar: " + e.message); alert("Não salvou na planilha: " + e.message); }
  }
  async function carregar() {
    if (!U.url) { status("Planilha não conectada"); return; }
    status("Carregando…");
    try {
      const d = await api("ler");
      const okData = s => /^\d{4}-\d{2}-\d{2}$/.test(s);
      S.dias = d.dias.filter(x => okData(x.data));
      S.semanas = d.semanas.filter(w => okData(w.inicio) && /^\d{4}-\d{2}$/.test(w.mes));
      S.config = { ...S.config, ...d.config };
      cfgParaTela(); render(); status("Sincronizado");
    } catch (e) { status("Erro: " + e.message); }
  }

  /* ---------- cálculos ---------- */
  const dia = d => S.dias.find(x => x.data === d);
  const semDe = d => S.semanas.find(w => d >= w.inicio && d <= add(w.inicio, 6));
  const metaDia = () => S.config.metaSemanal > 0 ? S.config.metaSemanal / (S.config.diasTrab || 6) : 0;

  function semana(w) {
    let g = 0, c = 0, p = 0;
    const dd = Array.from({ length: 7 }, (_, i) => {
      const d = add(w.inicio, i), x = dia(d) || {};
      g += Number(x.ganho) || 0; c += Number(x.carro) || 0; p += Number(x.pessoal) || 0;
      return { d, x };
    });
    const diz = g * (S.config.dizimo || 0) / 100;
    return { dd, g, c, p, diz, liq: g - c - diz - p };
  }

  function cls(d, x) {
    const g = x && Number(x.ganho);
    if (g > 0) {
      const m = metaDia();
      if (!m) return "neutro";
      const r = g / m;
      return r >= FAIXA_MUITO ? "rgb" : r >= FAIXA_META ? "verde" : r >= FAIXA_PERTO ? "amarelo" : "vermelho";
    }
    return d < hoje() ? "folga" : "futuro";   // dia passado sem ganho vira folga sozinho
  }

  /* ---------- renderização ---------- */
  function cfgParaTela() {
    $("metaSemanal").value = S.config.metaSemanal || "";
    $("diasTrab").value = S.config.diasTrab || 6;
    $("dizimo").value = S.config.dizimo ?? 10;
  }

  function cardSemana(w, t) {
    const mx = Math.max(1, metaDia() * 1.5, ...t.dd.map(o => Number(o.x.ganho) || 0));
    const cols = t.dd.map(({ d, x }) => {
      const g = Number(x.ganho) || 0;
      return `<button type="button" class="col" data-dia="${d}"><span class="bw"><span class="bar ${cls(d, x)}" style="height:${g ? Math.max(5, g / mx * 100) : 4}%"></span></span><b>${Number(d.slice(8))}</b><small>${nomeDia(d)}</small><em>${g ? R(g) : ""}</em></button>`;
    }).join("");
    return `<article class="sem">
      <div class="head"><h3>${br(w.inicio)} a ${br(add(w.inicio, 6))}</h3><button type="button" class="del" data-sem="${w.inicio}">Excluir semana</button></div>
      <div class="strip">${cols}</div>
      <div class="resumo">
        <div>Ganho bruto<b>${R(t.g)}</b></div>
        <div>Separar para o carro<b>${R(t.c)}</b></div>
        <div>Separar para o dízimo<b>${R(t.diz)}</b></div>
        <div>Gasto pessoal<b>${R(t.p)}</b></div>
        <div class="liq">Líquido para mim<b>${R(t.liq)}</b></div>
      </div></article>`;
  }

  function chart(el, labels, series) {
    if (!labels.length) { $(el).innerHTML = '<p class="nota">Sem dados ainda.</p>'; return; }
    const mx = Math.max(1, ...series.flatMap(s => s.v));
    const W = Math.max(300, labels.length * 80), H = 190, gw = W / labels.length, bw = (gw - 16) / series.length;
    const barras = labels.map((l, i) =>
      series.map((s, j) => {
        const h = s.v[i] / mx * (H - 40);
        return `<rect x="${i * gw + 8 + j * bw}" y="${H - 24 - h}" width="${bw - 2}" height="${h}" rx="3" fill="${s.c}"><title>${s.n}: ${R(s.v[i])}</title></rect>`;
      }).join("") + `<text x="${i * gw + gw / 2}" y="${H - 8}" text-anchor="middle" font-size="11" fill="#68798a">${l}</text>`).join("");
    $(el).innerHTML = `<div class="leg">${series.map(s => `<span><i style="background:${s.c}"></i>${s.n}</span>`).join("")}</div><div class="chw"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Gráfico">${barras}</svg></div>`;
  }

  function calendario(m) {
    const [y, mo] = m.split("-").map(Number);
    const n = new Date(y, mo, 0).getDate();
    const off = (new Date(y, mo - 1, 1).getDay() + 6) % 7;
    let h = '<div class="calendar-day vazio"></div>'.repeat(off);
    for (let d = 1; d <= n; d++) {
      const s = `${m}-${pad(d)}`, x = dia(s), w = semDe(s);
      const txt = x && Number(x.ganho) ? R(x.ganho) : (w && s < hoje() ? "Folga" : "");
      h += `<div class="calendar-day ${w ? cls(s, x) : "fora"}"${w ? ` data-dia="${s}"` : ""}><span class="day-num">${d}</span><span class="day-status">${txt}</span></div>`;
    }
    $("cal").innerHTML = h;
  }

  function render() {
    const m = $("mes").value;
    const ws = S.semanas.filter(w => w.mes === m).sort((a, b) => a.inicio.localeCompare(b.inicio));
    const T = ws.map(semana);
    const soma = k => T.reduce((s, t) => s + t[k], 0);
    $("kpis").innerHTML = [["Ganho bruto", "g"], ["Gasto do carro", "c"], ["Dízimo", "diz"], ["Gasto pessoal", "p"], ["Líquido para mim", "liq"]]
      .map(([a, k]) => `<article class="panel kpi"><small>${a}</small><b>${R(soma(k))}</b></article>`).join("");
    $("metaDia").textContent = metaDia() ? `Meta por dia trabalhado: ${R(metaDia())}. Vermelho abaixo de ${FAIXA_PERTO * 100}%, amarelo perto, verde ao bater, RGB a partir de ${FAIXA_MUITO * 100}%.` : "Defina a meta semanal para colorir os dias.";
    $("semanas").innerHTML = ws.length ? ws.map((w, i) => cardSemana(w, T[i])).join("") : '<p class="nota">Nenhuma semana neste mês. Clique em “Nova semana”.</p>';

    chart("chSem", ws.map(w => br(w.inicio).slice(0, 5)), [
      { n: "Ganho bruto", c: "#167a76", v: T.map(t => t.g) },
      { n: "Gastos (carro + pessoal)", c: "#d99a25", v: T.map(t => t.c + t.p) }]);

    const meses = [...new Set(S.semanas.map(w => w.mes))].sort();
    const porMes = meses.map(mm => S.semanas.filter(w => w.mes === mm).map(semana));
    const tot = (arr, k) => arr.reduce((s, t) => s + t[k], 0);
    chart("chMes", meses.map(mm => `${mm.slice(5)}/${mm.slice(2, 4)}`), [
      { n: "Ganho bruto", c: "#167a76", v: porMes.map(a => tot(a, "g")) },
      { n: "Gastos (carro + pessoal)", c: "#d99a25", v: porMes.map(a => tot(a, "c") + tot(a, "p")) },
      { n: "Líquido para mim", c: "#2f9e6b", v: porMes.map(a => Math.max(0, tot(a, "liq"))) }]);

    calendario(m);
  }

  /* ---------- ações ---------- */
  function abrirDia(d) {
    const x = dia(d) || {};
    $("diaTitulo").textContent = `${nomeDia(d)}, ${br(d)}`;
    $("diaData").value = d;
    $("dG").value = x.ganho || ""; $("dC").value = x.carro || ""; $("dP").value = x.pessoal || ""; $("dN").value = x.nota || "";
    $("dDia").showModal();
  }

  $("fDia").addEventListener("submit", e => {
    e.preventDefault();
    const x = { data: $("diaData").value, ganho: +$("dG").value || 0, carro: +$("dC").value || 0, pessoal: +$("dP").value || 0, nota: $("dN").value.trim() };
    S.dias = S.dias.filter(o => o.data !== x.data).concat(x);
    $("dDia").close(); render();
    enviar("salvarDia", { dia: x });
  });

  $("dLimpar").addEventListener("click", () => {
    const d = $("diaData").value;
    S.dias = S.dias.filter(o => o.data !== d);
    $("dDia").close(); render();
    enviar("excluirDia", { data: d });
  });

  $("btnSemana").addEventListener("click", () => {
    const ult = S.semanas.map(w => w.inicio).sort().pop();
    $("sIni").value = ult ? add(ult, 7) : hoje();
    $("sMes").value = $("sIni").value.slice(0, 7);
    previaSemana();
    $("dSemana").showModal();
  });
  const previaSemana = () => {
    const v = $("sIni").value;
    if (!v) { $("sPrevia").textContent = ""; return; }
    const seg = segunda(v);
    $("sPrevia").textContent = `A semana vai de segunda ${br(seg)} a domingo ${br(add(seg, 6))}.` + (seg !== v ? " Os dias antes da data escolhida entram na conta, mesmo que sejam do mês anterior." : "");
  };
  $("sIni").addEventListener("change", () => { if ($("sIni").value) $("sMes").value = $("sIni").value.slice(0, 7); previaSemana(); });

  $("fSemana").addEventListener("submit", e => {
    e.preventDefault();
    const inicio = segunda($("sIni").value), fim = add(inicio, 6);
    if (S.semanas.some(w => !(fim < w.inicio || inicio > add(w.inicio, 6)))) { alert("Essa semana se sobrepõe a outra já criada."); return; }
    const w = { inicio, mes: $("sMes").value };
    S.semanas.push(w);
    $("mes").value = w.mes;
    $("dSemana").close(); render();
    enviar("salvarSemana", { semana: w });
  });

  document.addEventListener("click", e => {
    const f = e.target.closest("[data-fechar]");
    if (f) { $(f.dataset.fechar).close(); return; }
    const d = e.target.closest("[data-dia]");
    if (d) { abrirDia(d.dataset.dia); return; }
    const s = e.target.closest("[data-sem]");
    if (s && confirm("Excluir esta semana e todos os dias lançados nela?")) {
      const inicio = s.dataset.sem, fim = add(inicio, 6);
      S.semanas = S.semanas.filter(w => w.inicio !== inicio);
      S.dias = S.dias.filter(o => o.data < inicio || o.data > fim);
      render();
      enviar("excluirSemana", { inicio, fim });
    }
  });

  ["metaSemanal", "diasTrab", "dizimo"].forEach(id => $(id).addEventListener("change", () => {
    S.config = { metaSemanal: +$("metaSemanal").value || 0, diasTrab: Math.min(7, Math.max(1, +$("diasTrab").value || 6)), dizimo: +$("dizimo").value || 0 };
    render();
    enviar("salvarConfig", { config: S.config });
  }));
  $("mes").addEventListener("change", render);

  $("btnConectar").addEventListener("click", () => {
    const url = prompt("URL do app da web (termina em /exec):", U.url || "");
    if (!url) return;
    const token = prompt("Senha definida no codigo.gs:", U.token || "");
    if (token === null) return;
    U = { url: url.trim(), token };
    try { localStorage.setItem("uber-semanal-conexao", JSON.stringify(U)); } catch (_) { /* segue sem salvar */ }
    carregar();
  });

  /* ---------- início ---------- */
  $("mes").value = hoje().slice(0, 7);
  cfgParaTela();
  render();
  carregar();
})();
