(() => {
  "use strict";

  const K = window.KaradaCore;
  const KEY = {
    state: "karada:v1:state",
    backup: "karada:v1:before-import",
    deleted: "karada:v1:last-deleted",
    check: "karada:v1:import-check",
    guide: "karada:v1:guide"
  };
  const LEGACY_KEY = "karada-note-data-v1";
  const UNDO_MS = 6000;
  const HOLD_MS = 5 * 60 * 1000;
  const el = (id) => document.getElementById(id);
  const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  // ---------- 保存 ----------
  function readJson(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }
  function writeJson(key, value) {
    try {
      if (value === null) localStorage.removeItem(key);
      else localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch { return false; }
  }
  let storageBroken = false;
  function loadState() {
    let raw = null;
    try { raw = localStorage.getItem(KEY.state) ?? localStorage.getItem(LEGACY_KEY); } catch { storageBroken = true; }
    if (raw === null) return K.emptyState();
    try {
      const state = K.normalizeState(JSON.parse(raw));
      if (state) return state;
    } catch { /* 下で扱う */ }
    storageBroken = true; // 読めないデータを空のデータで上書きしない
    return K.emptyState();
  }
  let state = loadState();

  // 書き込めたときだけ画面のデータを置き換える
  function commit(next) {
    if (storageBroken || !writeJson(KEY.state, next)) {
      toast("保存できませんでした");
      return false;
    }
    state = next;
    render();
    return true;
  }
  const withEntry = (base, date, weight) => ({
    ...base,
    entries: [...base.entries.filter((entry) => entry.date !== date), ...(weight === null ? [] : [{ date, weight }])].sort((a, b) => a.date.localeCompare(b.date))
  });
  const entryOf = (date) => state.entries.find((entry) => entry.date === date) || null;
  const todayKey = () => K.toDateKey(new Date());
  const format = (key, options) => new Intl.DateTimeFormat("ja-JP", options).format(K.parseDateKey(key));
  const signed = (value) => `${value > 0 ? "+" : value < 0 ? "−" : "±"}${Math.abs(value).toFixed(2)}`;

  // ---------- お知らせ・確認 ----------
  let toastTimer;
  let toastUndo = null;
  function toast(message, undo) {
    clearTimeout(toastTimer);
    toastUndo = undo || null;
    const box = el("toast");
    box.hidden = true;
    void box.offsetWidth;
    el("toastText").textContent = message;
    el("toastAction").hidden = !undo;
    box.classList.toggle("above-dock", view === "home");
    box.hidden = false;
    toastTimer = setTimeout(hideToast, undo ? UNDO_MS : 1800);
  }
  function hideToast() {
    clearTimeout(toastTimer);
    toastUndo = null;
    el("toast").hidden = true;
    applyUpdateIfIdle();
  }
  el("toastAction").addEventListener("click", () => {
    const undo = toastUndo;
    hideToast();
    if (undo) undo();
  });

  const dialog = el("dialog");
  let dialogDone = null;
  // buttons: [{ label, value, kind }]。やめる・Esc・外へ出たときは null
  function ask(title, body, buttons) {
    if (dialogDone) dialogDone(null);
    hideToast();
    el("dialogTitle").textContent = title;
    el("dialogBody").textContent = body || "";
    return new Promise((resolve) => {
      dialogDone = (value) => {
        dialogDone = null;
        if (dialog.open) dialog.close();
        resolve(value);
        applyUpdateIfIdle();
      };
      el("dialogActions").replaceChildren(...buttons.map(({ label, value = null, kind = "tonal" }) => {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `btn ${kind}`;
        button.textContent = label;
        button.addEventListener("click", () => dialogDone && dialogDone(value));
        return button;
      }));
      dialog.showModal();
      const cancel = [...el("dialogActions").children].at(-1);
      if (cancel) cancel.focus({ preventScroll: true });
    });
  }
  dialog.addEventListener("cancel", (event) => {
    event.preventDefault();
    if (dialogDone) dialogDone(null);
  });

  // ---------- 画面の切り替え ----------
  const TITLES = { home: "からだノート", chart: "推移", calendar: "カレンダー", settings: "設定" };
  const ORDER = Object.keys(TITLES);
  let view = "home";
  function show(target) {
    view = target;
    document.querySelectorAll(".view").forEach((node) => node.classList.toggle("is-active", node.dataset.view === target));
    document.querySelectorAll("#tabs button").forEach((button) => {
      if (button.dataset.target === target) button.setAttribute("aria-current", "page");
      else button.removeAttribute("aria-current");
    });
    document.querySelector(".tab-pill").style.transform = `translateX(${ORDER.indexOf(target) * 100}%)`;
    el("barTitle").textContent = TITLES[target];
    el("barDate").hidden = target !== "home";
    el("dock").hidden = target !== "home";
    el("main").scrollTop = 0;
    if (target === "chart") renderChart();
    if (target === "settings") fillGoalForm();
  }
  el("tabs").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-target]");
    if (!button) return;
    if (button.dataset.target === "calendar" && view !== "calendar") calendarCursor = new Date();
    show(button.dataset.target);
    renderCalendar();
  });

  // 開く・戻るは毎回ホーム。ファイル選択などで一時的に離れたときだけ画面を保つ
  let holdSince = 0;
  let holdTimer;
  const hold = () => { clearTimeout(holdTimer); holdSince = Date.now(); };
  const releaseHoldSoon = () => { clearTimeout(holdTimer); holdTimer = setTimeout(() => { holdSince = 0; }, 1000); };
  document.addEventListener("pointerdown", () => { clearTimeout(holdTimer); holdSince = 0; }, true);
  function goHome() {
    closePad(true);
    if (dialogDone) dialogDone(null);
    calendarCursor = new Date();
    show("home");
    render();
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") return;
    const keep = holdSince && Date.now() - holdSince <= HOLD_MS;
    if (!keep) goHome();
    checkUpdate();
  });
  window.addEventListener("pageshow", (event) => { if (event.persisted && !holdSince) goHome(); });

  // ---------- 入力パッド ----------
  const pad = el("pad");
  const scrim = el("scrim");
  let padOpen = false;
  let padText = "";
  let padDate = "";
  let padHideTimer;
  let padReturnFocus = null;

  function openPad(date) {
    clearTimeout(padHideTimer);
    hideToast();
    padReturnFocus = document.activeElement;
    padOpen = true;
    padText = "";
    padDate = date;
    el("padDate").max = todayKey();
    pad.hidden = false;
    scrim.hidden = false;
    renderPad();
    void pad.offsetHeight;
    pad.classList.add("is-open");
    scrim.classList.add("is-open");
    el("app").inert = true;
    pad.focus({ preventScroll: true });
  }
  function closePad(immediately) {
    if (!padOpen) return;
    padOpen = false;
    padText = "";
    el("app").inert = false;
    pad.classList.remove("is-open");
    scrim.classList.remove("is-open");
    const hide = () => {
      if (padOpen) return;
      pad.hidden = true;
      scrim.hidden = true;
      applyUpdateIfIdle();
    };
    clearTimeout(padHideTimer);
    if (immediately) hide();
    else padHideTimer = setTimeout(hide, 230);
    if (padReturnFocus && padReturnFocus.isConnected) padReturnFocus.focus({ preventScroll: true });
  }
  function renderPad(note) {
    const existing = entryOf(padDate);
    el("padDate").value = padDate;
    el("padDateLabel").textContent = padDate === todayKey() ? "今日" : format(padDate, { month: "numeric", day: "numeric", weekday: "short", ...(padDate.slice(0, 4) === todayKey().slice(0, 4) ? {} : { year: "numeric" }) });
    el("padDelete").style.visibility = existing ? "visible" : "hidden";
    el("padValue").textContent = padText;
    el("padNote").textContent = note || (existing ? `記録済み ${existing.weight.toFixed(2)}` : "");
    el("padNote").classList.toggle("warn", Boolean(note));
    el("padSave").textContent = existing ? "更新" : "記録";
    el("padSave").disabled = padText === "";
  }
  function pressPad(key) {
    const result = K.pressKey(padText, key);
    padText = result.text;
    renderPad(result.note);
  }
  function savePad() {
    const weight = K.readPad(padText);
    if (weight === null) return;
    if (Number.isNaN(weight)) { renderPad("20〜300kgで入力"); return; }
    const date = padDate;
    const before = entryOf(date);
    if (!commit(withEntry(state, date, weight))) return;
    closePad();
    bump();
    toast(before ? "更新しました" : "記録しました", () => {
      if (commit(withEntry(state, date, before ? before.weight : null))) toast("元に戻しました");
    });
  }
  function deleteFromPad() {
    const entry = entryOf(padDate);
    if (!entry) return;
    const previous = readJson(KEY.deleted);
    if (!writeJson(KEY.deleted, entry)) { toast("保存できませんでした"); return; }
    if (!commit(withEntry(state, entry.date, null))) { writeJson(KEY.deleted, previous); return; }
    closePad();
    toast("削除しました", () => {
      if (!commit(withEntry(state, entry.date, entry.weight))) return;
      writeJson(KEY.deleted, null);
      render();
      toast("元に戻しました");
    });
  }
  function bump() {
    const node = el("currentWeight");
    node.classList.remove("bump");
    void node.offsetWidth;
    node.classList.add("bump");
  }
  el("recordButton").addEventListener("click", () => openPad(todayKey()));
  el("padClose").addEventListener("click", () => closePad());
  scrim.addEventListener("click", () => closePad());
  el("padDelete").addEventListener("click", deleteFromPad);
  el("padSave").addEventListener("click", savePad);
  el("keys").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-key]");
    if (button) pressPad(button.dataset.key);
  });
  el("padDate").addEventListener("click", () => {
    hold();
    try { el("padDate").showPicker(); } catch { /* 標準の動作に任せる */ }
  });
  el("padDate").addEventListener("change", () => {
    releaseHoldSoon();
    const value = el("padDate").value;
    if (K.isDateKey(value) && value <= todayKey()) { padDate = value; renderPad(); }
    else renderPad("今日までの日付を選んでください");
  });
  el("padDate").addEventListener("blur", releaseHoldSoon);
  document.addEventListener("keydown", (event) => {
    if (!padOpen || dialog.open || event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Escape") { event.preventDefault(); closePad(); return; }
    if (event.key === "Tab") {
      const items = [...pad.querySelectorAll("button, input")].filter((node) => !node.disabled && node.style.visibility !== "hidden");
      const edge = event.shiftKey ? items[0] : items.at(-1);
      if (document.activeElement === edge || document.activeElement === pad) {
        event.preventDefault();
        (event.shiftKey ? items.at(-1) : items[0]).focus();
      }
      return;
    }
    if (event.target === el("padDate")) return;
    if (/^[\d.]$/.test(event.key)) { event.preventDefault(); pressPad(event.key); }
    else if (event.key === "Backspace") { event.preventDefault(); pressPad("back"); }
    else if (event.key === "Enter" && !event.repeat && (document.activeElement === pad || document.activeElement === el("padSave"))) { event.preventDefault(); savePad(); }
  });

  // ---------- 表示 ----------
  function render() {
    renderHome();
    renderCalendar();
    renderSettings();
    if (view === "chart") renderChart();
  }

  function renderHome() {
    const today = todayKey();
    const latest = state.entries.at(-1);
    const previous = state.entries.at(-2);
    el("barDate").textContent = format(today, { month: "long", day: "numeric", weekday: "short" });
    el("latestDate").textContent = !latest ? "記録なし" : latest.date === today ? "今日" : format(latest.date, { month: "long", day: "numeric", weekday: "short" });
    el("currentWeight").textContent = latest ? latest.weight.toFixed(2) : "--.--";
    el("currentWeight").classList.toggle("is-empty", !latest);
    el("latestDiff").textContent = previous ? `前回比 ${signed(K.round2(latest.weight - previous.weight))} kg` : "";
    el("recordButton").textContent = entryOf(today) ? "今日の記録を直す" : "今日の体重を記録";
    const days = K.streak(state.entries, new Date());
    el("streak").textContent = days > 1 ? `${days}日継続` : "";
    renderGoal();
    renderRecent();
  }

  function renderGoal() {
    const progress = K.goalProgress(state);
    const main = {
      noGoal: () => "目標を設定",
      noEntries: () => "記録待ち",
      check: () => "目標を確認",
      notStarted: () => "あと —",
      reverse: () => `あと ${progress.remaining.toFixed(2)} kg`,
      done: () => "達成",
      progress: () => `あと ${progress.remaining.toFixed(2)} kg`
    }[progress.kind]();
    const tail = {
      notStarted: () => "開始後の記録なし",
      reverse: () => `開始から逆に ${progress.amount.toFixed(2)} kg`,
      done: () => (progress.over > 0 ? `${signed(state.goalMode === "gain" ? progress.over : -progress.over)} kg` : "100%"),
      progress: () => `${progress.percent}%`
    }[progress.kind];
    el("goalMain").textContent = main;
    el("goalSub").textContent = state.goal ? `${K.modeLabel(state.goalMode)} ${state.goal.toFixed(2)} kg` : "";
    el("goalCard").classList.toggle("is-plain", progress.ratio === undefined);
    el("goalTrack").classList.toggle("gain", state.goalMode === "gain");
    el("goalBar").style.transform = `translateX(${((progress.ratio || 0) - 1) * 100}%)`;
    const forecast = K.predict(state);
    const forecastText = {
      few: () => `予測はあと${forecast.need}件`,
      short: () => "予測は記録が増えると表示",
      unclear: () => "今の傾向では予測できません",
      date: () => `${format(forecast.date, { year: "numeric", month: "long", day: "numeric" })}ごろ・${forecast.weekly.toFixed(2)} kg/週`
    }[forecast.kind];
    el("forecast").textContent = progress.ratio === undefined ? "" : [tail && tail(), forecastText && forecastText()].filter(Boolean).join("　");
  }

  el("goalCard").addEventListener("click", () => show("settings"));

  const isIos = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  const isStandalone = () => navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;

  function guideCard(text, buttons) {
    const card = document.createElement("article");
    card.className = "card guide";
    const message = document.createElement("p");
    message.textContent = text;
    const row = document.createElement("div");
    row.className = "btns";
    buttons.forEach(([label, kind, action]) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = `btn ${kind}`;
      button.textContent = label;
      button.addEventListener("click", action);
      row.append(button);
    });
    card.append(message, row);
    return card;
  }
  function setGuide(name) {
    writeJson(KEY.guide, { ...(readJson(KEY.guide) || {}), [name]: true });
    renderRecent();
  }

  function renderRecent() {
    const box = el("recent");
    const nodes = [];
    const check = readJson(KEY.check);
    const guide = readJson(KEY.guide) || {};
    if (storageBroken) {
      nodes.push(guideCard("保存データを読めません。上書きを防ぐため、記録を止めています。", []));
    } else if (check && state.entries.length) {
      const last = check.latest ? `・最新 ${check.latest.date.replaceAll("-", "/")} ${check.latest.weight.toFixed(2)} kg` : "";
      nodes.push(guideCard(`${check.count}件${last}。前のアプリと同じですか`, [
        ["違う", "tonal", importMismatch],
        ["同じ", "primary", () => { writeJson(KEY.check, null); renderRecent(); }]
      ]));
    } else if (!state.entries.length && isIos && !isStandalone() && !guide.browser) {
      nodes.push(guideCard("ホーム画面に追加してから使ってください。共有→ホーム画面に追加", [["このまま使う", "tonal", () => setGuide("browser")]]));
    } else if (!state.entries.length && !guide.start) {
      nodes.push(guideCard("前のアプリでCSVを書き出して読み込みます。前のアプリは消さないでください", [
        ["はじめて使う", "tonal", () => setGuide("start")],
        ["CSVを読み込む", "primary", pickCsv]
      ]));
    }
    state.entries.slice(-3).reverse().forEach((entry) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "row";
      row.innerHTML = `<div><b>${format(entry.date, { month: "long", day: "numeric" })}</b><span>${format(entry.date, { weekday: "short" })}</span></div><strong>${entry.weight.toFixed(2)}<small>kg</small></strong>`;
      row.setAttribute("aria-label", `${format(entry.date, { month: "long", day: "numeric" })} ${entry.weight.toFixed(2)}kgを直す`);
      row.addEventListener("click", () => openPad(entry.date));
      nodes.push(row);
    });
    box.replaceChildren(...nodes);
  }

  // ---------- カレンダー ----------
  let calendarCursor = new Date();
  function renderCalendar() {
    const year = calendarCursor.getFullYear();
    const month = calendarCursor.getMonth();
    const first = new Date(year, month, 1, 12);
    const start = K.addDays(first, -((first.getDay() + 6) % 7));
    const weeks = Math.ceil((K.daysBetween(start, new Date(year, month + 1, 0, 12)) + 1) / 7);
    const today = todayKey();
    const byDate = new Map(state.entries.map((entry) => [entry.date, entry]));
    el("calendarMonth").textContent = `${year}年${month + 1}月`;
    el("nextMonth").disabled = K.toDateKey(new Date(year, month + 1, 1, 12)) > today && ![...byDate.keys()].some((key) => key >= K.toDateKey(new Date(year, month + 1, 1, 12)));
    el("nextMonth").style.opacity = el("nextMonth").disabled ? ".35" : "";
    let html = "";
    for (let index = 0; index < weeks * 7; index += 1) {
      const date = K.addDays(start, index);
      const key = K.toDateKey(date);
      const entry = byDate.get(key);
      const classes = [date.getMonth() !== month && "other", key === today && "today"].filter(Boolean).join(" ");
      html += `<button type="button" class="${classes}" data-date="${key}"${key > today && !entry ? " disabled" : ""} aria-label="${date.getMonth() + 1}月${date.getDate()}日 ${entry ? `${entry.weight.toFixed(2)}kg` : "記録なし"}"><span class="num">${date.getDate()}</span>${entry ? `<span class="kg ${K.modeForDate(state, key) || ""}">${entry.weight.toFixed(2)}</span>` : ""}</button>`;
    }
    el("calendarGrid").innerHTML = html;
  }
  const moveMonth = (step) => {
    calendarCursor = new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + step, 1, 12);
    renderCalendar();
  };
  el("prevMonth").addEventListener("click", () => moveMonth(-1));
  el("nextMonth").addEventListener("click", () => moveMonth(1));
  el("calendarGrid").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-date]");
    if (button) openPad(button.dataset.date);
  });

  // ---------- グラフ ----------
  let activeRange = "30";
  let chart = { points: [], width: 0 };
  let chartActive = false;
  let chartTimer;

  function setRange(range) {
    activeRange = range;
    const buttons = [...document.querySelectorAll("#rangeSelector button")];
    buttons.forEach((button) => button.setAttribute("aria-pressed", String(button.dataset.range === range)));
    document.querySelector(".seg-pill").style.transform = `translateX(${buttons.findIndex((button) => button.dataset.range === range) * 100}%)`;
  }
  el("rangeSelector").addEventListener("click", (event) => {
    const button = event.target.closest("button[data-range]");
    if (!button) return;
    setRange(button.dataset.range);
    renderChart();
  });

  function rangeEntries() {
    if (activeRange === "all" || !state.entries.length) return state.entries;
    const cutoff = K.toDateKey(K.addDays(K.parseDateKey(state.entries.at(-1).date), -(Number(activeRange) - 1)));
    return state.entries.filter((entry) => entry.date >= cutoff);
  }

  // 目標の開始日で線の色が変わるよう、境目に点を足す
  function linePoints(entries) {
    const points = [entries[0]];
    const boundaries = [...new Set(state.goalHistory.map(K.historyStartDate))].sort();
    for (let index = 1; index < entries.length; index += 1) {
      const a = entries[index - 1];
      const b = entries[index];
      const span = Math.max(1, K.daysBetween(K.parseDateKey(a.date), K.parseDateKey(b.date)));
      boundaries.filter((date) => date > a.date && date < b.date).forEach((date) => {
        points.push({ date, weight: a.weight + ((b.weight - a.weight) * K.daysBetween(K.parseDateKey(a.date), K.parseDateKey(date))) / span });
      });
      points.push(b);
    }
    return points;
  }

  function renderChart() {
    const entries = rangeEntries();
    const canvas = el("weightChart");
    hideTooltip();
    chart = { points: [], width: 0 };
    const enough = entries.length >= 2;
    el("chartEmpty").hidden = enough;
    el("recordCount").textContent = `${entries.length}回`;
    el("periodChange").textContent = enough ? `${signed(K.round2(entries.at(-1).weight - entries[0].weight))}kg` : "—";
    el("weeklyChange").textContent = enough ? `${signed(K.round2(K.calculateRegression(entries).slope * 7))}kg` : "—";

    const { width, height } = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!enough) { canvas.setAttribute("aria-label", "体重の推移グラフ（記録が足りません）"); return; }

    const color = { gain: css("--gain"), loss: css("--loss"), line: css("--line"), muted: css("--muted"), target: css("--target"), card: css("--card"), ink: css("--ink") };
    const modeColor = (mode) => color[mode] || color.muted;
    const area = { top: 14, right: 14, bottom: 30, left: 46 };
    const values = entries.map((entry) => entry.weight);
    if (state.goal) values.push(state.goal);
    const low = Math.min(...values);
    const high = Math.max(...values);
    const spread = Math.max(2, high - low);
    const min = Math.floor((low - spread * 0.12) * 2) / 2;
    const max = Math.ceil((high + spread * 0.12) * 2) / 2;
    const first = K.parseDateKey(entries[0].date);
    const days = Math.max(1, K.daysBetween(first, K.parseDateKey(entries.at(-1).date)));
    const x = (key) => area.left + (K.daysBetween(first, K.parseDateKey(key)) / days) * (width - area.left - area.right);
    const y = (value) => area.top + ((max - value) / (max - min)) * (height - area.top - area.bottom);
    chart = { width, points: entries.map((entry) => ({ entry, x: x(entry.date), y: y(entry.weight) })) };

    ctx.font = "11px -apple-system, 'Hiragino Sans', sans-serif";
    ctx.lineWidth = 1;
    ctx.textAlign = "right";
    for (let i = 0; i <= 4; i += 1) {
      const value = max - ((max - min) * i) / 4;
      ctx.strokeStyle = color.line;
      ctx.beginPath();
      ctx.moveTo(area.left, y(value));
      ctx.lineTo(width - area.right, y(value));
      ctx.stroke();
      ctx.fillStyle = color.muted;
      ctx.fillText(value.toFixed(2), area.left - 8, y(value) + 4);
    }
    if (state.goal) {
      ctx.save();
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = color.target;
      ctx.beginPath();
      ctx.moveTo(area.left, y(state.goal));
      ctx.lineTo(width - area.right, y(state.goal));
      ctx.stroke();
      ctx.restore();
    }

    ctx.lineWidth = 2.6;
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    const line = linePoints(entries);
    for (let index = 1; index < line.length; index += 1) {
      ctx.strokeStyle = modeColor(K.modeForDate(state, line[index - 1].date));
      ctx.beginPath();
      ctx.moveTo(x(line[index - 1].date), y(line[index - 1].weight));
      ctx.lineTo(x(line[index].date), y(line[index].weight));
      ctx.stroke();
    }

    const all = state.entries.map((entry) => entry.weight);
    const top = Math.max(...all);
    const bottom = Math.min(...all);
    entries.forEach((entry, index) => {
      const isMax = entry.weight === top;
      const isMin = entry.weight === bottom;
      if (entries.length > 45 && !isMax && !isMin && index !== 0 && index !== entries.length - 1) return;
      ctx.beginPath();
      ctx.arc(x(entry.date), y(entry.weight), isMax || isMin ? 5 : 3, 0, Math.PI * 2);
      ctx.fillStyle = isMax ? color.gain : isMin ? color.loss : color.card;
      ctx.fill();
      ctx.lineWidth = 1.6;
      ctx.strokeStyle = isMax || isMin ? color.card : modeColor(K.modeForDate(state, entry.date));
      ctx.stroke();
    });

    ctx.fillStyle = color.muted;
    ctx.textAlign = "left";
    ctx.fillText(format(entries[0].date, { month: "numeric", day: "numeric" }), area.left, height - 8);
    ctx.textAlign = "right";
    ctx.fillText(format(entries.at(-1).date, { month: "numeric", day: "numeric" }), width - area.right, height - 8);
    canvas.setAttribute("aria-label", `体重の推移。${entries[0].weight.toFixed(2)}kgから${entries.at(-1).weight.toFixed(2)}kg`);
  }

  function showTooltip(clientX) {
    if (!chart.points.length) return;
    clearTimeout(chartTimer);
    const local = clientX - el("weightChart").getBoundingClientRect().left;
    const near = chart.points.reduce((best, point) => (Math.abs(point.x - local) < Math.abs(best.x - local) ? point : best));
    const tip = el("chartTooltip");
    el("chartGuide").hidden = false;
    el("chartGuide").style.left = `${near.x}px`;
    tip.hidden = false;
    tip.textContent = `${format(near.entry.date, { month: "numeric", day: "numeric" })}　${near.entry.weight.toFixed(2)} kg`;
    const half = tip.offsetWidth / 2;
    tip.style.left = `${Math.max(half, Math.min(chart.width - half, near.x))}px`;
    tip.style.top = `${Math.max(34, near.y - 12)}px`;
  }
  function hideTooltip() {
    el("chartGuide").hidden = true;
    el("chartTooltip").hidden = true;
  }
  const canvas = el("weightChart");
  canvas.addEventListener("pointerdown", (event) => {
    chartActive = true;
    try { canvas.setPointerCapture(event.pointerId); } catch { /* なくても動く */ }
    showTooltip(event.clientX);
  });
  canvas.addEventListener("pointermove", (event) => {
    if (event.pointerType === "mouse" || chartActive) showTooltip(event.clientX);
  });
  canvas.addEventListener("pointerup", () => { chartActive = false; chartTimer = setTimeout(hideTooltip, 900); });
  canvas.addEventListener("pointercancel", () => { chartActive = false; hideTooltip(); });
  canvas.addEventListener("pointerleave", (event) => { if (event.pointerType === "mouse") hideTooltip(); });
  new ResizeObserver(() => { if (view === "chart") renderChart(); }).observe(canvas.parentElement);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => { if (view === "chart") renderChart(); });

  // ---------- 目標 ----------
  function fillGoalForm() {
    el("goalStartDate").max = todayKey();
    el("goalStartDate").value = state.goalStartDate || todayKey();
    el("goalWeight").value = state.goal ? state.goal.toFixed(2) : "";
    document.querySelectorAll('input[name="goalMode"]').forEach((input) => { input.checked = input.value === state.goalMode; });
  }
  el("goalForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const raw = el("goalWeight").value.trim();
    const goal = /^\d{1,3}(\.\d{0,2})?$/.test(raw) ? K.round2(Number(raw)) : NaN;
    const goalStartDate = el("goalStartDate").value;
    const checked = document.querySelector('input[name="goalMode"]:checked');
    const goalMode = checked && checked.value === "gain" ? "gain" : "loss";
    if (!(goal >= 20 && goal <= 300)) { toast("20〜300kgで入力（小数は2桁まで）"); return; }
    if (!K.isDateKey(goalStartDate) || goalStartDate > todayKey()) { toast("開始日は今日までで選んでください"); return; }
    const latest = state.entries.at(-1);
    if (latest && goalMode === "loss" && goal >= latest.weight) { toast("減量の目標は今より軽くしてください"); return; }
    if (latest && goalMode === "gain" && goal <= latest.weight) { toast("増量の目標は今より重くしてください"); return; }
    const changed = state.goal !== goal || state.goalMode !== goalMode || state.goalStartDate !== goalStartDate;
    const goalHistory = changed ? [...state.goalHistory, { at: new Date().toISOString(), startDate: goalStartDate, goal, mode: goalMode }] : state.goalHistory;
    if (!commit({ ...state, goal, goalMode, goalStartDate, goalHistory })) return;
    if (document.activeElement) document.activeElement.blur();
    toast("目標を保存しました");
  });

  function renderSettings() {
    const history = [...state.goalHistory].reverse();
    el("historyBox").hidden = !history.length;
    el("historyList").innerHTML = history.map((item) => {
      const changed = new Intl.DateTimeFormat("ja-JP", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(item.at));
      return `<div class="history"><i class="${item.mode}"></i><div>開始 ${format(K.historyStartDate(item), { year: "numeric", month: "numeric", day: "numeric" })}<small>変更 ${changed}</small></div><strong>${item.goal.toFixed(2)} kg<small>${K.modeLabel(item.mode)}</small></strong></div>`;
    }).join("");
    el("revertImport").hidden = !readJson(KEY.backup);
    el("restoreDeleted").hidden = !readJson(KEY.deleted);
  }

  // ---------- データ ----------
  async function exportCsv() {
    const name = `karada-note-${todayKey()}.csv`;
    const csv = K.toCsv(state);
    if (isIos && navigator.canShare) {
      const file = new File([csv], name, { type: "text/csv" });
      if (navigator.canShare({ files: [file] })) {
        hold();
        try {
          await navigator.share({ files: [file] });
          toast("共有に渡しました。保存先で確認してください");
          return;
        } catch (error) {
          if (error.name === "AbortError") return;
        } finally { releaseHoldSoon(); }
      }
    }
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    toast("CSVを書き出しました");
  }

  function pickCsv() {
    hold();
    el("importFile").value = "";
    el("importFile").click();
  }
  async function importCsv() {
    releaseHoldSoon();
    const file = el("importFile").files[0];
    if (!file) return;
    const failed = async (title) => {
      if (await ask(title, "今の記録は変えていません", [{ label: "選び直す", value: "again", kind: "primary" }, { label: "閉じる" }]) === "again") pickCsv();
    };
    if (storageBroken) { toast("保存できませんでした"); return; }
    let parsed;
    try { parsed = K.parseCsv(await file.text()); }
    catch (error) {
      await failed(error instanceof K.CsvError && error.line ? error.message : "読み込めませんでした");
      return;
    }
    const incoming = new Set(parsed.entries.map((entry) => entry.date));
    const lost = state.entries.filter((entry) => !incoming.has(entry.date)).length;
    const latest = parsed.entries.at(-1);
    const body = [
      `今${state.entries.length}件 → 読込${parsed.entries.length}件`,
      lost ? `今だけの${lost}件は消えます` : "",
      latest ? `読込の最新：${latest.date.replaceAll("-", "/")} ${latest.weight.toFixed(2)} kg` : "",
      parsed.hasGoal ? "" : "目標はこのCSVに入っていません。今の目標はそのままです"
    ].filter(Boolean).join("\n");
    if (await ask("記録を置き換えますか", body, [{ label: "置き換える", value: "ok", kind: "primary" }, { label: "やめる" }]) !== "ok") return;

    const oldBackup = readJson(KEY.backup);
    if (!writeJson(KEY.backup, state)) { await failed("控えを保存できませんでした"); return; }
    if (!commit(K.applyImport(state, parsed))) { writeJson(KEY.backup, oldBackup); return; }
    writeJson(KEY.check, { count: parsed.entries.length, latest: latest || null });
    goHome();
    toast("読み込みました");
  }
  async function revertImport() {
    const backup = K.normalizeState(readJson(KEY.backup));
    if (!backup) { toast("戻せるデータがありません"); return; }
    if (await ask("読込前に戻しますか", `今${state.entries.length}件 → 戻すと${backup.entries.length}件`, [{ label: "戻す", value: "ok", kind: "primary" }, { label: "やめる" }]) !== "ok") return;
    if (!writeJson(KEY.backup, state)) { toast("保存できませんでした"); return; }
    if (!commit(backup)) { writeJson(KEY.backup, backup); return; }
    writeJson(KEY.check, null);
    goHome();
    toast("読込前に戻しました");
  }
  async function importMismatch() {
    if (await ask("記録が違うとき", "前のアプリのデータは消さないでください", [{ label: "読込前に戻す", value: "revert", kind: "primary" }, { label: "あとで" }]) === "revert") revertImport();
  }
  async function restoreDeleted() {
    const entry = readJson(KEY.deleted);
    if (!entry || !K.isDateKey(entry.date)) return;
    const now = entryOf(entry.date);
    const body = `${format(entry.date, { year: "numeric", month: "numeric", day: "numeric" })}　${entry.weight.toFixed(2)} kg${now ? `\n今の記録 ${now.weight.toFixed(2)} kg` : ""}`;
    const ok = await ask(now ? "入れ替えますか" : "削除した記録を戻しますか", body, [{ label: now ? "入れ替える" : "戻す", value: "ok", kind: "primary" }, { label: "やめる" }]);
    if (ok !== "ok" || !commit(withEntry(state, entry.date, entry.weight))) return;
    writeJson(KEY.deleted, null);
    render();
    toast("元に戻しました");
  }
  async function clearAll() {
    const step = await ask(`記録${state.entries.length}件と目標・履歴を削除`, "", [
      { label: "CSVを書き出す", value: "export" },
      { label: "削除へ進む", value: "next", kind: "text danger" },
      { label: "やめる" }
    ]);
    if (step === "export") { exportCsv(); return; }
    if (step !== "next") return;
    if (await ask("元に戻せません", "読込前の控えと、削除した記録の控えも消えます", [{ label: "完全に削除", value: "ok", kind: "danger-fill" }, { label: "やめる" }]) !== "ok") return;
    if (!commit(K.emptyState())) return;
    const ok = [KEY.backup, KEY.deleted, KEY.check, LEGACY_KEY].map((key) => writeJson(key, null)).every(Boolean);
    fillGoalForm();
    render();
    toast(ok ? "すべて削除しました" : "一部を削除できませんでした");
  }
  el("exportData").addEventListener("click", exportCsv);
  el("importButton").addEventListener("click", pickCsv);
  el("importFile").addEventListener("change", importCsv);
  el("importFile").addEventListener("cancel", releaseHoldSoon);
  el("revertImport").addEventListener("click", revertImport);
  el("restoreDeleted").addEventListener("click", restoreDeleted);
  el("clearData").addEventListener("click", clearAll);

  // ---------- 新しい版 ----------
  let registration = null;
  let reloading = false;
  const isIdle = () => !padOpen && !dialog.open && el("toast").hidden && !holdSince && !["INPUT", "SELECT"].includes(document.activeElement?.tagName);
  function applyUpdateIfIdle() {
    if (registration && registration.waiting && navigator.serviceWorker.controller && isIdle()) registration.waiting.postMessage("use-new-version");
  }
  function checkUpdate() {
    if (registration) registration.update().then(applyUpdateIfIdle).catch(() => {});
  }
  async function startServiceWorker() {
    if (!("serviceWorker" in navigator) || !location.protocol.startsWith("http")) return;
    let hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (!hadController) { hadController = true; return; } // 初めて開いたときは再読み込みしない
      if (reloading) return;
      reloading = true;
      location.reload();
    });
    try {
      registration = await navigator.serviceWorker.register("./sw.js", { updateViaCache: "none" });
      registration.addEventListener("updatefound", () => {
        const worker = registration.installing;
        if (worker) worker.addEventListener("statechange", () => { if (worker.state === "installed") applyUpdateIfIdle(); });
      });
      checkUpdate();
    } catch { /* オフライン用の機能なので、失敗しても使える */ }
  }

  // ---------- 開始 ----------
  setRange("30");
  show("home");
  render();
  startServiceWorker();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
})();
