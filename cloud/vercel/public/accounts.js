"use strict";
/* Accounts & goals view: every account's balance, transfers, savings goals and upcoming recurring entries.
   Runs on the ledger page after app.js (uses its state, rpc() and helpers). */

const KIND_TH = { cash: "เงินสด", bank: "บัญชีธนาคาร", savings: "บัญชีเงินออม", credit: "บัตรเครดิต", ewallet: "e-Wallet", investment: "การลงทุน", other: "อื่นๆ" };
const KIND_ICON = { cash: "wallet", bank: "bank", savings: "target", credit: "file", ewallet: "wallet", investment: "chart", other: "wallet" };
const FREQ_TH = { weekly: "สัปดาห์", monthly: "เดือน", yearly: "ปี" };
const acctView = { goals: [], recurring: [] };
const dateShort = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "2-digit" });

async function loadAccountsView() {
  try {
    const [accounts, goals, recurring] = await Promise.all([rpc("accounts.list"), rpc("goals.list"), rpc("recurring.list")]);
    state.accounts = accounts;
    acctView.goals = goals;
    acctView.recurring = recurring;
    renderAccountOptions();
    renderAccountFilter();
    renderAccountsView();
  } catch (e) {
    toast(e.message, true);
  }
}

/** "every month" / "every 2 weeks" */
function everyText(r) {
  return `ทุก${r.every > 1 ? ` ${r.every} ` : ""}${FREQ_TH[r.freq]}`;
}

function accountRowHTML(a) {
  return `<li><button type="button" class="acct-row" data-account-id="${a.id}" style="--c:${esc(a.color)}" aria-label="${esc(a.name)} ยอด ${fmt(a.balance)} บาท — แก้ไข">
    <span class="acct-ico">${icon(KIND_ICON[a.kind] || "wallet")}</span>
    <span class="tx-main">
      <span class="tx-title">${esc(a.name)}</span>
      <span class="tx-meta"><span>${KIND_TH[a.kind] || ""}</span><i class="sep"></i><span>${a.tx_count} รายการ</span></span>
    </span>
    <span class="tx-amt num${a.balance < 0 ? " neg" : ""}">${baht(a.balance)}</span>
  </button></li>`;
}

/** Months from today to the deadline, at least 1 (part of a month counts as a month). */
function monthsUntil(iso) {
  const days = (parseISO(iso) - parseISO(isoDate(new Date()))) / 86400000;
  return Math.max(1, Math.ceil(days / 30.44));
}

function goalHTML(g) {
  const pct = g.target ? Math.min(100, Math.round((g.progress / g.target) * 100)) : 0;
  const left = Math.max(0, Math.round((g.target - g.progress) * 100) / 100);
  let plan = "";
  if (left <= 0) plan = "ครบเป้าแล้ว";
  else if (g.deadline) {
    const past = g.deadline < isoDate(new Date());
    plan = past ? `เลยกำหนด ${dateShort.format(parseISO(g.deadline))} — ยังขาด ${baht(left)}`
      : `ภายใน ${dateShort.format(parseISO(g.deadline))} · ต้องเก็บเดือนละ ${baht(Math.ceil(left / monthsUntil(g.deadline)))}`;
  } else plan = `ยังขาด ${baht(left)}`;
  return `<li class="goal-row${g.archived ? " archived" : ""}" style="--c:${esc(g.color)}" data-goal-id="${g.id}">
    <div class="goal-top">
      <span class="goal-name">${icon("target")}${esc(g.name)}</span>
      <span class="goal-amt num">${baht(g.progress)} / ${baht(g.target)}</span>
    </div>
    <div class="meter" role="meter" aria-label="ความคืบหน้า ${esc(g.name)}" aria-valuemin="0" aria-valuemax="100"
         aria-valuenow="${pct}" aria-valuetext="${pct}% — ${esc(plan)}"><span class="meter-fill" style="width:${pct}%"></span></div>
    <div class="goal-foot">
      <span>${pct}% · ${esc(plan)}${g.account_name ? ` · นับจากบัญชี ${esc(g.account_name)}` : ""}</span>
      <span class="goal-actions">
        ${g.account_id ? "" : `<button type="button" class="btn btn-sm btn-secondary" data-goal-act="add">เพิ่มเงิน</button>`}
        <button type="button" class="btn btn-sm btn-ghost" data-goal-act="edit">แก้ไข</button>
      </span>
    </div>
  </li>`;
}

function renderAccountsView() {
  const open = state.accounts.filter((a) => !a.archived);
  const closed = state.accounts.filter((a) => a.archived);
  const total = state.accounts.reduce((s, a) => s + a.balance, 0);
  const assets = state.accounts.filter((a) => a.balance > 0).reduce((s, a) => s + a.balance, 0);
  const debts = state.accounts.filter((a) => a.balance < 0).reduce((s, a) => s - a.balance, 0);
  const nw = $("#networth");
  nw.textContent = baht(total);
  nw.classList.toggle("neg", total < 0);
  $("#networth-note").textContent = debts > 0 ? `มี ${baht(assets)} · ค้างจ่าย ${baht(debts)}` : `${open.length} บัญชี`;
  $("#acct-list").innerHTML = open.map(accountRowHTML).join("");
  $("#acct-closed-wrap").hidden = closed.length === 0;
  $("#acct-closed").innerHTML = closed.map(accountRowHTML).join("");

  $("#goal-list").innerHTML = acctView.goals.map(goalHTML).join("");
  $("#goal-empty").hidden = acctView.goals.length > 0;

  const upcoming = acctView.recurring.filter((r) => r.active && !r.finished).slice(0, 6);
  $("#rec-mini").innerHTML = upcoming.length ? upcoming.map((r) => `<li class="rec-mini-row">
      <span class="tx-ico">${icon(r.type === "transfer" ? "swap" : r.type === "income" ? "in" : "out")}</span>
      <span class="tx-main"><span class="tx-title">${esc(r.note || r.category_name || `โอน ${r.account_name} → ${r.to_account_name}`)}</span>
        <span class="tx-meta"><span>${everyText(r)}</span><i class="sep"></i><span>ครั้งถัดไป ${dateShort.format(parseISO(r.next_date))}</span>${r.auto ? "" : '<i class="sep"></i><span>ถามก่อน</span>'}</span></span>
      <span class="tx-amt num${r.type === "income" ? " in" : ""}">${r.type === "income" ? "+" : r.type === "expense" ? "−" : ""}฿${fmt(r.amount)}</span>
    </li>`).join("") : `<li class="empty-line">ยังไม่มีรายการประจำ — ตั้งได้ตอนจดรายการ (“ภาษีและการทำซ้ำ”) หรือกด “จัดการ”</li>`;
}

$("#view-accounts").addEventListener("click", async (e) => {
  const acct = e.target.closest("[data-account-id]");
  if (acct) { openAccountDialog(Number(acct.dataset.accountId)); return; }
  const btn = e.target.closest("[data-goal-act]");
  if (!btn) return;
  const g = acctView.goals.find((x) => x.id === Number(btn.closest("[data-goal-id]").dataset.goalId));
  if (!g) return;
  if (btn.dataset.goalAct === "edit") { openGoalDialog(g.id); return; }
  const raw = prompt(`เพิ่มเงินเข้าเป้า “${g.name}” (ใส่ติดลบเพื่อถอนออก)`, "");
  if (raw === null || !raw.trim()) return;
  const neg = raw.trim().startsWith("-");
  const v = evalAmount(neg ? raw.trim().slice(1) : raw);
  if (!(v > 0)) { toast("จำนวนเงินไม่ถูกต้อง", true); return; }
  try {
    await rpc("goals.add", { id: g.id, amount: (neg ? -v : v).toFixed(2) });
    toast(neg ? `ถอน ฿${fmt(v)} ออกจากเป้าแล้ว` : `เพิ่ม ฿${fmt(v)} เข้าเป้าแล้ว`);
    await loadAccountsView();
  } catch (err) {
    toast(err.message, true);
  }
});

/* ---------------- account dialog ---------------- */
const accountDialog = $("#account-dialog");
let editingAccountId = null;

function openAccountDialog(id = null) {
  const a = state.accounts.find((x) => x.id === id);
  editingAccountId = a ? a.id : null;
  $("#account-title").textContent = a ? "แก้ไขบัญชี" : "เพิ่มบัญชี";
  $("#acct-name").value = a?.name || "";
  $("#acct-kind").value = a?.kind || "bank";
  $("#acct-color").value = a?.color || "#5B8DB8";
  $("#acct-opening").value = a ? (a.opening_balance ? a.opening_balance.toFixed(2) : "") : "";
  $("#acct-archived").checked = Boolean(a?.archived);
  $("#acct-archived-wrap").hidden = !a;
  $("#account-delete").hidden = !a;
  $("#account-error").hidden = true;
  accountDialog.showModal();
  $("#acct-name").focus();
}
$("#account-add").addEventListener("click", () => openAccountDialog());

$("#account-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#account-error");
  const name = $("#acct-name").value.trim();
  const openingRaw = $("#acct-opening").value.trim().replace(/[,\s฿]/g, "");
  const neg = openingRaw.startsWith("-");
  const opening = openingRaw ? evalAmount(neg ? openingRaw.slice(1) : openingRaw) : 0;
  if (!name) { err.textContent = "ใส่ชื่อบัญชี"; err.hidden = false; return; }
  if (Number.isNaN(opening)) { err.textContent = "ยอดตั้งต้นต้องเป็นตัวเลข"; err.hidden = false; return; }
  const body = { name, kind: $("#acct-kind").value, color: $("#acct-color").value,
    opening_balance: ((neg ? -1 : 1) * opening).toFixed(2) };
  try {
    if (editingAccountId) await rpc("accounts.update", { id: editingAccountId, ...body, archived: $("#acct-archived").checked });
    else await rpc("accounts.create", body);
    toast(editingAccountId ? "บันทึกบัญชีแล้ว" : `เพิ่มบัญชี “${name}” แล้ว`);
    accountDialog.close();
    await Promise.all([loadAccountsView(), loadMonth()]);
  } catch (x) {
    err.textContent = x.message;
    err.hidden = false;
  }
});

$("#account-delete").addEventListener("click", async () => {
  const a = state.accounts.find((x) => x.id === editingAccountId);
  if (!a) return;
  let moveTo = null;
  if (a.tx_count > 0) {
    const others = state.accounts.filter((x) => x.id !== a.id);
    if (!others.length) { toast("ต้องมีบัญชีอย่างน้อย 1 บัญชี", true); return; }
    moveTo = await askAccountMoveTarget(a, others);
    if (moveTo === null) return;
  } else if (!confirm(`ลบบัญชี “${a.name}” ?`)) {
    return;
  }
  try {
    await rpc("accounts.delete", { id: a.id, move_to: moveTo });
    toast(`ลบบัญชี “${a.name}” แล้ว`);
    accountDialog.close();
    await Promise.all([loadAccountsView(), loadMonth()]);
  } catch (err) {
    toast(err.message, true);
  }
});

function askAccountMoveTarget(a, options) {
  const dlg = $("#acct-move-dialog");
  $("#acct-move-text").textContent = `บัญชี “${a.name}” มี ${a.tx_count} รายการ เลือกบัญชีที่จะย้ายรายการ (และยอดตั้งต้น) ไปก่อนลบ`;
  $("#acct-move-target").innerHTML = options.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("");
  dlg.returnValue = "";
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener("close", () => resolve(dlg.returnValue === "confirm" ? Number($("#acct-move-target").value) : null), { once: true });
  });
}

/* ---------------- goal dialog ---------------- */
const goalDialog = $("#goal-dialog");
let editingGoalId = null;

function syncGoalSaved() {
  $("#goal-saved-field").hidden = Boolean($("#goal-account").value);
}

function openGoalDialog(id = null) {
  const g = acctView.goals.find((x) => x.id === id);
  editingGoalId = g ? g.id : null;
  $("#goal-dialog-title").textContent = g ? "แก้ไขเป้าหมาย" : "ตั้งเป้าหมาย";
  $("#goal-name").value = g?.name || "";
  $("#goal-target").value = g ? g.target.toFixed(2) : "";
  $("#goal-deadline").value = g?.deadline || "";
  $("#goal-account").innerHTML = `<option value="">เก็บยอดเอง (กด “เพิ่มเงิน”)</option>`
    + state.accounts.filter((a) => !a.archived || a.id === g?.account_id)
      .map((a) => `<option value="${a.id}">บัญชี ${esc(a.name)} (${baht(a.balance)})</option>`).join("");
  $("#goal-account").value = g?.account_id ? String(g.account_id) : "";
  $("#goal-saved").value = g && !g.account_id && g.saved ? g.saved.toFixed(2) : "";
  $("#goal-color").value = g?.color || "#2F5BEA";
  $("#goal-archived").checked = Boolean(g?.archived);
  $("#goal-archived-wrap").hidden = !g;
  $("#goal-delete").hidden = !g;
  $("#goal-error").hidden = true;
  syncGoalSaved();
  goalDialog.showModal();
  $("#goal-name").focus();
}
$("#goal-add").addEventListener("click", () => openGoalDialog());
$("#goal-account").addEventListener("change", syncGoalSaved);

$("#goal-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#goal-error");
  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  const name = $("#goal-name").value.trim();
  const { amount: target } = readAmount($("#goal-target").value);
  const saved = readAmount($("#goal-saved").value);
  if (!name) return fail("ใส่ชื่อเป้าหมาย");
  if (!target) return fail("ใส่จำนวนเงินเป้าหมายที่มากกว่า 0");
  if (!saved.valid) return fail("ยอดที่เก็บได้ต้องเป็นจำนวนเงิน");
  const account_id = $("#goal-account").value || null;
  const body = { name, target: target.toFixed(2), deadline: $("#goal-deadline").value, account_id, color: $("#goal-color").value };
  if (!account_id) body.saved = saved.amount ? saved.amount.toFixed(2) : "0";
  try {
    if (editingGoalId) await rpc("goals.update", { id: editingGoalId, ...body, archived: $("#goal-archived").checked });
    else await rpc("goals.create", body);
    toast(editingGoalId ? "บันทึกเป้าหมายแล้ว" : `ตั้งเป้า “${name}” แล้ว`);
    goalDialog.close();
    await loadAccountsView();
  } catch (x) {
    fail(x.message);
  }
});

$("#goal-delete").addEventListener("click", async () => {
  const g = acctView.goals.find((x) => x.id === editingGoalId);
  if (!g || !confirm(`ลบเป้าหมาย “${g.name}” ? (เงินในบัญชีไม่ถูกลบ)`)) return;
  try {
    await rpc("goals.delete", { id: g.id });
    toast("ลบเป้าหมายแล้ว");
    goalDialog.close();
    await loadAccountsView();
  } catch (err) {
    toast(err.message, true);
  }
});
