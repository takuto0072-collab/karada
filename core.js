// 画面に依存しない計算とCSVの処理（Nodeでもテストできる）
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.KaradaCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  const HEADER = ["種類", "日時", "開始日", "体重kg", "目標体重kg", "目標タイプ"];
  const EMPTY = { goal: null, goalMode: "loss", goalStartDate: null, goalHistory: [], entries: [] };

  const round2 = (value) => Math.round((value + Number.EPSILON) * 100) / 100;
  const cents = (value) => Math.round(value * 100);
  const modeLabel = (mode) => (mode === "gain" ? "増量" : "減量");
  const emptyState = () => ({ goal: null, goalMode: "loss", goalStartDate: null, goalHistory: [], entries: [] });

  function parseDateKey(key) {
    const [year, month, day] = key.split("-").map(Number);
    return new Date(year, month - 1, day, 12);
  }
  function toDateKey(date) {
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  }
  function isDateKey(value) {
    return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && toDateKey(parseDateKey(value)) === value;
  }
  function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + days);
    return result;
  }
  function daysBetween(start, end) {
    return Math.round((Date.UTC(end.getFullYear(), end.getMonth(), end.getDate()) - Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) / 86400000);
  }

  // 保存・読み込みで受け付ける範囲（過去の記録を落とさないよう広め）
  function validWeight(value) {
    return Number.isFinite(value) && round2(value) > 0 && value < 1000;
  }
  function historyStartDate(item) {
    return isDateKey(item.startDate) ? item.startDate : toDateKey(new Date(item.at));
  }

  function normalizeState(parsed) {
    if (!parsed || !Array.isArray(parsed.entries)) return null;
    const byDate = new Map();
    parsed.entries.forEach((entry) => {
      const weight = Number(entry && entry.weight);
      if (entry && isDateKey(entry.date) && validWeight(weight)) byDate.set(entry.date, { date: entry.date, weight: round2(weight) });
    });
    const entries = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
    const goalNumber = Number(parsed.goal);
    const goal = parsed.goal !== null && parsed.goal !== "" && validWeight(goalNumber) ? round2(goalNumber) : null;
    const isMode = (mode) => mode === "gain" || mode === "loss";
    const inferred = goal && entries.length && goal > entries[entries.length - 1].weight ? "gain" : "loss";
    const goalHistory = (Array.isArray(parsed.goalHistory) ? parsed.goalHistory : [])
      .filter((item) => item && Number.isFinite(new Date(item.at).getTime()) && validWeight(Number(item.goal)) && isMode(item.mode))
      .map((item) => ({ at: new Date(item.at).toISOString(), startDate: historyStartDate(item), goal: round2(Number(item.goal)), mode: item.mode }))
      .sort((a, b) => a.at.localeCompare(b.at));
    const goalStartDate = isDateKey(parsed.goalStartDate) ? parsed.goalStartDate : goalHistory.length ? goalHistory[goalHistory.length - 1].startDate : null;
    return { goal, goalMode: isMode(parsed.goalMode) ? parsed.goalMode : inferred, goalStartDate, goalHistory, entries };
  }

  // ---- テンキーの入力規則 ----
  function pressKey(text, key) {
    if (key === "back") return { text: text.slice(0, -1) };
    if (key === ".") return text === "" || text.includes(".") ? { text } : { text: `${text}.` };
    if (!/^\d$/.test(key)) return { text };
    const [integer, decimal] = text.split(".");
    if (decimal !== undefined) return decimal.length >= 2 ? { text, note: "小数は2桁まで" } : { text: text + key };
    if ((text === "" && key === "0") || integer.length >= 3) return { text };
    return { text: text + key };
  }
  function readPad(text) {
    if (text === "") return null;
    const value = round2(Number(text));
    return value >= 20 && value <= 300 ? value : NaN;
  }

  // ---- 目標までの進み具合（今の目標の開始日が起点） ----
  function goalProgress(state) {
    const { goal, goalMode, entries } = state;
    if (!goal) return { kind: "noGoal" };
    if (!entries.length) return { kind: "noEntries" };
    const start = state.goalStartDate || entries[0].date;
    const d = goalMode === "gain" ? 1 : -1;
    const after = entries.filter((entry) => entry.date >= start);
    const before = entries.filter((entry) => entry.date < start);
    const exact = after.length && after[0].date === start ? after[0] : null;
    const base = exact || before[before.length - 1] || after[0];
    const S = cents(base.weight);
    const T = cents(goal);
    if (d * (T - S) <= 0) return { kind: "check" };
    if (!after.length) return { kind: "notStarted", ratio: 0 };
    const C = cents(after[after.length - 1].weight);
    const moved = d * (C - S);
    const total = d * (T - S);
    const remaining = Math.max(0, d * (T - C)) / 100;
    if (moved < 0) return { kind: "reverse", ratio: 0, percent: 0, amount: -moved / 100, remaining };
    if (moved >= total) return { kind: "done", ratio: 1, percent: 100, over: d * (C - T) / 100, remaining: 0 };
    return { kind: "progress", ratio: moved / total, percent: Math.floor((moved * 100) / total), remaining };
  }

  function hasReachedGoal(state, weight) {
    if (!state.goal) return false;
    return state.goalMode === "gain" ? weight >= state.goal - 0.005 : weight <= state.goal + 0.005;
  }

  function calculateRegression(entries) {
    const origin = parseDateKey(entries[0].date);
    const points = entries.map((entry) => ({ x: daysBetween(origin, parseDateKey(entry.date)), y: entry.weight }));
    const xMean = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const yMean = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    const numerator = points.reduce((sum, point) => sum + (point.x - xMean) * (point.y - yMean), 0);
    const denominator = points.reduce((sum, point) => sum + (point.x - xMean) ** 2, 0);
    return { slope: denominator ? numerator / denominator : 0 };
  }

  // 達成予測（計算は以前の版のまま）
  function predict(state) {
    if (!state.goal) return { kind: "noGoal" };
    if (state.entries.length < 3) return { kind: "few", need: 3 - state.entries.length };
    const latest = state.entries[state.entries.length - 1];
    if (hasReachedGoal(state, latest.weight)) return { kind: "done" };
    const cutoff = addDays(parseDateKey(latest.date), -90);
    let entries = state.entries.filter((entry) => parseDateKey(entry.date) >= cutoff).slice(-30);
    if (entries.length < 3) entries = state.entries.slice(-30);
    const span = daysBetween(parseDateKey(entries[0].date), parseDateKey(entries[entries.length - 1].date));
    if (span < 2) return { kind: "short" };
    const { slope } = calculateRegression(entries);
    const distance = state.goal - latest.weight;
    if (Math.abs(slope) < 0.003 || Math.sign(slope) !== Math.sign(distance)) return { kind: "unclear" };
    const days = distance / slope;
    if (!Number.isFinite(days) || days < 1 || days > 1825) return { kind: "unclear" };
    return { kind: "date", date: toDateKey(addDays(parseDateKey(latest.date), Math.round(days))), weekly: Math.abs(slope * 7) };
  }

  function streak(entries, today) {
    const dates = new Set(entries.map((entry) => entry.date));
    let cursor = dates.has(toDateKey(today)) ? today : addDays(today, -1);
    let count = 0;
    while (dates.has(toDateKey(cursor))) {
      count += 1;
      cursor = addDays(cursor, -1);
    }
    return count;
  }

  function modeForDate(state, dateKey) {
    if (!state.goalHistory.length) return state.goal ? state.goalMode : null;
    let active = null;
    state.goalHistory.forEach((item) => {
      if (historyStartDate(item) <= dateKey) active = item;
    });
    return active ? active.mode : null;
  }

  // ---- CSV（6列の形式は以前の版と同じ） ----
  const csvEscape = (value) => {
    const text = String(value ?? "");
    return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
  };
  function toCsv(state) {
    const rows = [HEADER];
    if (state.goal) rows.push(["現在の目標", "", state.goalStartDate || "", "", state.goal.toFixed(2), modeLabel(state.goalMode)]);
    state.goalHistory.forEach((item) => rows.push(["目標変更", item.at, historyStartDate(item), "", item.goal.toFixed(2), modeLabel(item.mode)]));
    state.entries.forEach((entry) => rows.push(["体重", entry.date, "", entry.weight.toFixed(2), "", ""]));
    return `﻿${rows.map((row) => row.map(csvEscape).join(",")).join("\r\n")}`;
  }

  function parseRows(text) {
    const rows = [];
    let cells = [];
    let field = "";
    let quoted = false;
    let line = 1;
    let rowLine = 1;
    const endRow = () => {
      cells.push(field.replace(/\r$/, ""));
      if (cells.some((cell) => cell.trim() !== "")) rows.push({ line: rowLine, cells });
      cells = [];
      field = "";
    };
    for (let i = 0; i < text.length; i += 1) {
      const c = text[i];
      if (c === "\n") line += 1;
      if (quoted) {
        if (c === '"' && text[i + 1] === '"') { field += '"'; i += 1; }
        else if (c === '"') quoted = false;
        else field += c;
      } else if (c === '"') quoted = true;
      else if (c === ",") { cells.push(field); field = ""; }
      else if (c === "\n") { endRow(); rowLine = line; }
      else field += c;
    }
    if (quoted) return { rows, openLine: rowLine };
    endRow();
    return { rows };
  }

  class CsvError extends Error {
    constructor(line) {
      super(line ? `${line}行目を読めません` : "このCSVは読み込めません");
      this.line = line || null;
    }
  }

  // 全行を先に検査する。1つでもおかしければ例外を投げ、呼び出し側は何も変えない。
  function parseCsv(text) {
    const { rows, openLine } = parseRows(String(text).replace(/^﻿/, ""));
    if (openLine) throw new CsvError(openLine);
    const head = rows.shift();
    if (!head) throw new CsvError();
    const header = head.cells.map((cell) => cell.trim());
    const column = (name) => header.indexOf(name);
    const [cType, cDate, cStart, cWeight, cGoal, cMode] = HEADER.map(column);
    if ([cType, cDate, cWeight, cGoal, cMode].some((index) => index < 0)) throw new CsvError();

    const entries = new Map();
    const goalHistory = [];
    let current = null;
    rows.forEach(({ line, cells }) => {
      const cell = (index) => (index < 0 ? "" : String(cells[index] ?? "").trim());
      const number = (index) => {
        const raw = cell(index);
        if (!/^\d+(\.\d+)?$/.test(raw) || !validWeight(Number(raw))) throw new CsvError(line);
        return round2(Number(raw));
      };
      const mode = () => {
        const raw = cell(cMode).toLowerCase();
        if (raw === "増量" || raw === "gain") return "gain";
        if (raw === "減量" || raw === "loss") return "loss";
        throw new CsvError(line);
      };
      const start = () => {
        const raw = cell(cStart);
        if (raw && !isDateKey(raw)) throw new CsvError(line);
        return raw || null;
      };
      const type = cell(cType);
      if (type === "体重") {
        const date = cell(cDate);
        if (!isDateKey(date) || entries.has(date)) throw new CsvError(line);
        entries.set(date, { date, weight: number(cWeight) });
      } else if (type === "目標変更") {
        const at = new Date(cell(cDate));
        if (!cell(cDate) || !Number.isFinite(at.getTime())) throw new CsvError(line);
        goalHistory.push({ at: at.toISOString(), startDate: start() || toDateKey(at), goal: number(cGoal), mode: mode() });
      } else if (type === "現在の目標") {
        if (current) throw new CsvError(line);
        current = { goal: number(cGoal), goalMode: mode(), goalStartDate: start() };
      } else throw new CsvError(line);
    });
    if (!entries.size && !current && !goalHistory.length) throw new CsvError();

    goalHistory.sort((a, b) => a.at.localeCompare(b.at));
    const last = goalHistory[goalHistory.length - 1];
    if (!current && last) current = { goal: last.goal, goalMode: last.mode, goalStartDate: last.startDate };
    if (current && !current.goalStartDate && last) current.goalStartDate = last.startDate;
    return {
      entries: [...entries.values()].sort((a, b) => a.date.localeCompare(b.date)),
      hasGoal: Boolean(current),
      goalPart: current ? { ...current, goalHistory } : null
    };
  }

  // 目標が入っていないCSVでは、今の目標と履歴を変えない
  function applyImport(state, parsed) {
    return parsed.hasGoal
      ? { ...emptyState(), ...parsed.goalPart, entries: parsed.entries }
      : { ...state, entries: parsed.entries };
  }

  return {
    HEADER, EMPTY, emptyState, round2, modeLabel, parseDateKey, toDateKey, isDateKey, addDays, daysBetween,
    normalizeState, historyStartDate, pressKey, readPad, goalProgress, calculateRegression, predict, streak,
    modeForDate, toCsv, parseCsv, applyImport, CsvError
  };
});
