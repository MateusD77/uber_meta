(() => {
  "use strict";

  /* =========================================================
     1. Constantes, estado e utilitários
     ========================================================= */
  const KEY = "controle-corridas-diarias-v2";
  const OLD_KEY = "controle-corridas-diarias-v1";
  const CONN_KEY = "controle-corridas-conexao-v1";
  const defaults = { dailyGoal: "", dailyBasis: "gross", monthlyGrossGoal: "", monthlyPersonalGoal: "", maintenancePct: 10, fuelPrice: "", kmPerLiter: "" };
  const settingsFields = ["dailyGoal", "dailyBasis", "monthlyGrossGoal", "monthlyPersonalGoal", "maintenancePct", "fuelPrice", "kmPerLiter"];

  const byId = id => document.getElementById(id);
  const money = value => new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number.isFinite(value) ? value : 0);
  const pctText = value => `${(value * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%`;
  const localMonth = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
  const localDate = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const numberOrNull = value => value === "" || value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
  const formatPercent = value => Number.isFinite(value) ? `${(value * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 })}%` : "n.a.";
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const newId = () => globalThis.crypto?.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
  const byDateAsc = (a, b) => a.date.localeCompare(b.date);

  let state = { settings: { ...defaults }, records: [], dirty: false };
  let conn = { url: "", token: "" };

  /* =========================================================
     2. Armazenamento local (cópia do navegador)
     ========================================================= */
  const loadLocal = () => {
    try {
      const saved = JSON.parse(localStorage.getItem(KEY) || localStorage.getItem(OLD_KEY) || "null");
      if (saved && typeof saved === "object") {
        state.settings = { ...defaults, ...(saved.settings || {}) };
        state.records = Array.isArray(saved.records) ? saved.records : [];
        state.dirty = Boolean(saved.dirty);
      }
    } catch (_) { /* usa a base vazia se o navegador não permitir ler */ }
    try {
      const savedConn = JSON.parse(localStorage.getItem(CONN_KEY) || "null");
      if (savedConn && savedConn.url) conn = { url: savedConn.url, token: savedConn.token || "" };
    } catch (_) { /* sem conexão salva */ }
  };

  const persist = () => {
    try { localStorage.setItem(KEY, JSON.stringify(state)); return true; }
    catch (_) { return false; }
  };

  /* =========================================================
     3. Comunicação com o Apps Script
     ========================================================= */
  const parseResponse = async response => {
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); }
    catch (_) { throw new Error("Resposta inesperada. Confira se a implantação está como “Qualquer pessoa” e se a URL termina em /exec."); }
    if (!data.ok) throw new Error(data.error || "Erro desconhecido na planilha.");
    return data;
  };

  const api = {
    async get(action = "ler") {
      const url = new URL(conn.url);
      url.searchParams.set("action", action);
      url.searchParams.set("token", conn.token);
      return parseResponse(await fetch(url.toString()));
    },
    async post(payload) {
      const response = await fetch(conn.url, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify({ token: conn.token, ...payload })
      });
      return parseResponse(response);
    }
  };

  const toRemoteRecord = record => ({
    date: record.date, gross: record.gross, km: record.km, fuelActual: record.fuelActual,
    maintenancePaid: record.maintenancePaid ?? 0, notes: record.notes || ""
  });
  const toRemoteSettings = () => ({ ...state.settings });

  /* ---- fila de envio: uma operação por vez, na ordem ---- */
  let chain = Promise.resolve();
  let pending = 0;
  let failed = false;
  let lastError = "";

  const setSync = (mode, detail = "") => {
    const status = byId("saveStatus");
    const button = byId("syncButton");
    const texts = {
      local: "Salvo neste navegador (planilha não conectada)",
      syncing: "Sincronizando com a planilha…",
      ok: "Sincronizado com a planilha",
      error: `Não sincronizou${detail ? `: ${detail}` : ""}`,
      storage: "Armazenamento local indisponível. Exporte o CSV."
    };
    status.dataset.state = mode === "local" || mode === "storage" ? "local" : mode;
    status.textContent = texts[mode] || "";
    button.hidden = !(conn.url && (mode === "error" || state.dirty) && mode !== "syncing");
  };

  const writeState = () => {
    if (!persist()) setSync("storage");
  };

  const remote = job => {
    if (!conn.url) { writeState(); setSync("local"); return; }
    state.dirty = true;
    writeState();
    pending++;
    setSync("syncing");
    chain = chain.then(async () => {
      if (failed) return;
      try { await job(); }
      catch (error) { failed = true; lastError = error.message || String(error); }
    }).finally(() => {
      pending--;
      if (pending > 0 || settingsTimer) return;
      if (failed) { failed = false; setSync("error", lastError); return; }
      lastError = "";
      state.dirty = false;
      persist();
      setSync("ok");
    });
  };

  const pushAll = () => remote(() => api.post({ action: "sincronizar", settings: toRemoteSettings(), records: state.records.map(toRemoteRecord) }));

  const applyRemote = data => {
    const previousByDate = new Map(state.records.map(record => [record.date, record]));
    const incoming = data.settings || {};
    state.settings = {
      ...defaults, ...incoming,
      maintenancePct: incoming.maintenancePct === "" || incoming.maintenancePct == null ? defaults.maintenancePct : incoming.maintenancePct
    };
    state.records = (data.records || []).map(record => ({
      id: previousByDate.get(record.date)?.id || newId(),
      date: record.date, gross: numberOrNull(record.gross), km: numberOrNull(record.km),
      fuelActual: numberOrNull(record.fuelActual), maintenancePaid: numberOrNull(record.maintenancePaid) ?? 0,
      notes: String(record.notes || "")
    })).sort(byDateAsc);
    state.dirty = false;
    persist();
    loadSettings();
    if (state.records.length && !state.records.some(record => record.date.startsWith(byId("monthPicker").value))) {
      byId("monthPicker").value = state.records.at(-1).date.slice(0, 7);
    }
    render();
  };

  const pull = async () => {
    if (!conn.url) return;
    setSync("syncing");
    try {
      await chain;
      applyRemote(await api.get("ler"));
      setSync("ok");
    } catch (error) {
      setSync("error", error.message);
    }
  };

  /* =========================================================
     4. Configurações (metas e parâmetros)
     ========================================================= */
  const loadSettings = () => settingsFields.forEach(id => { byId(id).value = state.settings[id] ?? ""; });

  let settingsTimer = null;
  const updateSettings = () => {
    settingsFields.forEach(id => { state.settings[id] = byId(id).value; });
    state.dirty = Boolean(conn.url);
    writeState();
    render();
    if (!conn.url) return;
    setSync("syncing");
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
      settingsTimer = null;
      remote(() => api.post({ action: "salvarConfig", settings: toRemoteSettings() }));
    }, 700);
  };
  settingsFields.forEach(id => byId(id).addEventListener("change", updateSettings));
  ["dailyGoal", "monthlyGrossGoal", "monthlyPersonalGoal", "maintenancePct", "fuelPrice", "kmPerLiter"].forEach(id => byId(id).addEventListener("input", updateSettings));

  /* =========================================================
     5. Cálculos
     ========================================================= */
  const getCalculations = record => {
    const gross = numberOrNull(record.gross);
    const km = numberOrNull(record.km);
    const actualFuel = numberOrNull(record.fuelActual);
    const fuelPrice = numberOrNull(state.settings.fuelPrice);
    const kmPerLiter = numberOrNull(state.settings.kmPerLiter);
    let fuel = actualFuel;
    let fuelSource = "real";
    if (fuel === null) {
      fuelSource = "estimada";
      fuel = km !== null && km > 0 && fuelPrice !== null && fuelPrice > 0 && kmPerLiter !== null && kmPerLiter > 0
        ? km * fuelPrice / kmPerLiter : null;
    }
    const maintenanceRate = (numberOrNull(state.settings.maintenancePct) ?? 0) / 100;
    const reserve = gross === null ? null : gross * maintenanceRate;
    const personal = gross !== null && fuel !== null && reserve !== null ? gross - fuel - reserve : null;
    return { gross, km, fuel, fuelSource, reserve, personal };
  };

  /* =========================================================
     6. Mês, formulário e mensagens
     ========================================================= */
  const currentMonth = () => byId("monthPicker").value || localMonth();
  byId("monthPicker").value = localMonth();
  byId("monthPicker").addEventListener("change", () => render());
  byId("entryDate").value = localDate();

  const showMessage = (elementId, message, type, timeout = 3500) => {
    const el = byId(elementId);
    el.textContent = message;
    el.className = `message show ${type}`;
    if (timeout) window.setTimeout(() => { el.className = "message"; }, timeout);
  };
  const showFormMessage = (message, type) => showMessage("formMessage", message, type);

  byId("entryForm").addEventListener("submit", event => {
    event.preventDefault();
    const date = byId("entryDate").value;
    const gross = numberOrNull(byId("entryGross").value);
    if (!date || gross === null || gross < 0) {
      showFormMessage("Preencha a data e os ganhos brutos com um valor igual ou maior que zero.", "error");
      return;
    }
    const existing = state.records.find(record => record.date === date);
    const record = {
      id: existing?.id || newId(),
      date,
      gross,
      km: numberOrNull(byId("entryKm").value),
      fuelActual: numberOrNull(byId("entryFuel").value),
      maintenancePaid: numberOrNull(byId("entryMaintenance").value) ?? 0,
      notes: byId("entryNotes").value.trim()
    };
    state.records = existing ? state.records.map(item => item.id === existing.id ? record : item) : [...state.records, record];
    state.records.sort(byDateAsc);
    byId("monthPicker").value = date.slice(0, 7);
    byId("entryForm").reset();
    byId("entryDate").value = date;
    render();
    remote(() => api.post({ action: "salvarDia", registro: toRemoteRecord(record), dataOriginal: date }));
    showFormMessage(existing ? "Registro do dia atualizado." : "Dia registrado.", "success");
  });

  /* =========================================================
     7. Renderização
     ========================================================= */
  const monthRows = () => state.records.filter(record => (record.date || "").startsWith(currentMonth())).sort(byDateAsc);

  const progress = (actual, goal, fillId, valuesId, leftId, pctId, isPartial = false) => {
    const fill = byId(fillId);
    const values = byId(valuesId);
    const left = byId(leftId);
    const pct = byId(pctId);
    if (!(goal > 0)) {
      fill.style.width = "0%";
      values.textContent = `Meta: ${money(0)}`;
      left.textContent = "Defina uma meta nas configurações";
      pct.textContent = "";
      return;
    }
    if (isPartial || !Number.isFinite(actual)) {
      fill.style.width = "0%";
      values.textContent = `Meta: ${money(goal)}`;
      left.textContent = "Complete os dados de combustível";
      pct.textContent = "Parcial";
      return;
    }
    const ratio = actual / goal;
    fill.style.width = `${Math.max(0, Math.min(100, ratio * 100))}%`;
    values.textContent = `${money(actual)} de ${money(goal)}`;
    left.textContent = actual >= goal ? `Meta atingida. ${money(actual - goal)} acima.` : `Faltam ${money(goal - actual)}`;
    pct.textContent = pctText(ratio);
  };

  const renderTable = rows => {
    byId("recordCount").textContent = `${rows.length} ${rows.length === 1 ? "dia" : "dias"}`;
    if (!rows.length) {
      byId("tableWrap").innerHTML = '<div class="empty"><strong>Nenhum dia registrado neste mês.</strong>Use o formulário acima para começar.</div>';
      return;
    }
    const ordered = [...rows].reverse();
    const htmlRows = ordered.map(record => {
      const calc = getCalculations(record);
      const dailyGoal = numberOrNull(state.settings.dailyGoal);
      const goalValue = state.settings.dailyBasis === "personal" ? calc.personal : calc.gross;
      let goalLabel = "Defina meta";
      let goalClass = "pending";
      if (dailyGoal !== null && dailyGoal > 0) {
        if (goalValue === null) goalLabel = "Pendente gasolina";
        else if (goalValue >= dailyGoal) { goalLabel = "Meta batida"; goalClass = "good"; }
        else { goalLabel = "Não bateu"; goalClass = "bad"; }
      }
      const gasText = calc.fuel === null ? "Pendente" : `${money(calc.fuel)}${calc.fuelSource === "estimada" ? " est." : ""}`;
      const id = escapeHtml(record.id);
      return `<tr data-row="${id}">
        <td class="date-cell"><input type="date" value="${escapeHtml(record.date)}" data-id="${id}" data-field="date" aria-label="Data"></td>
        <td><input class="narrow" type="number" min="0" step="0.01" value="${record.gross ?? ""}" data-id="${id}" data-field="gross" aria-label="Ganhos brutos"></td>
        <td><input class="narrow" type="number" min="0" step="0.1" value="${record.km ?? ""}" data-id="${id}" data-field="km" aria-label="Quilômetros rodados"></td>
        <td><input class="narrow" type="number" min="0" step="0.01" value="${record.fuelActual ?? ""}" data-id="${id}" data-field="fuelActual" aria-label="Gasolina paga"></td>
        <td class="calc">${gasText}</td>
        <td class="calc">${calc.reserve === null ? "—" : money(calc.reserve)}</td>
        <td><input class="narrow" type="number" min="0" step="0.01" value="${record.maintenancePaid ?? 0}" data-id="${id}" data-field="maintenancePaid" aria-label="Manutenção paga"></td>
        <td class="calc">${calc.personal === null ? "—" : money(calc.personal)}</td>
        <td><span class="badge ${goalClass}">${goalLabel}</span></td>
        <td class="note-cell"><input type="text" maxlength="120" value="${escapeHtml(record.notes || "")}" data-id="${id}" data-field="notes" aria-label="Anotação"></td>
        <td><button class="delete" type="button" data-delete="${id}" aria-label="Excluir dia">Excluir</button></td>
      </tr>`;
    }).join("");
    byId("tableWrap").innerHTML = `<table><thead><tr><th>Data</th><th>Bruto</th><th>Km</th><th>Gasolina real</th><th>Gasolina usada</th><th>Reserva carro</th><th>Manutenção paga</th><th>Para você</th><th>Meta do dia</th><th>Anotação</th><th></th></tr></thead><tbody>${htmlRows}</tbody></table>`;

    byId("tableWrap").querySelectorAll("input[data-field]").forEach(input => input.addEventListener("change", () => {
      const item = state.records.find(record => record.id === input.dataset.id);
      if (!item) return;
      const field = input.dataset.field;
      const originalDate = item.date;
      if (field === "date") {
        if (!input.value) { render(); return; }
        if (state.records.some(record => record.id !== item.id && record.date === input.value)) {
          showFormMessage("Já existe um registro nessa data. Edite aquele dia ou escolha outra data.", "error");
          render();
          return;
        }
      }
      if (field === "gross" && numberOrNull(input.value) === null) {
        showFormMessage("Os ganhos brutos não podem ficar em branco.", "error");
        render();
        return;
      }
      item[field] = field === "notes" || field === "date" ? input.value : numberOrNull(input.value);
      if (field === "maintenancePaid" && item.maintenancePaid === null) item.maintenancePaid = 0;
      state.records.sort(byDateAsc);
      render();
      remote(() => api.post({ action: "salvarDia", registro: toRemoteRecord(item), dataOriginal: originalDate }));
    }));

    byId("tableWrap").querySelectorAll("button[data-delete]").forEach(button => button.addEventListener("click", () => {
      const item = state.records.find(record => record.id === button.dataset.delete);
      if (!item) return;
      state.records = state.records.filter(record => record.id !== item.id);
      render();
      remote(() => api.post({ action: "excluirDia", data: item.date }));
    }));
  };

  const render = () => {
    const month = currentMonth();
    const rows = monthRows();
    const calculations = rows.map(record => ({ record, ...getCalculations(record) }));
    const gross = calculations.reduce((sum, item) => sum + (item.gross ?? 0), 0);
    const fuel = calculations.reduce((sum, item) => sum + (item.fuel ?? 0), 0);
    const reserve = calculations.reduce((sum, item) => sum + (item.reserve ?? 0), 0);
    const missingFuel = calculations.filter(item => (item.gross ?? 0) > 0 && item.fuel === null).length;
    const personalPartial = missingFuel > 0;
    const personal = personalPartial ? NaN : calculations.reduce((sum, item) => sum + (item.personal ?? 0), 0);
    const goal = numberOrNull(state.settings.dailyGoal);
    const dailyMet = calculations.filter(item => {
      const value = state.settings.dailyBasis === "personal" ? item.personal : item.gross;
      return goal !== null && goal > 0 && value !== null && value >= goal;
    }).length;
    byId("monthCaption").textContent = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric" }).format(new Date(`${month}-01T12:00:00`));
    byId("kpiGross").textContent = money(gross);
    byId("kpiDays").textContent = `${rows.length} ${rows.length === 1 ? "dia" : "dias"} registrado${rows.length === 1 ? "" : "s"}`;
    byId("kpiFuel").textContent = money(fuel);
    byId("kpiFuelSub").textContent = missingFuel ? `${missingFuel} dia(s) sem gasolina informada ou estimada` : "Gasto real ou estimado";
    byId("kpiReserve").textContent = money(reserve);
    byId("kpiPersonal").textContent = personalPartial ? "Pendente" : money(personal);
    byId("kpiPersonalSub").textContent = personalPartial ? "Complete combustível em todos os dias com ganhos" : "Após gasolina e reserva";
    const grossGoal = numberOrNull(state.settings.monthlyGrossGoal) ?? 0;
    const personalGoal = numberOrNull(state.settings.monthlyPersonalGoal) ?? 0;
    progress(gross, grossGoal, "grossProgress", "grossGoalValues", "grossGoalLeft", "grossGoalPct");
    progress(personal, personalGoal, "personalProgress", "personalGoalValues", "personalGoalLeft", "personalGoalPct", personalPartial);
    byId("goalMessage").textContent = rows.length
      ? `Meta diária: ${dailyMet} de ${rows.length} dia(s) registrado(s) atingiram ${state.settings.dailyBasis === "personal" ? "o valor para você" : "o faturamento bruto"}${goal && goal > 0 ? ` de ${money(goal)}` : ""}.` + (missingFuel ? ` Há ${missingFuel} dia(s) com ganhos sem combustível calculado; o total para você está pendente.` : "")
      : "Registre seus dias para acompanhar as metas.";

    const end = new Date(`${month}-01T12:00:00`);
    end.setMonth(end.getMonth() + 1);
    const endKey = `${end.getFullYear()}-${String(end.getMonth() + 1).padStart(2, "0")}-01`;
    const throughMonth = state.records.filter(record => record.date && record.date < endKey);
    const throughCalculations = throughMonth.map(record => ({ record, ...getCalculations(record) }));
    const totalReserve = throughCalculations.reduce((sum, item) => sum + (item.reserve ?? 0), 0);
    const totalMaintenancePaid = throughMonth.reduce((sum, record) => sum + (numberOrNull(record.maintenancePaid) ?? 0), 0);
    const totalGross = throughCalculations.reduce((sum, item) => sum + (item.gross ?? 0), 0);
    byId("fundReserve").textContent = money(totalReserve);
    byId("fundSpent").textContent = money(totalMaintenancePaid);
    byId("fundBalance").textContent = money(totalReserve - totalMaintenancePaid);
    byId("observedRate").textContent = totalGross > 0 ? formatPercent(totalMaintenancePaid / totalGross) : "n.a.";
    renderTable(rows);
  };

  /* =========================================================
     8. Exportar e importar CSV
     ========================================================= */
  const escapeCSV = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
  const formatCSVNumber = value => value === null || value === undefined || value === "" ? "" : String(value).replace(".", ",");
  const dateBR = iso => {
    const [year, month, day] = String(iso || "").split("-");
    return year && month && day ? `${day}/${month}/${year}` : iso;
  };

  byId("exportButton").addEventListener("click", () => {
    const header = ["Data", "Ganhos brutos (R$)", "Km rodados", "Combustível pago real (R$)", "Manutenção paga (R$)", "Anotações"];
    const lines = [header, ...[...state.records].sort(byDateAsc).map(record => [
      dateBR(record.date), formatCSVNumber(record.gross), formatCSVNumber(record.km), formatCSVNumber(record.fuelActual), formatCSVNumber(record.maintenancePaid), record.notes
    ])].map(row => row.map(escapeCSV).join(";"));
    const blob = new Blob(["\uFEFF", lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "controle_corridas_lancamentos.csv";
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  });

  const parseCSV = text => {
    const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/).find(line => line.trim()) || "";
    const delimiter = (firstLine.match(/;/g) || []).length >= (firstLine.match(/,/g) || []).length ? ";" : ",";
    const rows = [];
    let row = [], field = "", quoted = false;
    const source = text.replace(/^\uFEFF/, "");
    for (let i = 0; i < source.length; i++) {
      const char = source[i];
      if (char === '"' && quoted && source[i + 1] === '"') { field += '"'; i++; }
      else if (char === '"') quoted = !quoted;
      else if (char === delimiter && !quoted) { row.push(field); field = ""; }
      else if ((char === "\n" || char === "\r") && !quoted) {
        if (char === "\r" && source[i + 1] === "\n") i++;
        row.push(field); rows.push(row); row = []; field = "";
      } else field += char;
    }
    if (field.length || row.length) { row.push(field); rows.push(row); }
    return rows.filter(item => item.some(cell => String(cell).trim() !== ""));
  };
  const norm = text => String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
  const parseCSVNumber = value => {
    if (value === null || value === undefined || String(value).trim() === "") return null;
    let cleaned = String(value).replace(/R\$/gi, "").replace(/\s/g, "");
    if (cleaned.includes(",")) cleaned = cleaned.replace(/\./g, "").replace(",", ".");
    const parsed = Number(cleaned);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const parseDate = value => {
    const text = String(value || "").trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
    const br = text.match(/^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/);
    return br ? `${br[3]}-${String(br[2]).padStart(2, "0")}-${String(br[1]).padStart(2, "0")}` : "";
  };

  byId("importButton").addEventListener("click", () => byId("csvFile").click());
  byId("csvFile").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    const parsed = parseCSV(await file.text());
    if (parsed.length < 2) { showFormMessage("O CSV está vazio ou não tem linhas de lançamento.", "error"); event.target.value = ""; return; }
    const headerRowIndex = parsed.findIndex(row => {
      const candidate = row.map(norm);
      const hasDate = candidate.some(header => header === "data");
      const hasGross = candidate.some(header => ["ganhos brutos", "faturamento bruto", "ganhos do app"].some(pattern => header.includes(pattern)));
      return hasDate && hasGross;
    });
    if (headerRowIndex < 0) { showFormMessage("Não encontrei uma linha de cabeçalho com Data e Ganhos brutos no CSV.", "error"); event.target.value = ""; return; }
    const headers = parsed[headerRowIndex].map(norm);
    const findColumn = patterns => headers.findIndex(header => patterns.some(pattern => header.includes(pattern)));
    const columns = {
      date: findColumn(["data"]), gross: findColumn(["ganhos brutos", "faturamento bruto", "ganhos do app"]), km: findColumn(["km rodados", "quilometros"]),
      fuel: findColumn(["combustivel pago real", "combustivel pago", "gasolina paga", "combustivel real"]), maintenance: findColumn(["manutencao paga"]), notes: findColumn(["anotacoes", "observacoes"])
    };
    const imported = parsed.slice(headerRowIndex + 1).map(cells => ({
      id: newId(),
      date: parseDate(cells[columns.date]), gross: parseCSVNumber(cells[columns.gross]),
      km: columns.km < 0 ? null : parseCSVNumber(cells[columns.km]),
      fuelActual: columns.fuel < 0 ? null : parseCSVNumber(cells[columns.fuel]),
      maintenancePaid: columns.maintenance < 0 ? 0 : (parseCSVNumber(cells[columns.maintenance]) ?? 0),
      notes: columns.notes < 0 ? "" : (cells[columns.notes] || "")
    })).filter(record => record.date && record.gross !== null);
    if (!imported.length) { showFormMessage("Não encontrei registros com data e ganhos válidos.", "error"); event.target.value = ""; return; }
    if (!window.confirm(`Importar ${imported.length} dia(s) e substituir os registros atuais${conn.url ? " (inclusive na planilha online)" : ""}? Exporte um CSV antes se quiser guardar a base atual.`)) { event.target.value = ""; return; }
    const unique = new Map(imported.map(record => [record.date, record]));
    state.records = [...unique.values()].sort(byDateAsc);
    byId("monthPicker").value = state.records.at(-1).date.slice(0, 7);
    render();
    pushAll();
    if (!conn.url) writeState();
    showFormMessage(`${unique.size} dia(s) importado(s).`, "success");
    event.target.value = "";
  });

  /* =========================================================
     9. Carregar arquivo Excel (.xlsx)
     ========================================================= */
  const xlsxMainNs = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const xlsxRelNs = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const packageRelNs = "http://schemas.openxmlformats.org/package/2006/relationships";

  const readZipFiles = async file => {
    const buffer = await file.arrayBuffer();
    const view = new DataView(buffer);
    let endRecord = -1;
    const minOffset = Math.max(0, view.byteLength - 22 - 65535);
    for (let offset = view.byteLength - 22; offset >= minOffset; offset--) {
      if (view.getUint32(offset, true) === 0x06054b50) { endRecord = offset; break; }
    }
    if (endRecord < 0) throw new Error("Não localizei a estrutura ZIP do arquivo.");
    const entryCount = view.getUint16(endRecord + 10, true);
    let cursor = view.getUint32(endRecord + 16, true);
    const decoder = new TextDecoder("utf-8");
    const files = new Map();
    for (let index = 0; index < entryCount; index++) {
      if (view.getUint32(cursor, true) !== 0x02014b50) throw new Error("A estrutura ZIP da planilha está inválida.");
      const method = view.getUint16(cursor + 10, true);
      const compressedSize = view.getUint32(cursor + 20, true);
      const nameLength = view.getUint16(cursor + 28, true);
      const extraLength = view.getUint16(cursor + 30, true);
      const commentLength = view.getUint16(cursor + 32, true);
      const localOffset = view.getUint32(cursor + 42, true);
      const name = decoder.decode(new Uint8Array(buffer, cursor + 46, nameLength));
      const localNameLength = view.getUint16(localOffset + 26, true);
      const localExtraLength = view.getUint16(localOffset + 28, true);
      const dataOffset = localOffset + 30 + localNameLength + localExtraLength;
      files.set(name, { method, bytes: new Uint8Array(buffer, dataOffset, compressedSize) });
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    return {
      async text(path) {
        const entry = files.get(path);
        if (!entry) return null;
        let bytes = entry.bytes;
        if (entry.method === 8) {
          if (typeof DecompressionStream === "undefined") throw new Error("Seu navegador precisa oferecer suporte a deflate-raw para ler arquivos Excel.");
          const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
          bytes = new Uint8Array(await new Response(stream).arrayBuffer());
        } else if (entry.method !== 0) {
          throw new Error("A planilha usa um formato de compactação não compatível.");
        }
        return decoder.decode(bytes);
      }
    };
  };

  const parseXlsxXml = (text, label) => {
    if (!text) throw new Error(`Não encontrei ${label} dentro da planilha.`);
    const document = new DOMParser().parseFromString(text, "application/xml");
    if (document.getElementsByTagName("parsererror").length) throw new Error(`Não consegui ler ${label} dentro da planilha.`);
    return document;
  };

  const resolveWorkbookPart = target => {
    const source = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const segments = [];
    for (const part of source.split("/")) {
      if (!part || part === ".") continue;
      if (part === "..") segments.pop();
      else segments.push(part);
    }
    return segments.join("/");
  };

  const readWorksheetCells = (document, sharedStrings) => {
    const values = new Map();
    for (const cell of document.getElementsByTagNameNS(xlsxMainNs, "c")) {
      const address = cell.getAttribute("r");
      const type = cell.getAttribute("t");
      let value;
      if (type === "inlineStr") {
        value = Array.from(cell.getElementsByTagNameNS(xlsxMainNs, "t")).map(node => node.textContent).join("");
      } else {
        const valueNode = cell.getElementsByTagNameNS(xlsxMainNs, "v")[0];
        const raw = valueNode?.textContent ?? "";
        if (raw === "") value = null;
        else if (type === "s") value = sharedStrings[Number(raw)] ?? "";
        else if (type === "b") value = raw === "1";
        else if (type === "str" || type === "e") value = raw;
        else value = Number.isFinite(Number(raw)) ? Number(raw) : raw;
      }
      values.set(address, value);
    }
    return values;
  };

  const readWorkbookData = async file => {
    const zip = await readZipFiles(file);
    const workbookDocument = parseXlsxXml(await zip.text("xl/workbook.xml"), "a lista de abas");
    const relationshipsDocument = parseXlsxXml(await zip.text("xl/_rels/workbook.xml.rels"), "as referências das abas");
    const relationships = new Map(Array.from(relationshipsDocument.getElementsByTagNameNS(packageRelNs, "Relationship"))
      .map(item => [item.getAttribute("Id"), item.getAttribute("Target")]));
    const sheetPath = name => {
      const sheet = Array.from(workbookDocument.getElementsByTagNameNS(xlsxMainNs, "sheet"))
        .find(item => item.getAttribute("name") === name);
      const target = sheet && relationships.get(sheet.getAttributeNS(xlsxRelNs, "id"));
      if (!target) throw new Error(`Não encontrei a aba “${name}”.`);
      return resolveWorkbookPart(target);
    };
    const sharedXml = await zip.text("xl/sharedStrings.xml");
    const sharedStrings = sharedXml
      ? Array.from(parseXlsxXml(sharedXml, "os textos da planilha").getElementsByTagNameNS(xlsxMainNs, "si"))
        .map(item => Array.from(item.getElementsByTagNameNS(xlsxMainNs, "t")).map(node => node.textContent).join(""))
      : [];
    const configCells = readWorksheetCells(parseXlsxXml(await zip.text(sheetPath("Config")), "a aba Config"), sharedStrings);
    const logCells = readWorksheetCells(parseXlsxXml(await zip.text(sheetPath("Lançamentos")), "a aba Lançamentos"), sharedStrings);
    const configNumber = address => {
      const value = configCells.get(address);
      return value === null || value === undefined || value === "" ? "" : Number(value);
    };
    const basis = norm(configCells.get("C6")) === "valor para mim" ? "personal" : "gross";
    const maintenanceFraction = configNumber("C9");
    const settings = {
      dailyGoal: configNumber("C5"), dailyBasis: basis,
      monthlyGrossGoal: configNumber("C7"), monthlyPersonalGoal: configNumber("C8"),
      maintenancePct: maintenanceFraction === "" ? defaults.maintenancePct : Math.round(maintenanceFraction * 100 * 10000) / 10000,
      fuelPrice: configNumber("C10"), kmPerLiter: configNumber("C11")
    };
    const workbookProperties = workbookDocument.getElementsByTagNameNS(xlsxMainNs, "workbookPr")[0];
    const epoch = workbookProperties?.getAttribute("date1904") === "1" ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const toIsoDate = value => {
      const serial = Number(value);
      if (value === null || value === undefined || value === "" || !Number.isFinite(serial)) return "";
      return new Date(epoch + Math.floor(serial) * 86400000).toISOString().slice(0, 10);
    };
    const logRows = new Set(Array.from(logCells.keys()).map(address => {
      const match = address.match(/^B(\d+)$/);
      return match ? Number(match[1]) : null;
    }).filter(row => row !== null && row >= 6));
    const records = [];
    for (const row of [...logRows].sort((a, b) => a - b)) {
      const date = toIsoDate(logCells.get(`B${row}`));
      const gross = numberOrNull(logCells.get(`C${row}`));
      if (!date || gross === null) continue;
      records.push({
        id: newId(),
        date, gross, km: numberOrNull(logCells.get(`D${row}`)),
        fuelActual: numberOrNull(logCells.get(`E${row}`)),
        maintenancePaid: numberOrNull(logCells.get(`H${row}`)) ?? 0,
        notes: String(logCells.get(`M${row}`) ?? "")
      });
    }
    return { settings, records };
  };

  byId("workbookButton").addEventListener("click", () => byId("xlsxFile").click());
  byId("xlsxFile").addEventListener("change", async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const imported = await readWorkbookData(file);
      if (!window.confirm(`Carregar as metas do arquivo e ${imported.records.length} lançamento(s)? Nos dias que existirem nos dois lugares, os dados do Excel prevalecem; dias só daqui serão mantidos.${conn.url ? " O resultado será enviado para a planilha online." : ""}`)) {
        event.target.value = "";
        return;
      }
      const byDate = new Map(state.records.map(record => [record.date, record]));
      for (const record of imported.records) {
        const existing = byDate.get(record.date);
        byDate.set(record.date, { ...record, id: existing?.id || record.id });
      }
      state.records = [...byDate.values()].sort(byDateAsc);
      state.settings = { ...state.settings, ...imported.settings };
      loadSettings();
      if (imported.records.length) byId("monthPicker").value = imported.records.at(-1).date.slice(0, 7);
      render();
      pushAll();
      if (!conn.url) writeState();
      showFormMessage(`Metas carregadas e ${imported.records.length} lançamento(s) lido(s) do arquivo.`, "success");
    } catch (error) {
      showFormMessage(`Não consegui carregar o arquivo: ${error.message}`, "error");
    } finally {
      event.target.value = "";
    }
  });

  /* =========================================================
     10. Janela “Planilha” (conectar, testar, desconectar)
     ========================================================= */
  const dialog = byId("connDialog");
  const saveConn = () => {
    try { localStorage.setItem(CONN_KEY, JSON.stringify(conn)); } catch (_) { /* segue sem salvar */ }
  };

  byId("connectButton").addEventListener("click", () => {
    byId("connUrl").value = conn.url;
    byId("connToken").value = conn.token;
    byId("connMessage").className = "message";
    if (typeof dialog.showModal === "function") dialog.showModal(); else dialog.setAttribute("open", "");
  });
  byId("closeConn").addEventListener("click", () => dialog.close());

  byId("connForm").addEventListener("submit", async event => {
    event.preventDefault();
    const url = byId("connUrl").value.trim();
    const token = byId("connToken").value;
    if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(url)) {
      showMessage("connMessage", "A URL precisa ser a do app da web do Apps Script (começa com https://script.google.com e termina em /exec).", "error", 0);
      return;
    }
    if (!token) { showMessage("connMessage", "Informe a senha definida no codigo.gs.", "error", 0); return; }
    const previous = conn;
    conn = { url, token };
    byId("saveConn").disabled = true;
    showMessage("connMessage", "Testando conexão…", "success", 0);
    try {
      const data = await api.get("ler");
      saveConn();
      const remoteEmpty = !(data.records || []).length;
      if (remoteEmpty && state.records.length &&
        window.confirm(`A planilha está vazia e este navegador tem ${state.records.length} dia(s). Enviar os dados daqui para a planilha? (Cancelar apaga a cópia local e usa a planilha vazia.)`)) {
        pushAll();
      } else {
        applyRemote(data);
        setSync("ok");
      }
      dialog.close();
      showFormMessage("Planilha conectada.", "success");
    } catch (error) {
      conn = previous;
      showMessage("connMessage", `Não consegui conectar: ${error.message}`, "error", 0);
    } finally {
      byId("saveConn").disabled = false;
    }
  });

  byId("disconnectButton").addEventListener("click", () => {
    conn = { url: "", token: "" };
    try { localStorage.removeItem(CONN_KEY); } catch (_) { /* ignorado */ }
    state.dirty = false;
    persist();
    setSync("local");
    dialog.close();
    showFormMessage("Planilha desconectada. Os dados continuam neste navegador.", "success");
  });

  byId("syncButton").addEventListener("click", () => {
    if (state.dirty || lastError) { lastError = ""; pushAll(); } else pull();
  });

  /* =========================================================
     11. Início
     ========================================================= */
  loadLocal();
  loadSettings();
  render();
  if (conn.url) {
    if (state.dirty) pushAll(); else pull();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible" && !state.dirty && pending === 0) pull();
    });
  } else {
    setSync("local");
  }
})();
