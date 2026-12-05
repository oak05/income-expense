"use strict";
/* Recurring entries: posted when the app opens (recurring.run), confirmed on the overview when they ask first,
   and managed in the "รายการประจำ" dialog. Runs on the ledger page after app.js and accounts.js. */

const rec = { items: [], due: [], editingId: null };
const recDialog = $("#recurring-dialog");
const recForm = $("#rec-form");

/** Posts what is due; shows what waits for a confirmation. A failure here never stops the book from opening. */
async function runRecurring() {
  try {
    const r = await rpc("recurring.run");
    rec.due = r.due || [];
    if (r.posted) toast(`ลงรายการประจำที่ถึงกำหนดให้แล้ว ${r.posted} รายการ`);
  } catch (e) {
    console.warn("recurring.run:", e.message);
  }
  renderDue();
}

/** After a series was added or changed elsewhere (the entry sheet). */
async function refreshRecurring() {
  await runRecurring();
  if (recDialog.open) await loadRecurringList();
  if (state.view === "accounts") loadAccountsView();
}

function recTitle(r) {
  return r.note || (r.type === "transfer" ? `โอน ${r.account_name} → ${r.to_account_name}` : r.category_name || "รายการประจำ");
}

function renderDue() {
  $("#due-card").hidden = rec.due.length === 0;
  $("#due-list").innerHTML = rec.due.map((r) => `<li class="due-row" data-rec-id="${r.id}">
      <span class="tx-ico">${icon(r.type === "transfer" ? "swap" : r.type === "income" ? "in" : "out")}</span>
      <span class="tx-main">
        <span class="tx-title">${esc(recTitle(r))}</span>
        <span class="tx-meta"><span>ครบกำหนด ${esc(dateShort.format(parseISO(r.next_date)))}</span><i class="sep"></i><span>${esc(r.account_name || "")}</span></span>
      </span>
      <label class="due-amount"><span class="sr-only">จำนวนเงิน</span>
        <input class="input num" inputmode="decimal" value="${r.amount.toFixed(2)}" data-due-amount></label>
      <span class="due-actions">
        <button type="button" class="btn btn-sm btn-primary" data-due="post">บันทึก</button>
        <button type="button" class="btn btn-sm btn-ghost" data-due="skip">ข้าม</button>
      </span>
    </li>`).join("");
}

$("#due-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-due]");
  if (!btn) return;
  const li = btn.closest("[data-rec-id]");
  const id = Number(li.dataset.recId);
  const r = rec.due.find((x) => x.id === id);
  btn.disabled = true;
  try {
    if (btn.dataset.due === "post") {
      const { amount } = readAmount(li.querySelector("[data-due-amount]").value);
      if (!amount) { toast("ใส่จำนวนเงินที่มากกว่า 0", true); btn.disabled = false; return; }
      await rpc("recurring.post", { id, amount: amount.toFixed(2) });
      toast(`บันทึก “${recTitle(r)}” ฿${fmt(amount)} แล้ว`);
    } else {
      await rpc("recurring.skip", { id });
      toast(`ข้าม “${recTitle(r)}” งวดนี้แล้ว`);
    }
    await runRecurring();
    await refreshAfterChange();
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
  }
});

/* ---------------- the dialog ---------------- */
async function openRecurringDialog() {
  resetRecForm();
  recDialog.showModal();
  await loadRecurringList();
}

async function loadRecurringList() {
  try {
    rec.items = await rpc("recurring.list");
  } catch (e) {
    toast(e.message, true);
  }
  renderRecurringList();
}

function renderRecurringList() {
  $("#rec-list").innerHTML = rec.items.length ? rec.items.map((r) => {
    const status = r.finished ? "สิ้นสุดแล้ว" : !r.active ? "หยุดไว้" : `ครั้งถัดไป ${dateShort.format(parseISO(r.next_date))}`;
    return `<li class="rec-row${r.active && !r.finished ? "" : " paused"}" data-rec-id="${r.id}">
      <span class="tx-ico">${icon(r.type === "transfer" ? "swap" : r.type === "income" ? "in" : "out")}</span>
      <span class="tx-main">
        <span class="tx-title">${esc(recTitle(r))}</span>
        <span class="tx-meta"><span>${everyText(r)}</span><i class="sep"></i><span>${status}</span><i class="sep"></i><span>${r.auto ? "อัตโนมัติ" : "ถามก่อน"}</span></span>
      </span>
      <span class="tx-amt num${r.type === "income" ? " in" : ""}">฿${fmt(r.amount)}</span>
      <span class="rec-actions">
        <button type="button" class="btn btn-sm btn-ghost" data-rec="edit">แก้ไข</button>
        <button type="button" class="btn btn-sm btn-ghost" data-rec="toggle">${r.active ? "หยุด" : "ทำต่อ"}</button>
        <button type="button" class="icon-btn" data-rec="delete" aria-label="ลบ ${esc(recTitle(r))}">${icon("trash")}</button>
      </span>
    </li>`;
  }).join("") : `<li class="empty-line">ยังไม่มีรายการประจำ</li>`;
}

function recFillSelects(type, categoryId, accountId, toId) {
  const cats = state.categories.filter((c) => c.type === (type === "income" ? "income" : "expense"));
  $("#rec-category").innerHTML = cats.map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("");
  if (categoryId && cats.some((c) => c.id === categoryId)) $("#rec-category").value = String(categoryId);
  const keep = [accountId, toId];
  const accts = state.accounts.filter((a) => !a.archived || keep.includes(a.id));
  const opts = accts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
  $("#rec-account").innerHTML = opts;
  $("#rec-to").innerHTML = opts;
  if (accountId) $("#rec-account").value = String(accountId);
  if (toId) $("#rec-to").value = String(toId);
  else {
    const other = accts.find((a) => String(a.id) !== $("#rec-account").value);
    if (other) $("#rec-to").value = String(other.id);
  }
  const isTransfer = type === "transfer";
  $("#rec-category-field").hidden = isTransfer;
  $("#rec-to-field").hidden = !isTransfer;
  $("#rec-account-label").textContent = isTransfer ? "จากบัญชี" : "บัญชี";
}

function resetRecForm() {
  rec.editingId = null;
  recForm.reset();
  $("#rec-every").value = "1";
  $("#rec-start").value = isoDate(new Date());
  $("#rec-auto").checked = true;
  $("#rec-form-title").textContent = "เพิ่มรายการประจำ";
  $("#rec-start-label").textContent = "เริ่มวันที่";
  $("#rec-save").textContent = "เพิ่ม";
  $("#rec-cancel").hidden = true;
  $("#rec-error").hidden = true;
  recFillSelects("expense", null, state.lastAccount, null);
}

function editRec(r) {
  rec.editingId = r.id;
  $("#rec-type").value = r.type;
  recFillSelects(r.type, r.category_id, r.account_id, r.to_account_id);
  $("#rec-amount").value = r.amount.toFixed(2);
  $("#rec-note").value = r.note;
  $("#rec-every").value = String(r.every);
  $("#rec-freq").value = r.freq;
  $("#rec-start").value = r.next_date;
  $("#rec-end").value = r.end_date || "";
  $("#rec-auto").checked = r.auto;
  $("#rec-form-title").textContent = `แก้ไข “${recTitle(r)}”`;
  $("#rec-start-label").textContent = "ครั้งถัดไป";
  $("#rec-save").textContent = "บันทึกการแก้ไข";
  $("#rec-cancel").hidden = false;
  $("#rec-error").hidden = true;
  recForm.scrollIntoView({ behavior: "smooth", block: "start" });
}

$("#rec-type").addEventListener("change", (e) => recFillSelects(e.target.value, null, Number($("#rec-account").value), null));
$("#rec-cancel").addEventListener("click", resetRecForm);

$("#rec-list").addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-rec]");
  if (!btn) return;
  const r = rec.items.find((x) => x.id === Number(btn.closest("[data-rec-id]").dataset.recId));
  if (!r) return;
  try {
    if (btn.dataset.rec === "edit") { editRec(r); return; }
    if (btn.dataset.rec === "toggle") {
      await rpc("recurring.update", { id: r.id, active: !r.active });
      toast(r.active ? "หยุดรายการประจำไว้แล้ว" : "เปิดรายการประจำต่อแล้ว");
    } else {
      if (!confirm(`ลบรายการประจำ “${recTitle(r)}” ? (รายการที่ลงสมุดไปแล้วยังอยู่)`)) return;
      await rpc("recurring.delete", { id: r.id });
      if (rec.editingId === r.id) resetRecForm();
      toast("ลบรายการประจำแล้ว");
    }
    await loadRecurringList();
    await runRecurring();
    if (state.view === "accounts") loadAccountsView();
  } catch (err) {
    toast(err.message, true);
  }
});

recForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#rec-error");
  const fail = (msg) => { err.textContent = msg; err.hidden = false; };
  const type = $("#rec-type").value;
  const { amount } = readAmount($("#rec-amount").value);
  if (!amount) return fail("ใส่จำนวนเงินที่มากกว่า 0");
  if (!$("#rec-start").value) return fail("เลือกวันที่");
  const body = {
    type, amount: amount.toFixed(2), note: $("#rec-note").value, account_id: Number($("#rec-account").value),
    end_date: $("#rec-end").value, auto: $("#rec-auto").checked,
    ...(type === "transfer" ? { to_account_id: Number($("#rec-to").value) } : { category_id: Number($("#rec-category").value) }),
  };
  const every = String(Math.max(1, Math.min(24, Number($("#rec-every").value) || 1)));
  const freq = $("#rec-freq").value;
  try {
    if (rec.editingId) {
      const cur = rec.items.find((x) => x.id === rec.editingId);
      // only a changed schedule starts again from the date given (so "the 31st" is kept otherwise)
      if (cur.freq !== freq || String(cur.every) !== every || cur.next_date !== $("#rec-start").value) {
        Object.assign(body, { freq, every, next_date: $("#rec-start").value });
      }
      await rpc("recurring.update", { id: rec.editingId, ...body });
      toast("บันทึกรายการประจำแล้ว");
    } else {
      await rpc("recurring.create", { ...body, freq, every, start_date: $("#rec-start").value });
      toast("เพิ่มรายการประจำแล้ว");
    }
    resetRecForm();
    await loadRecurringList();
    const before = rec.due.length;
    await runRecurring(); // a series starting today or earlier may post right away
    if (before !== rec.due.length || body.auto) await refreshAfterChange();
    if (state.view === "accounts") loadAccountsView();
  } catch (x) {
    fail(x.message);
  }
});
