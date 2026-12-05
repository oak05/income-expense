"use strict";
/* Ledger app (cloud): overview / transactions / year views + entry sheet. Data comes from rpc() in common.js. */

const VIEWS = { overview: "ภาพรวม", tx: "รายการทั้งหมด", year: "รายงานทั้งปี", accounts: "บัญชีและเป้าหมาย", tax: "ภาษี" };
const dayLong = new Intl.DateTimeFormat("th-TH", { weekday: "long", day: "numeric", month: "long" });
const dayShort = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short" });
const AMOUNT_HINT = "พิมพ์ 45+60 ได้ ระบบจะรวมให้";

/** "#2026-11", "#2026-11/tx", "#tx", "#tax" or "#new" (open a new entry; links from the receipts page) */
function readHash() {
  const m = location.hash.match(/^#(\d{4}-\d{2})?\/?(overview|tx|year|accounts|tax|new)?$/);
  const view = m?.[2] || "overview";
  return { month: m?.[1] || thisMonth(), view: view === "new" ? "overview" : view, openNew: view === "new" };
}

/* ===================== state ===================== */
const state = {
  ...readHash(),
  categories: [],
  accounts: [],
  transactions: [],
  transfers: [],
  summary: null,
  yearly: null,
  editingId: null,
  editingTransferId: null,
  lastCategory: { income: null, expense: null },
  lastAccount: null,
  catType: "expense",
  filters: { type: "", category: "", account: "", q: "" },
  highlightId: null,
  charts: {},
};

function writeHash() {
  history.replaceState(null, "", `#${state.month}${state.view === "overview" ? "" : "/" + state.view}`);
}

/* ===================== loading ===================== */
async function loadCategories() {
  state.categories = await rpc("categories.list");
  renderChips();
  renderCategoryFilter();
  if (state.summary) renderBudgetCard();
  updateBudgetHint();
  if ($("#categories-dialog").open) renderCategoryDialog();
}

async function loadAccounts() {
  state.accounts = await rpc("accounts.list");
  renderAccountOptions();
  renderAccountFilter();
  if (state.view === "accounts" && typeof renderAccountsView === "function") renderAccountsView();
}
const openAccounts = () => state.accounts.filter((a) => !a.archived);

/** After an entry is saved or deleted: the month, the account balances and an open tax page. */
async function refreshAfterChange() {
  await Promise.all([loadMonth(), loadAccounts().catch((e) => toast(e.message, true))]);
  if (state.view === "tax" && typeof loadTaxView === "function") loadTaxView();
}

async function loadMonth() {
  const m = state.month;
  writeHash();
  $("#month-text").textContent = monthName(m);
  $("#month-input").value = m;
  $("#this-month").hidden = m === thisMonth();
  const exp = $("#export-month");
  exp.setAttribute("aria-label", `ดาวน์โหลด CSV ${monthName(m)}`);
  exp.title = `ดาวน์โหลด CSV ${monthName(m)}`;

  const content = $("#main");
  if (state.summary) content.classList.add("loading");
  monthExpenseCache.clear(); // runs after every save/delete, so other months' totals are re-fetched
  try {
    const data = await rpc("month.get", { month: m }); // summary and rows in one round trip to the Sheet
    if (m !== state.month) return; // user moved on
    state.summary = data;
    state.transactions = data.transactions;
    state.transfers = data.transfers || [];
    $("#load-error").hidden = true;
    renderTotals();
    renderBudgetCard();
    updateBudgetHint();
    renderRecent();
    renderTxList();
    renderNoteSuggestions();
    if (state.view === "overview") renderOverviewCharts();
    if (state.view === "year") await loadYear();
  } catch (e) {
    if (m !== state.month) return;
    $("#load-error-text").textContent = `โหลดข้อมูลไม่สำเร็จ — ${e.message}`;
    $("#load-error").hidden = false;
  } finally {
    if (m === state.month) content.classList.remove("loading");
  }
}

async function loadYear() {
  const year = Number(state.month.slice(0, 4));
  state.yearly = await rpc("yearly.get", { year });
  if (state.view === "year") renderYearView();
}

$("#retry").addEventListener("click", () => loadMonth());

/* ===================== views ===================== */
function setView(view, { focus = false } = {}) {
  if (!VIEWS[view]) view = "overview";
  state.view = view;
  for (const v of Object.keys(VIEWS)) $(`#view-${v}`).hidden = v !== view;
  $$(".nav-item[data-view], .tab-item[data-view]").forEach((b) => {
    if (b.dataset.view === view) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("#view-title").textContent = VIEWS[view];
  document.title = view === "overview" ? "สมุดรายรับรายจ่าย" : `${VIEWS[view]} — สมุดรายรับรายจ่าย`;
  document.body.dataset.page = view; // the month switcher hides on views that are not about one month
  writeHash();
  window.scrollTo({ top: 0 });
  if (view === "overview" && state.summary) renderOverviewCharts();
  if (view === "year") loadYear().catch((e) => toast(e.message, true));
  if (view === "accounts" && typeof loadAccountsView === "function") loadAccountsView();
  if (view === "tax" && typeof loadTaxView === "function") loadTaxView();
  if (focus) $("#view-title").focus({ preventScroll: true });
}

/* ===================== overview: KPIs ===================== */
function compareNote(now, prev) {
  if (!prev) return "";
  const pct = Math.round(((now - prev) / prev) * 100);
  if (pct === 0) return "เท่ากับเดือนก่อน";
  return `${pct > 0 ? "มากกว่า" : "น้อยกว่า"}เดือนก่อน ${Math.abs(pct)}%`;
}
const setText = (sel, text) => { $(sel).textContent = text || " "; };

function renderTotals() {
  const { totals, previous, cumulative_balance } = state.summary;
  setText("#t-income", baht(totals.income));
  setText("#t-expense", baht(totals.expense));
  const bal = $("#t-balance");
  bal.textContent = baht(totals.balance);
  bal.classList.toggle("neg", totals.balance < 0);
  const cum = $("#t-cumulative");
  cum.textContent = baht(cumulative_balance);
  cum.classList.toggle("neg", cumulative_balance < 0);

  setText("#t-income-note", compareNote(totals.income, previous.income));
  setText("#t-expense-note", compareNote(totals.expense, previous.expense));
  let balNote = "";
  if (totals.income > 0 && totals.balance >= 0) balNote = `เก็บได้ ${Math.round((totals.balance / totals.income) * 100)}% ของรายรับ`;
  else if (totals.balance < 0) balNote = "ใช้จ่ายเกินรายรับ";
  setText("#t-balance-note", balNote);

  // how much of this month's income has been spent
  const { income, expense } = totals;
  let pct = 0;
  let label = "ยังไม่มีรายการในเดือนนี้";
  if (income > 0) {
    pct = Math.round((expense / income) * 100);
    // over income, the balance above already says by how much: the meter says how far over, as a share
    label = `ใช้ไป ฿${fmt(expense)} จาก ฿${fmt(income)} (${pct}%)`;
  } else if (expense > 0) {
    pct = 101;
    label = "ยังไม่มีรายรับในเดือนนี้";
  }
  const meter = $("#spend-meter");
  meter.querySelector(".meter-fill").style.width = `${Math.min(pct, 100)}%`;
  meter.classList.toggle("warn", pct >= 80 && pct <= 100);
  meter.classList.toggle("over", pct > 100);
  meter.setAttribute("aria-valuenow", String(Math.min(pct, 100)));
  meter.setAttribute("aria-valuetext", label);
  $("#spend-label").textContent = label;
}

/* ===================== overview: budgets ===================== */
function renderBudgetCard() {
  const cats = state.categories.filter((c) => c.type === "expense" && c.budget);
  $("#budget-title").textContent = state.month === thisMonth() ? "งบประมาณเดือนนี้" : `งบประมาณ${monthName(state.month)}`;
  $("#budget-empty").hidden = cats.length > 0;
  $("#budget-edit").hidden = cats.length === 0;
  $("#budget-list").innerHTML = cats.map((c) => {
    const s = budgetStatus(c.budget, budgetSpent(state.summary.by_category.expense, c.id));
    const left = s.remaining < 0 ? `เกิน ${baht(-s.remaining)}` : `เหลือ ${baht(s.remaining)}`;
    return `<li class="budget-row" style="--c:${esc(c.color)}">
      <span class="budget-name"><i></i>${esc(c.name)}</span>
      <span class="budget-left num ${s.level}">${left}</span>
      <div class="meter ${s.level === "ok" ? "" : s.level}" role="meter" aria-label="งบ${esc(c.name)}"
           aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(s.pct, 100)}"
           aria-valuetext="ใช้ไป ${baht(s.spent)} จาก ${baht(s.budget)} — ${left}">
        <span class="meter-fill" style="width:${Math.min(s.pct, 100)}%"></span>
      </div>
      <span class="budget-of num">${baht(s.spent)} / ${baht(s.budget)}</span>
    </li>`;
  }).join("");
}

/* ===================== transactions ===================== */
function txRowHTML(t, withDate = false) {
  const isIn = t.type === "income";
  const d = parseISO(t.date);
  const meta = [];
  if (withDate) meta.push(`<span>${esc(dayShort.format(d))}</span>`);
  if (t.note) meta.push(`<span>${esc(t.category_name)}</span>`);
  else if (!withDate) meta.push(`<span>${TYPE_TH[t.type]}</span>`);
  if (state.accounts.length > 1 && t.account_name && !state.filters.account) meta.push(`<span>${esc(t.account_name)}</span>`);
  if (t.receipt_id) meta.push(`<span class="has-receipt">${icon("clip")}ใบเสร็จ</span>`);
  if (t.recurring_id) meta.push(`<span class="has-receipt" title="รายการประจำ">${icon("repeat")}</span>`);
  if (t.wht) meta.push(`<span>หัก ณ ที่จ่าย ฿${fmt(t.wht)}</span>`);
  const cls = ["tx-row"];
  if (t.id === state.editingId) cls.push("selected");
  if (t.id === state.highlightId) cls.push("new");
  const label = `${d.getDate()} ${monthShort.format(d)} ${t.category_name} ${TYPE_TH[t.type]} ${fmt(t.amount)} บาท ${t.note}`;
  return `<li><button type="button" class="${cls.join(" ")}" data-id="${t.id}" style="--c:${esc(t.category_color)}" aria-label="${esc(label)} — แก้ไข">
    <span class="tx-ico">${icon(isIn ? "in" : "out")}</span>
    <span class="tx-main">
      <span class="tx-title">${esc(t.note || t.category_name)}</span>
      <span class="tx-meta">${meta.join('<i class="sep"></i>')}</span>
    </span>
    <span class="tx-amt num${isIn ? " in" : ""}">${isIn ? "+" : "−"}฿${fmt(t.amount)}</span>
  </button></li>`;
}

/** A transfer in the ledger. `delta` is what it does to the account being looked at (0 when showing all). */
function transferRowHTML(x, delta = 0, withDate = false) {
  const d = parseISO(x.date);
  const meta = [];
  if (withDate) meta.push(`<span>${esc(dayShort.format(d))}</span>`);
  meta.push(`<span>${esc(x.from_name)} → ${esc(x.to_name)}</span>`);
  if (x.recurring_id) meta.push(`<span class="has-receipt" title="รายการประจำ">${icon("repeat")}</span>`);
  const sign = delta > 0 ? "+" : delta < 0 ? "−" : "";
  const label = `${d.getDate()} ${monthShort.format(d)} โอน ${x.from_name} ไป ${x.to_name} ${fmt(x.amount)} บาท ${x.note}`;
  return `<li><button type="button" class="tx-row is-transfer" data-transfer-id="${x.id}" aria-label="${esc(label)} — แก้ไข">
    <span class="tx-ico">${icon("swap")}</span>
    <span class="tx-main">
      <span class="tx-title">${esc(x.note || "โอนระหว่างบัญชี")}</span>
      <span class="tx-meta">${meta.join('<i class="sep"></i>')}</span>
    </span>
    <span class="tx-amt num${delta > 0 ? " in" : ""}">${sign}฿${fmt(x.amount)}</span>
  </button></li>`;
}

function renderRecent() {
  const recent = [...state.transactions]
    .sort((a, b) => (a.date === b.date ? b.id - a.id : a.date < b.date ? 1 : -1))
    .slice(0, 5);
  $("#recent-list").innerHTML = recent.length
    ? recent.map((t) => txRowHTML(t, true)).join("")
    : `<li class="empty-line">ยังไม่มีรายการใน${esc(monthName(state.month))}</li>`;
}

/** Filters that hide part of an account's entries (so a running balance would not add up). */
function filtersActive() {
  const f = state.filters;
  return Boolean(f.type || f.category || f.q.trim());
}

/**
 * The month's entries and transfers that pass the filters, oldest first, each with what it does to the balance
 * being shown: all accounts together (transfers 0) or the one account picked in the filter.
 */
function ledgerItems() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  const acct = f.account ? Number(f.account) : null;
  const has = (...texts) => texts.some((x) => String(x || "").toLowerCase().includes(q));
  const items = [];
  for (const t of state.transactions) {
    if ((f.type && t.type !== f.type) || (f.category && String(t.category_id) !== f.category)) continue;
    if (acct && t.account_id !== acct) continue;
    if (q && !has(t.note, t.category_name, t.account_name)) continue;
    items.push({ kind: "tx", date: t.date, id: t.id, delta: t.type === "income" ? t.amount : -t.amount, row: t });
  }
  if (!f.type && !f.category) {
    for (const x of state.transfers) {
      if (acct && x.from_account_id !== acct && x.to_account_id !== acct) continue;
      if (q && !has(x.note, x.from_name, x.to_name, "โอน")) continue;
      const delta = !acct ? 0 : x.to_account_id === acct ? x.amount : -x.amount;
      items.push({ kind: "transfer", date: x.date, id: x.id, delta, row: x });
    }
  }
  return items.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1)
    : a.kind !== b.kind ? (a.kind === "tx" ? -1 : 1) : a.id - b.id));
}

const sumItem = (label, value, cls = "") => `<dl class="sum-item"><dt>${label}</dt><dd class="num ${cls}">${value}</dd></dl>`;

function renderTxList() {
  const filtered = filtersActive();
  const rows = ledgerItems(); // oldest first, so the running balance adds up
  const { totals, cumulative_balance } = state.summary;
  const acct = state.filters.account ? (state.summary.accounts || []).find((a) => String(a.id) === state.filters.account) : null;

  const opening = acct ? acct.opening : cumulative_balance - totals.balance; // balance brought forward
  let running = opening;
  let sumIn = 0, sumOut = 0, moved = 0;
  const groups = [];
  for (const item of rows) {
    running = Math.round((running + item.delta) * 100) / 100;
    if (item.kind === "transfer") moved += item.delta;
    else if (item.delta > 0) sumIn += item.delta; else sumOut -= item.delta;
    let g = groups[groups.length - 1];
    if (!g || g.date !== item.date) { g = { date: item.date, rows: [], net: 0 }; groups.push(g); }
    g.rows.push(item);
    g.net += item.delta;
    g.end = running;
  }

  $("#tx-summary").innerHTML = filtered
    ? sumItem("แสดง", `${rows.length} รายการ`) + sumItem("รายรับ", baht(sumIn, { sign: true }), "in")
      + sumItem("รายจ่าย", baht(-sumOut)) + sumItem("สุทธิ", baht(sumIn - sumOut, { sign: true }), sumIn - sumOut < 0 ? "neg" : "")
    : sumItem("ยอดยกมา", baht(opening), opening < 0 ? "neg" : "") + sumItem("รายรับ", baht(sumIn, { sign: true }), "in")
      + sumItem("รายจ่าย", baht(-sumOut)) + (moved ? sumItem("โอนเข้า/ออก", baht(moved, { sign: true }), moved < 0 ? "neg" : "") : "")
      + sumItem("คงเหลือ", baht(running), running < 0 ? "neg" : "");

  const groupsEl = $("#tx-groups");
  const empty = $("#tx-empty");
  if (!rows.length) {
    groupsEl.innerHTML = "";
    empty.hidden = false;
    $("#tx-empty-text").textContent = filtered
      ? "ไม่พบรายการที่ตรงกับตัวกรอง ลองล้างช่องค้นหาหรือเลือก “ทุกหมวดหมู่”"
      : `ยังไม่มีรายการใน${monthName(state.month)} — เริ่มจดรายการแรกได้เลย`;
    $("#tx-empty-cta").hidden = filtered;
    $("#tx-clear-filters").hidden = !filtered;
    return;
  }
  empty.hidden = true;

  const today = isoDate(new Date());
  const y = new Date();
  y.setDate(y.getDate() - 1);
  const yesterday = isoDate(y);
  groupsEl.innerHTML = groups.reverse().map((g) => {
    const rel = g.date === today ? "วันนี้ · " : g.date === yesterday ? "เมื่อวาน · " : "";
    const right = filtered
      ? `<span class="day-bal num">${baht(g.net, { sign: true })}</span>`
      : `<span class="day-bal">คงเหลือ <b class="num${g.end < 0 ? " neg" : ""}">${baht(g.end)}</b></span>`;
    return `<section class="tx-group">
      <header class="tx-group-head"><h3>${rel}${esc(dayLong.format(parseISO(g.date)))}</h3>${right}</header>
      <ul class="tx-list">${[...g.rows].reverse().map((it) => (it.kind === "transfer"
        ? transferRowHTML(it.row, it.delta) : txRowHTML(it.row))).join("")}</ul>
    </section>`;
  }).join("");
  state.highlightId = null;
}

function renderNoteSuggestions() {
  const notes = [...new Set(state.transactions.map((t) => t.note).filter(Boolean))].slice(0, 40);
  $("#note-suggestions").innerHTML = notes.map((n) => `<option value="${esc(n)}">`).join("");
}

function renderCategoryFilter() {
  const sel = $("#f-category");
  const current = sel.value;
  const group = (type) => state.categories.filter((c) => c.type === type)
    .map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  sel.innerHTML = `<option value="">ทุกหมวดหมู่</option>
    <optgroup label="รายจ่าย">${group("expense")}</optgroup>
    <optgroup label="รายรับ">${group("income")}</optgroup>`;
  sel.value = state.categories.some((c) => String(c.id) === current) ? current : "";
  state.filters.category = sel.value;
}

function renderAccountFilter() {
  const sel = $("#f-account");
  const current = sel.value;
  sel.innerHTML = `<option value="">ทุกบัญชี</option>`
    + state.accounts.map((a) => `<option value="${a.id}">${esc(a.name)}${a.archived ? " (ปิดแล้ว)" : ""}</option>`).join("");
  sel.value = state.accounts.some((a) => String(a.id) === current) ? current : "";
  state.filters.account = sel.value;
  sel.closest(".select-wrap").hidden = state.accounts.length < 2;
}

/** The account pickers of the entry sheet: open accounts, plus `keep` (closed ones an old entry uses). */
function renderAccountOptions(keep = []) {
  const keepIds = [].concat(keep ?? []);
  const list = state.accounts.filter((a) => !a.archived || keepIds.includes(a.id));
  const html = list.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
  for (const sel of [form.elements.account, form.elements.to_account]) {
    const cur = Number(sel.value);
    sel.innerHTML = html;
    if (list.some((a) => a.id === cur)) sel.value = String(cur);
  }
  if (!list.some((a) => a.id === state.lastAccount)) state.lastAccount = list[0]?.id ?? null;
}

function clearFilters() {
  state.filters = { type: "", category: "", account: state.filters.account, q: "" };
  $('input[name="f-type"][value=""]').checked = true;
  $("#f-category").value = "";
  $("#f-q").value = "";
  renderTxList();
}

$("#main").addEventListener("click", (e) => {
  const row = e.target.closest(".tx-row");
  if (!row) return;
  if (row.dataset.transferId) openTransfer(Number(row.dataset.transferId));
  else if (row.dataset.id) openEntry(Number(row.dataset.id));
});
$("#f-account").addEventListener("change", (e) => { state.filters.account = e.target.value; renderTxList(); });
$$('input[name="f-type"]').forEach((r) => r.addEventListener("change", () => { state.filters.type = r.value; renderTxList(); }));
$("#f-category").addEventListener("change", (e) => { state.filters.category = e.target.value; renderTxList(); });
$("#f-q").addEventListener("input", (e) => { state.filters.q = e.target.value; renderTxList(); });
$("#tx-clear-filters").addEventListener("click", clearFilters);

/* ===================== entry sheet ===================== */
const entryDialog = $("#entry-dialog");
const form = $("#tx-form");
const currentType = () => form.elements.type.value;

function renderChips() {
  const type = currentType();
  if (type === "transfer") return;
  const cats = state.categories.filter((c) => c.type === type);
  let selected = state.lastCategory[type];
  if (!cats.some((c) => c.id === selected)) selected = cats[0]?.id ?? null;
  state.lastCategory[type] = selected;
  const box = $("#category-chips");
  if (!cats.length) {
    box.innerHTML = `<span class="field-hint">ยังไม่มีหมวด${TYPE_TH[type]} — เพิ่มได้ที่เมนู “หมวดหมู่”</span>`;
    return;
  }
  box.innerHTML = cats.map((c) => `<button type="button" class="chip" role="radio" style="--c:${esc(c.color)}"
      data-id="${c.id}" aria-checked="${c.id === selected}" tabindex="${c.id === selected ? 0 : -1}"><i></i>${esc(c.name)}</button>`).join("");
}

function updateFormMode() {
  const type = currentType();
  const isTransfer = type === "transfer";
  const editing = Boolean(state.editingId || state.editingTransferId);
  form.dataset.type = type;
  $("#submit-btn").textContent = editing ? "บันทึกการแก้ไข" : isTransfer ? "บันทึกการโอน" : `บันทึก${TYPE_TH[type]}`;
  $("#save-again").hidden = editing;
  $("#category-field").hidden = isTransfer;
  $("#to-account-field").hidden = !isTransfer;
  $("#account-label").textContent = isTransfer ? "จากบัญชี" : "บัญชี";
  $("#wht-field").hidden = type !== "income";
  $("#tax-code-field").hidden = isTransfer;
  $("#repeat-field").hidden = editing;
  $("#repeat-auto-wrap").hidden = !form.elements.repeat.value;
  // an entry stays an entry and a transfer stays a transfer while being edited
  for (const r of form.querySelectorAll('input[name="type"]')) {
    r.disabled = (state.editingId && r.value === "transfer") || (state.editingTransferId && r.value !== "transfer");
  }
  renderTaxCodeOptions();
  updateMoreSummary();
  updateBudgetHint();
}

/** The tax select: "as the category says", every code for this type, or "none". */
function renderTaxCodeOptions(value = form.elements.tax_code.value) {
  const type = currentType();
  if (type === "transfer") return;
  const codes = type === "income" ? TAX_CODES_INCOME : TAX_CODES_DEDUCTION;
  const cat = state.categories.find((c) => c.id === state.lastCategory[type]);
  const fromCat = cat?.tax_code && codes[cat.tax_code]
    ? codes[cat.tax_code].short || codes[cat.tax_code].label
    : type === "income" ? "ยังไม่ระบุ" : "ไม่ใช้ลดหย่อน";
  const sel = form.elements.tax_code;
  sel.innerHTML = `<option value="">ตามหมวด — ${esc(fromCat)}</option>`
    + Object.entries(codes).map(([k, v]) => `<option value="${k}">${esc(v.short || v.label)}</option>`).join("")
    + `<option value="none">${type === "income" ? "ไม่นับเป็นเงินได้ (เช่น เงินยืมคืน)" : "ไม่ใช้ลดหย่อน"}</option>`;
  sel.value = [...sel.options].some((o) => o.value === value) ? value : "";
  $("#tax-code-label").textContent = type === "income" ? "ประเภทเงินได้ (สำหรับคำนวณภาษี)" : "ใช้ลดหย่อนภาษี";
}

/** "· หัก ณ ที่จ่าย ฿1,500.00 · ทุกเดือน" next to the closed options. */
function updateMoreSummary() {
  const type = currentType();
  const parts = [];
  const { amount: wht } = readAmount(form.elements.wht.value);
  if (type === "income" && wht) parts.push(`หัก ณ ที่จ่าย ฿${fmt(wht)}`);
  const code = form.elements.tax_code.value;
  if (type !== "transfer" && code) parts.push(form.elements.tax_code.selectedOptions[0]?.textContent || "");
  const rep = form.elements.repeat;
  if (rep.value && !$("#repeat-field").hidden) parts.push(rep.selectedOptions[0].textContent);
  $("#more-opts-sum").textContent = parts.length ? "· " + parts.join(" · ") : "";
}

/* budget line under the category chips: "งบอาหาร พ.ย.: เหลือ ฿1,250.00 → หลังบันทึก ฿1,205.00" */
const monthExpenseCache = new Map(); // "YYYY-MM" -> Promise<by_category.expense>, for months not on screen
let budgetHintSeq = 0;

function monthExpenseTotals(month) {
  if (month === state.month && state.summary) return Promise.resolve(state.summary.by_category.expense);
  if (!monthExpenseCache.has(month)) {
    const req = rpc("month.get", { month }).then((s) => s.by_category.expense);
    req.catch(() => monthExpenseCache.delete(month));
    monthExpenseCache.set(month, req);
  }
  return monthExpenseCache.get(month);
}

async function updateBudgetHint() {
  const el = $("#budget-hint");
  const seq = ++budgetHintSeq;
  const cat = state.categories.find((c) => c.id === state.lastCategory.expense);
  const date = form.elements.date.value;
  if (currentType() !== "expense" || !cat?.budget || !/^\d{4}-\d{2}-\d{2}$/.test(date)) { el.hidden = true; return; }
  const month = date.slice(0, 7);
  let byCat;
  try {
    byCat = await monthExpenseTotals(month);
  } catch {
    if (seq === budgetHintSeq) el.hidden = true;
    return;
  }
  if (seq !== budgetHintSeq) return; // a newer update started meanwhile
  // when editing, the entry's original amount is already in its own month/category total
  const orig = state.editingId && state.transactions.find((t) => t.id === state.editingId);
  const minus = orig && orig.type === "expense" && orig.category_id === cat.id && orig.date.slice(0, 7) === month ? orig.amount : 0;
  const now = budgetStatus(cat.budget, budgetSpent(byCat, cat.id, minus));
  let html = `งบ${esc(cat.name)} ${esc(monthShort.format(parseISO(month + "-01")))}: `
    + (now.remaining < 0 ? `<span class="over">เกินงบ ${baht(-now.remaining)}</span>` : `เหลือ ${baht(now.remaining)}`);
  const { amount } = readAmount(form.elements.amount.value);
  if (amount) {
    const after = Math.round((now.remaining - amount) * 100) / 100;
    html += ` → หลังบันทึก <span class="${after < 0 ? "over" : ""}">${baht(after)}</span>`;
  }
  el.innerHTML = html;
  el.hidden = false;
}

function setDate(daysAgo) {
  const d = new Date();
  d.setDate(d.getDate() - daysAgo);
  form.elements.date.value = isoDate(d);
  updateBudgetHint();
}
form.elements.date.addEventListener("input", () => updateBudgetHint());

function showFormError(msg) {
  const el = $("#form-error");
  el.textContent = msg || "";
  el.hidden = !msg;
}

function resetAmountHint() {
  $("#amount-hint").textContent = AMOUNT_HINT;
  form.elements.amount.classList.remove("invalid");
}

function resetForm({ keepDate = true } = {}) {
  state.editingId = null;
  state.editingTransferId = null;
  $("#entry-title").textContent = "จดรายการ";
  $("#delete-btn").hidden = true;
  $("#edit-receipt-link").hidden = true;
  form.elements.amount.value = "";
  form.elements.note.value = "";
  form.elements.wht.value = "";
  form.elements.tax_code.value = "";
  form.elements.repeat.value = "";
  $("#repeat-auto").checked = true;
  $("#more-opts").open = false;
  renderAccountOptions();
  if (state.lastAccount) form.elements.account.value = String(state.lastAccount);
  if (currentType() === "transfer") form.elements.type.value = "expense";
  if (!keepDate || !form.elements.date.value) setDate(0);
  resetAmountHint();
  showFormError("");
  updateFormMode();
  $$(".tx-row.selected").forEach((r) => r.classList.remove("selected"));
}

function startEdit(id) {
  const t = state.transactions.find((x) => x.id === id);
  if (!t) return false;
  state.editingId = id;
  form.elements.type.value = t.type;
  state.lastCategory[t.type] = t.category_id;
  renderChips();
  form.elements.amount.value = t.amount.toFixed(2);
  form.elements.date.value = t.date;
  form.elements.note.value = t.note;
  renderAccountOptions(t.account_id);
  form.elements.account.value = String(t.account_id);
  form.elements.wht.value = t.wht ? t.wht.toFixed(2) : "";
  renderTaxCodeOptions(t.tax_code || "");
  $("#more-opts").open = Boolean(t.wht || t.tax_code);
  $("#entry-title").textContent = "แก้ไขรายการ";
  $("#delete-btn").hidden = false;
  const link = $("#edit-receipt-link");
  link.hidden = !t.receipt_id;
  if (t.receipt_id) link.href = receiptFileUrl(t.receipt_id);
  resetAmountHint();
  showFormError("");
  updateFormMode();
  $$(".tx-row").forEach((r) => r.classList.toggle("selected", Number(r.dataset.id) === id));
  return true;
}

function startEditTransfer(id) {
  const x = state.transfers.find((t) => t.id === id);
  if (!x) return false;
  resetForm();
  state.editingTransferId = id;
  form.elements.type.value = "transfer";
  renderAccountOptions([x.from_account_id, x.to_account_id]); // both, even if one of them is closed now
  form.elements.account.value = String(x.from_account_id);
  form.elements.to_account.value = String(x.to_account_id);
  form.elements.amount.value = x.amount.toFixed(2);
  form.elements.date.value = x.date;
  form.elements.note.value = x.note;
  $("#entry-title").textContent = "แก้ไขการโอน";
  $("#delete-btn").hidden = false;
  updateFormMode();
  return true;
}

function openEntry(id = null, { type } = {}) {
  if (id === null) {
    resetForm();
    if (type) {
      form.elements.type.value = type;
      if (type === "transfer") pickTransferDefaults();
      renderChips();
      updateFormMode();
    }
  } else if (!startEdit(id)) return;
  if (!entryDialog.open) entryDialog.showModal();
  form.elements.amount.focus();
  if (id !== null) form.elements.amount.select();
}

function openTransfer(id) {
  if (!startEditTransfer(id)) return;
  if (!entryDialog.open) entryDialog.showModal();
  form.elements.amount.focus();
  form.elements.amount.select();
}

/** A new transfer starts from the last account used and goes to a different one. */
function pickTransferDefaults() {
  const open = openAccounts();
  const from = Number(form.elements.account.value);
  if (Number(form.elements.to_account.value) === from || !form.elements.to_account.value) {
    const other = open.find((a) => a.id !== from);
    if (other) form.elements.to_account.value = String(other.id);
  }
}

entryDialog.addEventListener("close", () => resetForm());
$("#entry-close").addEventListener("click", () => entryDialog.close());

form.addEventListener("change", (e) => {
  if (e.target.name === "type") {
    if (e.target.value === "transfer") {
      if (openAccounts().length < 2) toast("เพิ่มบัญชีที่สองก่อน (เมนู “บัญชีและเป้าหมาย”) จึงจะโอนระหว่างบัญชีได้", true);
      pickTransferDefaults();
    }
    form.elements.tax_code.value = "";
    renderChips();
    updateFormMode();
  }
  if (e.target.name === "repeat") { $("#repeat-auto-wrap").hidden = !e.target.value; updateMoreSummary(); }
  if (e.target.name === "tax_code") updateMoreSummary();
  if (e.target.name === "account") {
    state.lastAccount = Number(e.target.value);
    if (currentType() === "transfer") pickTransferDefaults();
  }
});
form.elements.wht.addEventListener("input", () => updateMoreSummary());
form.addEventListener("click", (e) => {
  const b = e.target.closest("[data-wht-rate]");
  if (!b) return;
  // the amount is what arrived after withholding, so r% of the gross is amount × r / (100 − r)
  const net = evalAmount(form.elements.amount.value);
  if (!(net > 0)) { showFormError("ใส่จำนวนเงินที่ได้รับก่อน"); return; }
  const r = Number(b.dataset.whtRate);
  form.elements.wht.value = (Math.round((net * r / (100 - r)) * 100) / 100).toFixed(2);
  $("#wht-hint").textContent = `${r}% ของ ฿${fmt(net + Number(form.elements.wht.value))} (ก่อนหัก)`;
  updateMoreSummary();
});

form.elements.amount.addEventListener("input", () => {
  const raw = form.elements.amount.value;
  const v = evalAmount(raw);
  const hint = $("#amount-hint");
  const isFormula = /\d[+\-]\d/.test(raw.replace(/[,\s]/g, ""));
  form.elements.amount.classList.toggle("invalid", raw.trim() !== "" && Number.isNaN(v));
  if (isFormula) hint.textContent = Number.isNaN(v) ? "สูตรไม่ถูกต้อง" : `รวม = ${fmt(v)} บาท`;
  else hint.textContent = AMOUNT_HINT;
  updateBudgetHint();
});

$("#category-chips").addEventListener("click", (e) => {
  const chip = e.target.closest(".chip");
  if (!chip) return;
  state.lastCategory[currentType()] = Number(chip.dataset.id);
  $$("#category-chips .chip").forEach((c) => {
    const on = c === chip;
    c.setAttribute("aria-checked", on);
    c.tabIndex = on ? 0 : -1;
  });
  renderTaxCodeOptions();
  updateMoreSummary();
  updateBudgetHint();
});
$("#category-chips").addEventListener("keydown", (e) => {
  if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
  const chips = $$("#category-chips .chip");
  const i = chips.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  const next = chips[(i + (e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : -1) + chips.length) % chips.length];
  next.focus();
  next.click();
});

$$("[data-days-ago]").forEach((b) => b.addEventListener("click", () => setDate(Number(b.dataset.daysAgo))));

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const type = currentType();
  const isTransfer = type === "transfer";
  const editing = isTransfer ? state.editingTransferId : state.editingId;
  const again = !editing && e.submitter?.value === "again";
  const amount = evalAmount(form.elements.amount.value);
  const category_id = state.lastCategory[type];
  const account_id = Number(form.elements.account.value) || null;
  const to_account_id = Number(form.elements.to_account.value) || null;
  const date = form.elements.date.value;
  if (!(amount > 0)) {
    showFormError("ใส่จำนวนเงินที่มากกว่า 0");
    form.elements.amount.classList.add("invalid");
    form.elements.amount.focus();
    return;
  }
  if (!isTransfer && !category_id) { showFormError("เลือกหมวดหมู่ก่อนบันทึก"); return; }
  if (isTransfer && (!account_id || !to_account_id || account_id === to_account_id)) {
    showFormError("เลือกบัญชีต้นทางและปลายทางที่ต่างกัน");
    return;
  }
  if (!date) { showFormError("เลือกวันที่"); form.elements.date.focus(); return; }
  const wht = readAmount(form.elements.wht.value);
  if (type === "income" && !wht.valid) { showFormError("ภาษีหัก ณ ที่จ่ายต้องเป็นจำนวนเงิน หรือเว้นว่าง"); return; }
  showFormError("");

  const note = form.elements.note.value;
  const payload = isTransfer
    ? { from_account_id: account_id, to_account_id, amount: amount.toFixed(2), date, note }
    : { type, amount: amount.toFixed(2), category_id, date, note, account_id, tax_code: form.elements.tax_code.value,
        ...(type === "income" ? { wht: wht.amount ? wht.amount.toFixed(2) : "" } : {}) };
  const repeat = !editing && form.elements.repeat.value;
  const buttons = $$('#tx-form [type="submit"]');
  buttons.forEach((b) => { b.disabled = true; });
  try {
    const kind = isTransfer ? "transfers" : "transactions";
    const saved = editing
      ? await rpc(`${kind}.update`, { id: editing, ...payload })
      : await rpc(`${kind}.create`, payload);
    let repeatNote = "";
    if (repeat) {
      try {
        await rpc("recurring.create", {
          type, amount: amount.toFixed(2), note, freq: repeat, start_date: date, auto: $("#repeat-auto").checked,
          account_id, ...(isTransfer ? { to_account_id, link_transfer_id: saved.id } : { category_id, link_transaction_id: saved.id }),
        });
        repeatNote = " · ตั้งเป็นรายการประจำแล้ว";
      } catch (err) {
        toast(`บันทึกแล้ว แต่ตั้งรายการประจำไม่สำเร็จ: ${err.message}`, true);
      }
    }
    state.lastAccount = account_id;
    const otherMonth = saved.date.slice(0, 7) !== state.month;
    toast((editing ? "บันทึกการแก้ไขแล้ว" : `บันทึก${TYPE_TH[type]} ฿${fmt(amount)} แล้ว`)
      + (otherMonth ? ` (อยู่ใน${monthName(saved.date.slice(0, 7))})` : "") + repeatNote);
    if (!isTransfer) state.highlightId = saved.id;
    if (again) {
      resetForm();
      if (isTransfer) { form.elements.type.value = "transfer"; pickTransferDefaults(); updateFormMode(); }
      form.elements.amount.focus();
    } else {
      entryDialog.close();
    }
    await refreshAfterChange();
    if (repeat && typeof refreshRecurring === "function") refreshRecurring();
  } catch (err) {
    showFormError(err.message);
  } finally {
    buttons.forEach((b) => { b.disabled = false; });
  }
});

$("#delete-btn").addEventListener("click", async () => {
  if (state.editingTransferId) {
    const x = state.transfers.find((t) => t.id === state.editingTransferId);
    if (!x || !confirm(`ลบการโอน ${fmt(x.amount)} บาท จาก ${x.from_name} ไป ${x.to_name} วันที่ ${x.date} ?`)) return;
    try {
      await rpc("transfers.delete", { id: x.id });
      toast("ลบการโอนแล้ว");
      entryDialog.close();
      await refreshAfterChange();
    } catch (err) {
      toast(err.message, true);
    }
    return;
  }
  const t = state.transactions.find((x) => x.id === state.editingId);
  if (!t) return;
  const extra = t.receipt_id ? "\nรูปใบเสร็จที่แนบไว้จะถูกลบด้วย" : "";
  if (!confirm(`ลบรายการ “${t.note || t.category_name}” ${fmt(t.amount)} บาท วันที่ ${t.date} ?${extra}`)) return;
  try {
    await rpc("transactions.delete", { id: t.id });
    toast("ลบรายการแล้ว");
    entryDialog.close();
    await refreshAfterChange();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ===================== month navigation ===================== */
function goMonth(m) {
  if (!/^\d{4}-\d{2}$/.test(m) || m === state.month) return;
  state.month = m;
  loadMonth();
}
$("#prev-month").addEventListener("click", () => goMonth(shiftMonth(state.month, -1)));
$("#next-month").addEventListener("click", () => goMonth(shiftMonth(state.month, 1)));
$("#this-month").addEventListener("click", () => goMonth(thisMonth()));
$("#month-input").addEventListener("change", (e) => goMonth(e.target.value));
$(".month-label").addEventListener("click", () => { try { $("#month-input").showPicker(); } catch { /* older browsers */ } });

window.addEventListener("hashchange", () => {
  const h = readHash();
  if (h.view !== state.view) setView(h.view);
  goMonth(h.month);
  if (h.openNew) { writeHash(); openEntry(); }
});

/* ===================== charts ===================== */
function replaceChart(key, canvas, config) {
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  Chart.defaults.font.size = 12;
  Chart.defaults.color = cssVar("--color-text-subtle");
  Chart.defaults.borderColor = cssVar("--color-border");
  state.charts[key]?.destroy();
  state.charts[key] = new Chart(canvas, config);
}
const moneyTick = (v) => (Math.abs(v) >= 1000 ? money0.format(v / 1000) + "k" : money0.format(v));
const tooltipStyle = () => ({
  backgroundColor: cssVar("--color-inverse"), titleColor: cssVar("--color-inverse-text"), bodyColor: cssVar("--color-inverse-text"),
  padding: 10, cornerRadius: 8, boxPadding: 4,
});
const barScales = () => ({
  x: { grid: { display: false }, border: { display: false }, ticks: { maxRotation: 0, autoSkipPadding: 8 } },
  y: { beginAtZero: true, border: { display: false }, grid: { color: cssVar("--color-border") }, ticks: { callback: moneyTick, maxTicksLimit: 5 } },
});

const BREAKDOWN_TOP = 5; // categories shown before "ดูอีก N หมวด"

function renderBreakdown(el, items) {
  const total = items.reduce((s, x) => s + x.total, 0);
  el.classList.remove("expanded");
  if (!items.length) { el.innerHTML = `<li class="b-empty">ไม่มีรายการ</li>`; return; }
  // fold only when it hides at least two rows: "ดูอีก 1 หมวด" would take as much room as the row itself
  const fold = items.length > BREAKDOWN_TOP + 1;
  el.innerHTML = items.map((x, i) => {
    const pct = total ? (x.total / total) * 100 : 0;
    return `<li style="--c:${esc(x.color)}"${fold && i >= BREAKDOWN_TOP ? ' class="b-more"' : ""}>
      <span class="b-name"><i></i><span>${esc(x.name)}</span></span>
      <span class="b-val num">${baht(x.total)}<span class="b-pct">${pct.toFixed(0)}%</span></span>
      <span class="b-track"><span style="width:${pct.toFixed(1)}%"></span></span>
    </li>`;
  }).join("") + (fold
    ? `<li class="b-toggle"><button type="button" class="btn btn-sm btn-ghost" aria-expanded="false" data-more="${items.length - BREAKDOWN_TOP}">ดูอีก ${items.length - BREAKDOWN_TOP} หมวด</button></li>`
    : "");
}

document.addEventListener("click", (e) => {
  const btn = e.target.closest(".b-toggle button");
  if (!btn) return;
  const list = btn.closest(".bars");
  const open = list.classList.toggle("expanded");
  btn.setAttribute("aria-expanded", String(open));
  btn.textContent = open ? "ย่อรายการ" : `ดูอีก ${btn.dataset.more} หมวด`;
});

function renderCategoryCard() {
  const items = state.summary.by_category[state.catType];
  renderBreakdown($("#cat-breakdown"), items);
  const total = items.reduce((s, x) => s + x.total, 0);
  $("#donut-label").textContent = `${TYPE_TH[state.catType]}รวม`;
  $("#donut-total").textContent = baht(total);
  replaceChart("cat", $("#chart-categories"), {
    type: "doughnut",
    data: items.length
      ? { labels: items.map((x) => x.name), datasets: [{ data: items.map((x) => x.total), backgroundColor: items.map((x) => x.color), borderColor: cssVar("--color-surface"), borderWidth: 3, hoverOffset: 4 }] }
      : { labels: ["ยังไม่มีรายการ"], datasets: [{ data: [1], backgroundColor: [cssVar("--color-surface-3")], borderWidth: 0 }] },
    options: {
      maintainAspectRatio: false, cutout: "74%",
      plugins: {
        legend: { display: false },
        tooltip: { ...tooltipStyle(), enabled: items.length > 0, callbacks: { label: (c) => ` ${c.label}: ${fmt(c.parsed)} บาท` } },
      },
    },
  });
}

function renderDailyChart() {
  const s = state.summary;
  const spentDays = s.daily.filter((d) => d.expense > 0).length;
  $("#daily-meta").textContent = spentDays ? `เฉลี่ย ฿${fmt(s.totals.expense / s.daily.length)} ต่อวัน` : "";
  replaceChart("daily", $("#chart-daily"), {
    type: "bar",
    data: {
      labels: s.daily.map((d) => d.day),
      datasets: [{ label: "รายจ่าย", data: s.daily.map((d) => d.expense), backgroundColor: cssVar("--color-primary"), borderRadius: 4, maxBarThickness: 18 }],
    },
    options: {
      maintainAspectRatio: false,
      scales: barScales(),
      plugins: {
        legend: { display: false },
        tooltip: { ...tooltipStyle(), callbacks: { title: (c) => `วันที่ ${c[0].label}`, label: (c) => ` รายจ่าย ${fmt(c.parsed.y)} บาท` } },
      },
    },
  });
}

function renderOverviewCharts() {
  renderCategoryCard();
  renderDailyChart();
}

$$('input[name="cat-type"]').forEach((r) => r.addEventListener("change", () => {
  state.catType = r.value;
  if (state.summary) renderCategoryCard();
}));

/* ===================== year ===================== */
const statCard = (ico, icoCls, label, value, valueCls = "") => `<article class="card stat">
    <span class="stat-icon ${icoCls}">${icon(ico)}</span>
    <p class="stat-label">${label}</p>
    <p class="stat-value num ${valueCls}">${value}</p>
  </article>`;

function renderYearView() {
  const y = state.yearly;
  const beYear = yearFmt.format(new Date(y.year, 0, 1));
  $("#view-title").textContent = `รายงานปี ${beYear}`;
  $("#year-caption").textContent = `รายรับ–รายจ่ายรายเดือน ${beYear}`;
  const t = y.totals;
  $("#year-totals").innerHTML = statCard("in", "in", "รายรับทั้งปี", baht(t.income), "in")
    + statCard("out", "out", "รายจ่ายทั้งปี", baht(t.expense))
    + statCard("wallet", "bal", "เหลือทั้งปี", baht(t.balance), t.balance < 0 ? "neg" : "");
  renderBreakdown($("#year-top"), y.top_expense_categories);

  replaceChart("year", $("#chart-year"), {
    type: "bar",
    data: {
      labels: y.months.map((m) => monthShort.format(parseISO(m.month + "-01"))),
      datasets: [
        { label: "รายรับ", data: y.months.map((m) => m.income), backgroundColor: cssVar("--color-income"), borderRadius: 4, maxBarThickness: 22 },
        { label: "รายจ่าย", data: y.months.map((m) => m.expense), backgroundColor: cssVar("--color-expense"), borderRadius: 4, maxBarThickness: 22 },
      ],
    },
    options: {
      maintainAspectRatio: false,
      onClick: (_e, els) => {
        if (!els.length) return;
        goMonth(y.months[els[0].index].month);
        setView("overview");
      },
      onHover: (e, els) => { e.native.target.style.cursor = els.length ? "pointer" : "default"; },
      scales: barScales(),
      plugins: {
        legend: { position: "bottom", labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true, pointStyle: "rectRounded" } },
        tooltip: { ...tooltipStyle(), callbacks: { label: (c) => ` ${c.dataset.label}: ${fmt(c.parsed.y)} บาท` } },
      },
    },
  });
}

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (state.view === "overview" && state.summary) renderOverviewCharts();
  if (state.view === "year" && state.yearly) renderYearView();
});

/* ===================== shell: nav, menu, dialogs ===================== */
const moreBtn = $("#more-btn");
const moreMenu = $("#more-menu");
function closeMenu() {
  moreMenu.hidden = true;
  moreBtn.setAttribute("aria-expanded", "false");
}
moreBtn.addEventListener("click", () => {
  const open = moreMenu.hidden;
  moreMenu.hidden = !open;
  moreBtn.setAttribute("aria-expanded", String(open));
  if (open) moreMenu.querySelector("button").focus();
});
moreMenu.addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeMenu(); moreBtn.focus(); }
});

const catDialog = $("#categories-dialog");
const dataDialog = $("#data-dialog");
function openPanel(name) {
  if (name === "categories") {
    renderCategoryDialog();
    catDialog.showModal();
  } else if (name === "recurring") {
    openRecurringDialog();
  } else if (name === "data") {
    $("#import-result").textContent = "";
    $("#export-result").textContent = "";
    dataDialog.showModal();
    showAccount();
  }
}

/** "Signed in as …" in the import/export dialog; a convenience, the dialog works without it. */
async function showAccount() {
  try {
    $("#account-email").textContent = (await rpc("info")).email || "—";
  } catch { /* ignore */ }
}

document.addEventListener("click", (e) => {
  if (!moreMenu.hidden && !e.target.closest(".menu-wrap")) closeMenu();
  const viewBtn = e.target.closest("[data-view]");
  if (viewBtn) { closeMenu(); setView(viewBtn.dataset.view, { focus: true }); return; }
  if (e.target.closest("[data-open-entry]")) { openEntry(); return; }
  if (e.target.closest("[data-open-transfer]")) { openEntry(null, { type: "transfer" }); return; }
  const closer = e.target.closest("[data-close]");
  if (closer) { closer.closest("dialog")?.close(); return; }
  const panel = e.target.closest("[data-open]");
  if (panel) { closeMenu(); openPanel(panel.dataset.open); }
});

// tap on the dimmed backdrop closes a sheet (only when the press also started there)
$$("dialog.sheet").forEach((d) => {
  let downOnBackdrop = false;
  d.addEventListener("pointerdown", (e) => { downOnBackdrop = e.target === d; });
  d.addEventListener("click", (e) => { if (downOnBackdrop && e.target === d) d.close(); downOnBackdrop = false; });
});

// iOS Safari leaves position:fixed elements on the layout viewport when the keyboard opens,
// so a bottom sheet ends up behind the keyboard, below the visible area. Expose how much of the
// layout viewport is hidden under the keyboard (and the visible height) so the CSS can lift the
// sheet back into view. Stays 0 on desktop and on Android, where the keyboard resizes the page.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  const syncViewport = () => {
    root.setProperty("--kb-inset", `${Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop))}px`);
    root.setProperty("--vv-height", `${Math.round(vv.height)}px`);
  };
  vv.addEventListener("resize", syncViewport);
  vv.addEventListener("scroll", syncViewport);
  syncViewport();
}

// "N" opens a new entry from anywhere (KeyN also matches the Thai layout)
document.addEventListener("keydown", (e) => {
  if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return;
  if ($("dialog[open]") || e.target.closest?.("input, select, textarea, [contenteditable]")) return;
  if (e.code === "KeyN" || e.key === "+") { e.preventDefault(); openEntry(); }
});

const topbar = $(".topbar");
window.addEventListener("scroll", () => topbar.classList.toggle("scrolled", window.scrollY > 4), { passive: true });

/* ===================== categories dialog ===================== */
function renderCategoryDialog() {
  for (const type of ["expense", "income"]) {
    $(`#cat-list-${type}`).innerHTML = state.categories.filter((c) => c.type === type).map((c) => `
      <li class="cat-row" data-id="${c.id}">
        <input type="color" value="${esc(c.color)}" aria-label="สีของ ${esc(c.name)}">
        <input type="text" value="${esc(c.name)}" maxlength="50" aria-label="ชื่อหมวดหมู่">
        ${type === "expense" ? `<span class="budget-input-wrap"><span aria-hidden="true">฿</span><input class="budget-input num" inputmode="decimal"
          value="${c.budget ? fmt(c.budget) : ""}" placeholder="งบ/เดือน" aria-label="งบประมาณต่อเดือนของ ${esc(c.name)}"></span>` : ""}
        <span class="count">${c.tx_count} รายการ</span>
        <button type="button" class="icon-btn" data-action="delete" aria-label="ลบหมวด ${esc(c.name)}">${icon("trash")}</button>
        ${categoryTaxSelect(c)}
      </li>`).join("");
  }
}

function categoryTaxSelect(c) {
  const codes = c.type === "income" ? TAX_CODES_INCOME : TAX_CODES_DEDUCTION;
  const none = c.type === "income" ? "ภาษี: ยังไม่ระบุประเภทเงินได้" : "ภาษี: ไม่ใช้ลดหย่อน";
  return `<select class="input tax-select" aria-label="ภาษีของหมวด ${esc(c.name)}">
    <option value="">${none}</option>
    ${Object.entries(codes).map(([k, v]) => `<option value="${k}"${c.tax_code === k ? " selected" : ""}>${esc(v.short || v.label)}</option>`).join("")}
  </select>`;
}

async function saveCategoryRow(row) {
  const id = Number(row.dataset.id);
  const cat = state.categories.find((c) => c.id === id);
  const name = row.querySelector('input[type="text"]').value.trim();
  const color = row.querySelector('input[type="color"]').value;
  const budgetInput = row.querySelector(".budget-input");
  if (!cat) return;
  if (!name) { row.querySelector('input[type="text"]').value = cat.name; return; }
  const json = { name, color };
  const taxSel = row.querySelector(".tax-select");
  if (taxSel && taxSel.value !== (cat.tax_code || "")) json.tax_code = taxSel.value;
  if (budgetInput) {
    const { amount, valid } = readAmount(budgetInput.value);
    if (!valid) {
      toast("งบประมาณต้องเป็นจำนวนเงินมากกว่า 0 หรือเว้นว่างไว้", true);
      budgetInput.value = cat.budget ? fmt(cat.budget) : "";
      return;
    }
    if (amount !== (cat.budget ?? null)) json.budget = amount === null ? null : amount.toFixed(2);
  }
  if (name === cat.name && color.toLowerCase() === cat.color.toLowerCase() && !("budget" in json) && !("tax_code" in json)) {
    if (budgetInput) budgetInput.value = cat.budget ? fmt(cat.budget) : ""; // tidy "45+60" → 105.00
    return;
  }
  try {
    await rpc("categories.update", { id, ...json });
    toast("บันทึกหมวดหมู่แล้ว");
    await loadCategories();
    await loadMonth();
  } catch (err) {
    toast(err.message, true);
    renderCategoryDialog();
  }
}

catDialog.addEventListener("change", (e) => {
  const row = e.target.closest(".cat-row");
  if (row) saveCategoryRow(row);
});
catDialog.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches('.cat-row input[type="text"], .cat-row .budget-input')) { e.preventDefault(); e.target.blur(); }
});
catDialog.addEventListener("click", async (e) => {
  const btn = e.target.closest('[data-action="delete"]');
  if (!btn) return;
  const id = Number(btn.closest(".cat-row").dataset.id);
  const cat = state.categories.find((c) => c.id === id);
  const sameType = state.categories.filter((c) => c.type === cat.type && c.id !== id);
  if (!sameType.length) { toast(`ต้องมีหมวด${TYPE_TH[cat.type]}อย่างน้อย 1 หมวด`, true); return; }
  let moveTo = null;
  if (cat.tx_count > 0) {
    moveTo = await askMoveTarget(cat, sameType);
    if (moveTo === null) return;
  } else if (!confirm(`ลบหมวด “${cat.name}” ?`)) {
    return;
  }
  try {
    await rpc("categories.delete", { id, move_to: moveTo });
    toast(`ลบหมวด “${cat.name}” แล้ว`);
    await loadCategories();
    await loadMonth();
  } catch (err) {
    toast(err.message, true);
  }
});

function askMoveTarget(cat, options) {
  const dlg = $("#cat-delete-dialog");
  $("#cat-del-text").textContent = `หมวด “${cat.name}” มี ${cat.tx_count} รายการ เลือกหมวดที่จะย้ายรายการเหล่านี้ไปก่อนลบ`;
  const sel = $("#cat-del-target");
  sel.innerHTML = options.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  const other = options.find((c) => c.name === "อื่นๆ");
  if (other) sel.value = other.id;
  dlg.returnValue = "";
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "confirm" ? Number(sel.value) : null), { once: true });
  });
}

$("#cat-add-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#cat-new-name").value.trim();
  if (!name) return;
  const type = $("#cat-new-type").value;
  try {
    const created = await rpc("categories.create", { name, type, color: $("#cat-new-color").value });
    $("#cat-new-name").value = "";
    toast(`เพิ่มหมวด “${created.name}” แล้ว`);
    await loadCategories();
    $("#cat-new-name").focus();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ===================== import / export dialog ===================== */
$("#export-month").addEventListener("click", () => {
  if (!state.transactions.length) { toast("เดือนนี้ยังไม่มีรายการ"); return; }
  downloadText(`income-expense-${state.month}.csv`, toCsv(state.transactions));
});

$("#export-all").addEventListener("click", async () => {
  const out = $("#export-result");
  out.textContent = "กำลังเตรียมไฟล์…";
  try {
    const all = await rpc("transactions.list", {});
    downloadText("income-expense-all.csv", toCsv(all));
    out.textContent = `ดาวน์โหลด ${all.length} รายการแล้ว`;
  } catch (err) {
    out.textContent = err.message;
  }
});

const IMPORT_BATCH = 1000;
$("#import-file").addEventListener("change", async (e) => {
  const file = e.target.files[0];
  e.target.value = "";
  if (!file) return;
  const out = $("#import-result");
  out.textContent = "กำลังนำเข้า…";
  try {
    const { rows, errors } = csvToRows(decodeCsvBytes(await file.arrayBuffer()));
    let imported = 0, skipped = 0;
    for (let i = 0; i < rows.length; i += IMPORT_BATCH) {
      const r = await rpc("transactions.import", { rows: rows.slice(i, i + IMPORT_BATCH) });
      imported += r.imported;
      skipped += r.skipped_duplicates;
      errors.push(...r.errors);
      if (rows.length > IMPORT_BATCH) out.textContent = `กำลังนำเข้า… ${Math.min(i + IMPORT_BATCH, rows.length)}/${rows.length}`;
    }
    let msg = `นำเข้า ${imported} รายการ`;
    if (skipped) msg += `, ข้าม ${skipped} รายการที่มีอยู่แล้ว`;
    if (errors.length) msg += `\nมี ${errors.length} บรรทัดที่อ่านไม่ได้:\n` + errors.slice(0, 20).join("\n");
    out.textContent = msg;
    await loadCategories();
    await loadMonth();
  } catch (err) {
    out.textContent = err.message;
  }
});

/* ===================== start ===================== */
// runs after every script of the page has loaded (accounts.js, recurring.js and tax.js add to this one)
document.addEventListener("DOMContentLoaded", async function init() {
  setDate(0);
  updateFormMode();
  setView(state.view);
  try {
    await Promise.all([loadCategories(), loadAccounts()]);
  } catch (e) {
    toast(e.message, true);
  }
  await runRecurring(); // posts what is due before the month is shown
  await loadMonth();
  if (state.openNew) openEntry();
});
