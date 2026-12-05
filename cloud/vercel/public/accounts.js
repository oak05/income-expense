"use strict";
/* Accounts view: every account's balance, transfers and upcoming recurring entries.
   Runs on the ledger page after app.js (uses its state, rpc() and helpers). */

const KIND_TH = { cash: "เงินสด", bank: "บัญชีธนาคาร", savings: "บัญชีเงินออม", credit: "บัตรเครดิต", ewallet: "e-Wallet", investment: "การลงทุน", other: "อื่นๆ" };
const KIND_ICON = { cash: "wallet", bank: "bank", savings: "target", credit: "file", ewallet: "wallet", investment: "chart", other: "wallet" };
const FREQ_TH = { weekly: "สัปดาห์", monthly: "เดือน", yearly: "ปี" };
const acctView = { recurring: [] };
const dateShort = new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "2-digit" });

async function loadAccountsView() {
  try {
    const [accounts, recurring] = await Promise.all([rpc("accounts.list"), rpc("recurring.list")]);
    state.accounts = accounts;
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

  const upcoming = acctView.recurring.filter((r) => r.active && !r.finished).slice(0, 6);
  $("#rec-mini").innerHTML = upcoming.length ? upcoming.map((r) => `<li class="rec-mini-row">
      <span class="tx-ico">${icon(r.type === "transfer" ? "swap" : r.type === "income" ? "in" : "out")}</span>
      <span class="tx-main"><span class="tx-title">${esc(r.note || r.category_name || `โอน ${r.account_name} → ${r.to_account_name}`)}</span>
        <span class="tx-meta"><span>${everyText(r)}</span><i class="sep"></i><span>ครั้งถัดไป ${dateShort.format(parseISO(r.next_date))}</span>${r.auto ? "" : '<i class="sep"></i><span>ถามก่อน</span>'}</span></span>
      <span class="tx-amt num${r.type === "income" ? " in" : ""}">${r.type === "income" ? "+" : r.type === "expense" ? "−" : ""}฿${fmt(r.amount)}</span>
    </li>`).join("") : `<li class="empty-line">ยังไม่มีรายการประจำ — ตั้งได้ตอนจดรายการ (“ทำซ้ำ”) หรือกด “จัดการ”</li>`;
}

$("#view-accounts").addEventListener("click", (e) => {
  const acct = e.target.closest("[data-account-id]");
  if (acct) openAccountDialog(Number(acct.dataset.accountId));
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

