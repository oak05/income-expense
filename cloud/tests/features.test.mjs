// Accounts and transfers, recurring entries, duplicate slips, savings goals and the tax year (migrations 0007–0011),
// in PGlite, called the way PostgREST calls them.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createDb, createUser, callApi } from "../dev/pg.mjs";

async function start() {
  const db = await createDb();
  const a = await createUser(db, { email: "a@example.com" });
  const b = await createUser(db, { email: "b@example.com" });
  const fn = (action) => "api_" + action.replace(".", "_");
  const call = (action, params = {}) => callApi(db, a, fn(action), params);
  const callB = (action, params = {}) => callApi(db, b, fn(action), params);
  const cats = Object.fromEntries((await call("categories.list")).map((x) => [`${x.type}:${x.name}`, x.id]));
  const [cash] = await call("accounts.list");
  const food = cats["expense:อาหารและเครื่องดื่ม"];
  const salary = cats["income:เงินเดือน"];
  const add = (type, amount, date, extra = {}) => call("transactions.create", {
    type, amount: String(amount), date, note: "", category_id: type === "expense" ? food : salary, ...extra,
  });
  const today = (await db.query("select to_char((now() at time zone 'Asia/Bangkok')::date, 'YYYY-MM-DD') as d")).rows[0].d;
  return { db, a, b, call, callB, cats, cash, food, salary, add, today };
}

const rejects = (promise, status, pattern) => assert.rejects(promise, (e) => {
  assert.equal(e.status, status, `status ${e.status}: ${e.message}`);
  if (pattern) assert.match(e.message, pattern);
  return true;
});

/** YYYY-MM-DD shifted by whole months (day clamped like Postgres does). */
function addMonths(iso, n) {
  const [y, m, d] = iso.split("-").map(Number);
  const first = new Date(Date.UTC(y, m - 1 + n, 1));
  const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  return `${first.getUTCFullYear()}-${String(first.getUTCMonth() + 1).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/* ---------- accounts and transfers ---------- */

test("a new user starts with one cash account; entries without an account go there", async () => {
  const { call, cash, add } = await start();
  assert.deepEqual([cash.name, cash.kind, cash.balance, cash.opening_balance], ["เงินสด", "cash", 0, 0]);
  const tx = await add("expense", 50, "2026-11-02");
  assert.deepEqual([tx.account_id, tx.account_name], [cash.id, "เงินสด"]);
  assert.equal((await call("accounts.list"))[0].balance, -50);
});

test("accounts: create, duplicate name, opening balance may be negative, rename, archive", async () => {
  const { call, cash } = await start();
  const card = await call("accounts.create", { name: " บัตรเครดิต ", kind: "credit", opening_balance: "-1500.50", color: "#112233" });
  assert.deepEqual([card.name, card.kind, card.opening_balance, card.balance], ["บัตรเครดิต", "credit", -1500.5, -1500.5]);
  await rejects(call("accounts.create", { name: "บัตรเครดิต" }), 409, /มีบัญชี/);
  await rejects(call("accounts.create", { name: "" }), 422, /ชื่อบัญชี/);
  await rejects(call("accounts.create", { name: "x", kind: "gold" }), 422, /ประเภทบัญชี/);
  await rejects(call("accounts.create", { name: "x", opening_balance: "abc" }), 422, /ยอดตั้งต้น/);
  assert.equal((await call("accounts.update", { id: card.id, name: "KTC" })).name, "KTC");
  await rejects(call("accounts.update", { id: card.id, name: "เงินสด" }), 409);
  assert.equal((await call("accounts.update", { id: card.id, archived: true })).archived, true);
  await rejects(call("accounts.update", { id: cash.id, archived: true }), 400, /อย่างน้อย 1 บัญชี/);
  await rejects(call("transactions.create", { type: "expense", amount: "1", date: "2026-11-01", category_id: (await call("categories.list"))[0].id, account_id: card.id }), 400, /ถูกปิดไว้แล้ว/);
});

test("transfers move money between accounts without changing income or expense", async () => {
  const { call, cash, add } = await start();
  const bank = await call("accounts.create", { name: "KBank", kind: "bank", opening_balance: "10000" });
  await add("income", 30000, "2026-11-01", { account_id: bank.id });
  await add("expense", 100, "2026-11-03");
  const tr = await call("transfers.create", { from_account_id: bank.id, to_account_id: cash.id, amount: "2000", date: "2026-11-02", note: "ถอน ATM" });
  assert.deepEqual([tr.from_name, tr.to_name, tr.amount, tr.note], ["KBank", "เงินสด", 2000, "ถอน ATM"]);
  await rejects(call("transfers.create", { from_account_id: bank.id, to_account_id: bank.id, amount: "1", date: "2026-11-02" }), 400, /คนละบัญชี/);
  await rejects(call("transfers.create", { from_account_id: bank.id, to_account_id: 99999, amount: "1", date: "2026-11-02" }), 400, /ไม่พบบัญชี/);

  const m = await call("month.get", { month: "2026-11" });
  assert.deepEqual(m.totals, { income: 30000, expense: 100, balance: 29900, count: 2 });
  assert.equal(m.cumulative_balance, 39900, "opening balances count towards the money you have");
  assert.equal(m.transfers.length, 1);
  assert.deepEqual(m.accounts.find((x) => x.id === bank.id), { id: bank.id, opening: 10000, closing: 38000 });
  assert.deepEqual(m.accounts.find((x) => x.id === cash.id), { id: cash.id, opening: 0, closing: 1900 });
  assert.deepEqual((await call("month.get", { month: "2026-12" })).accounts.find((x) => x.id === bank.id).opening, 38000);

  const up = await call("transfers.update", { id: tr.id, from_account_id: bank.id, to_account_id: cash.id, amount: "500", date: "2026-11-05", note: "" });
  assert.deepEqual([up.amount, up.date], [500, "2026-11-05"]);
  assert.deepEqual(await call("transfers.delete", { id: tr.id }), { ok: true });
  await rejects(call("transfers.delete", { id: tr.id }), 404);
});

test("deleting an account moves its entries, transfers and opening balance into another", async () => {
  const { call, cash, add } = await start();
  const bank = await call("accounts.create", { name: "SCB", opening_balance: "1000" });
  const wallet = await call("accounts.create", { name: "TrueMoney" });
  await add("income", 500, "2026-11-01", { account_id: bank.id });
  await call("transfers.create", { from_account_id: bank.id, to_account_id: cash.id, amount: "200", date: "2026-11-02" });
  await call("transfers.create", { from_account_id: bank.id, to_account_id: wallet.id, amount: "100", date: "2026-11-02" });
  const before = (await call("month.get", { month: "2026-11" })).cumulative_balance;
  await rejects(call("accounts.delete", { id: bank.id }), 409, /3 รายการ/);
  await rejects(call("accounts.delete", { id: bank.id, move_to: bank.id }), 400);
  assert.deepEqual(await call("accounts.delete", { id: bank.id, move_to: cash.id }), { ok: true, moved: 3 });
  const list = await call("accounts.list");
  assert.deepEqual(list.map((x) => [x.name, x.balance]), [["เงินสด", 1400], ["TrueMoney", 100]]);
  assert.equal((await call("month.get", { month: "2026-11" })).cumulative_balance, before);
  assert.equal((await call("month.get", { month: "2026-11" })).transfers.length, 1, "the transfer to itself is gone");
  assert.deepEqual(await call("accounts.delete", { id: wallet.id, move_to: cash.id }), { ok: true, moved: 1 });
  await rejects(call("accounts.delete", { id: cash.id }), 400, /อย่างน้อย 1 บัญชี/);
});

test("B cannot see, use or move A's accounts", async () => {
  const { call, callB, cash } = await start();
  const [cashB] = await callB("accounts.list");
  assert.notEqual(cashB.id, cash.id);
  assert.equal((await callB("accounts.list")).length, 1);
  await rejects(callB("accounts.update", { id: cash.id, name: "x" }), 404);
  await rejects(callB("accounts.delete", { id: cash.id }), 404);
  await rejects(callB("transfers.create", { from_account_id: cashB.id, to_account_id: cash.id, amount: "1", date: "2026-11-01" }), 400, /ไม่พบบัญชี/);
  const catsB = await callB("categories.list");
  await rejects(callB("transactions.create", { type: "expense", amount: "1", date: "2026-11-01", category_id: catsB[0].id, account_id: cash.id }), 400, /ไม่พบบัญชี/);
  const bankB = await callB("accounts.create", { name: "B bank" });
  const x = await call("accounts.create", { name: "x" });
  await call("transfers.create", { from_account_id: cash.id, to_account_id: x.id, amount: "1", date: "2026-11-01" });
  await rejects(call("accounts.delete", { id: x.id, move_to: bankB.id }), 400, /ปลายทาง/);
});

test("CSV import: an account column goes to that account, unknown ones are created", async () => {
  const { call, cash } = await start();
  const r = await call("transactions.import", { rows: [
    { line: 2, date: "2026-11-02", type: "expense", category: "อาหารและเครื่องดื่ม", amount: "60", note: "a", account: "เงินสด" },
    { line: 3, date: "2026-11-03", type: "expense", category: "อาหารและเครื่องดื่ม", amount: "70", note: "b", account: "บัตร KTC" },
    { line: 4, date: "2026-11-04", type: "expense", category: "อาหารและเครื่องดื่ม", amount: "80", note: "c" },
  ] });
  assert.equal(r.imported, 3);
  const txs = await call("transactions.list", {});
  assert.deepEqual(txs.map((t) => [t.note, t.account_name]).sort(), [["a", "เงินสด"], ["b", "บัตร KTC"], ["c", "เงินสด"]]);
  assert.equal((await call("accounts.list")).length, 2);
  const again = await call("transactions.import", { rows: [{ line: 2, date: "2026-11-03", type: "expense", category: "อาหารและเครื่องดื่ม", amount: "70", note: "b" }] });
  assert.equal(again.skipped_duplicates, 1, "the account is not part of the duplicate check");
  assert.equal(cash.name, "เงินสด");
});

/* ---------- recurring ---------- */

test("recurring: automatic items post every due occurrence up to today, anchored to the start day", async () => {
  const { call, cats, cash, today } = await start();
  const start31 = addMonths(today, -3).slice(0, 8) + "28";
  const rent = await call("recurring.create", { type: "expense", amount: "8000", category_id: cats["expense:ที่พัก / ค่าเช่า"],
    account_id: cash.id, note: "ค่าเช่า", freq: "monthly", start_date: start31 });
  assert.equal(rent.next_date, start31);
  const first = await call("recurring.run");
  assert.ok(first.posted >= 3 && first.posted <= 4, `posted ${first.posted}`);
  assert.equal(first.today, today);
  const second = await call("recurring.run");
  assert.equal(second.posted, 0, "running again posts nothing new");
  const txs = (await call("transactions.list", {})).filter((t) => t.recurring_id === rent.id);
  assert.equal(txs.length, first.posted);
  assert.ok(txs.every((t) => t.date.endsWith("-28") && t.note === "ค่าเช่า" && t.amount === 8000));
  const after = (await call("recurring.list"))[0];
  assert.ok(after.next_date > today);
});

test("recurring: the 31st becomes the last day of shorter months; weekly and yearly", async () => {
  const { db } = await start();
  const r = await db.query(`select to_char(private.recur_date(row(1, null, 'expense', 1, 1, 1, null, '', 'monthly', 1,
      date '2026-01-31', null, 0, true, true, now())::public.recurring, k), 'YYYY-MM-DD') as d from generate_series(0, 3) k`);
  assert.deepEqual(r.rows.map((x) => x.d), ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]);
  const w = await db.query(`select to_char(private.recur_date(row(1, null, 'expense', 1, 1, 1, null, '', 'weekly', 2,
      date '2026-01-01', null, 0, true, true, now())::public.recurring, 3), 'YYYY-MM-DD') as d`);
  assert.equal(w.rows[0].d, "2026-02-12");
  const y = await db.query(`select to_char(private.recur_date(row(1, null, 'expense', 1, 1, 1, null, '', 'yearly', 1,
      date '2024-02-29', null, 0, true, true, now())::public.recurring, 1), 'YYYY-MM-DD') as d`);
  assert.equal(y.rows[0].d, "2025-02-28");
});

test("recurring: manual items wait to be confirmed (amount can change) or skipped; end date stops them", async () => {
  const { call, cats, cash, today } = await start();
  const bank = await call("accounts.create", { name: "KBank" });
  const bill = await call("recurring.create", { type: "expense", amount: "900", category_id: cats["expense:ค่าน้ำ ค่าไฟ ค่าเน็ต"],
    account_id: cash.id, note: "ค่าไฟ", freq: "monthly", start_date: addMonths(today, -1), auto: false });
  const save = await call("recurring.create", { type: "transfer", amount: "3000", account_id: cash.id, to_account_id: bank.id,
    freq: "monthly", start_date: addMonths(today, -1), end_date: addMonths(today, -1), auto: false });
  const run = await call("recurring.run");
  assert.equal(run.posted, 0);
  assert.deepEqual(run.due.map((d) => d.id), [bill.id, save.id]);

  const posted = await call("recurring.post", { id: bill.id, amount: "1234.50" });
  assert.deepEqual([posted.type, posted.amount, posted.date], ["expense", 1234.5, addMonths(today, -1)]);
  assert.equal(posted.recurring.next_date, addMonths(addMonths(today, -1), 1));
  const tx = (await call("transactions.list", {}))[0];
  assert.deepEqual([tx.amount, tx.recurring_id, tx.note], [1234.5, bill.id, "ค่าไฟ"]);

  const p2 = await call("recurring.post", { id: save.id });
  assert.equal(p2.type, "transfer");
  assert.equal((await call("accounts.list")).find((x) => x.id === bank.id).balance, 3000);
  await rejects(call("recurring.post", { id: save.id }), 409, /สิ้นสุดแล้ว/);
  assert.equal((await call("recurring.list")).find((x) => x.id === save.id).finished, true);

  const skipped = await call("recurring.skip", { id: bill.id });
  assert.equal(skipped.done_count, 2);
  assert.equal((await call("transactions.list", {})).length, 1, "skipping posts nothing");
});

test("recurring: validation, linking the entry just saved, schedule change, delete keeps posted entries", async () => {
  const { call, cash, food, salary, add } = await start();
  const base = { type: "expense", amount: "100", category_id: food, account_id: cash.id, freq: "monthly", start_date: "2026-11-05" };
  await rejects(call("recurring.create", { ...base, type: "gift" }), 422, /ประเภท/);
  await rejects(call("recurring.create", { ...base, category_id: salary }), 400, /ไม่ตรง/);
  await rejects(call("recurring.create", { ...base, freq: "daily" }), 422, /ความถี่/);
  await rejects(call("recurring.create", { ...base, every: "30" }), 422);
  await rejects(call("recurring.create", { ...base, end_date: "2026-01-01" }), 400, /วันสิ้นสุด/);
  await rejects(call("recurring.create", { ...base, type: "transfer", to_account_id: cash.id }), 400, /คนละบัญชี/);

  const tx = await add("expense", 100, "2026-11-05");
  const r = await call("recurring.create", { ...base, link_transaction_id: tx.id });
  assert.deepEqual([r.done_count, r.next_date], [1, "2026-12-05"]);
  assert.equal((await call("transactions.list", {}))[0].recurring_id, r.id);

  const up = await call("recurring.update", { id: r.id, freq: "weekly", next_date: "2027-01-04", amount: "120" });
  assert.deepEqual([up.freq, up.next_date, up.amount, up.done_count], ["weekly", "2027-01-04", 120, 0]);
  assert.deepEqual(await call("recurring.delete", { id: r.id }), { ok: true });
  const kept = await call("transactions.list", {});
  assert.deepEqual([kept.length, kept[0].recurring_id], [1, null]);
});

test("recurring: deleting a category moves its series; B cannot touch A's series", async () => {
  const { call, callB, cats, cash, food } = await start();
  const coffee = await call("categories.create", { name: "กาแฟ", type: "expense", color: "#112233" });
  const r = await call("recurring.create", { type: "expense", amount: "50", category_id: coffee.id, account_id: cash.id, freq: "weekly", start_date: "2030-01-01" });
  await rejects(call("categories.delete", { id: coffee.id }), 409, /1 รายการ/);
  await call("categories.delete", { id: coffee.id, move_to: food });
  assert.equal((await call("recurring.list"))[0].category_id, food);
  await rejects(callB("recurring.update", { id: r.id, amount: "1" }), 404);
  await rejects(callB("recurring.post", { id: r.id }), 404);
  await rejects(callB("recurring.delete", { id: r.id }), 404);
  assert.equal((await callB("recurring.list")).length, 0);
  assert.equal(cats["expense:อื่นๆ"] > 0, true);
});

/* ---------- duplicate slips ---------- */

let fileNo = 0;
const draft = (call, userId, extra = {}) => call("receipts.create", {
  merchant: "โอนเงิน", amount: 500, date: "2026-11-16", hint_names: [], storage_path: `${userId}/${++fileNo}.jpg`,
  size: 1000, mime: "image/jpeg", original_name: "slip.jpg", text_source: "drive-ocr", confidence: "high",
  candidates: [], flags: [], error: "", ocr_text: "", ...extra,
});

test("slips: the same reference is flagged, left out, and cannot be saved twice", async () => {
  const { call, a, food } = await start();
  const bank = await call("accounts.create", { name: "KBank" });
  const first = await draft(call, a, { slip_ref: "0153-2012-4512abc" });
  assert.deepEqual([first.slip_ref, first.included, first.duplicate, first.flags], ["015320124512ABC", true, null, []]);
  const second = await draft(call, a, { slip_ref: "015320124512ABC" });
  assert.deepEqual([second.included, second.flags, second.duplicate.reason], [false, ["duplicate"], "slip_pending"]);

  const item = (r) => ({ id: r.id, amount: "500", date: "2026-11-16", category_id: food, merchant: "โอนเงิน" });
  await rejects(call("receipts.commit", { items: [item(first), item(second)] }), 409, /บันทึกไปแล้ว/);
  assert.equal((await call("transactions.list", {})).length, 0, "nothing written");

  assert.deepEqual(await call("receipts.commit", { items: [item(first)], account_id: bank.id }), { saved: 1, total: 500 });
  const tx = (await call("transactions.list", {}))[0];
  assert.deepEqual([tx.slip_ref, tx.account_name], ["015320124512ABC", "KBank"]);
  const pending = await call("receipts.list", {});
  assert.equal(pending[0].duplicate.reason, "slip");
  assert.equal(pending[0].duplicate.transaction_id, tx.id);
  await rejects(call("receipts.commit", { items: [item(second)] }), 409, /16\/11\/2026/);

  const third = await draft(call, a, { slip_ref: "015320124512ABC" });
  assert.equal(third.included, false, "already in the book");
  assert.equal((await draft(call, a, { slip_ref: "short" })).slip_ref, null, "not a plausible reference");
});

test("slips: same amount on the same day is only a hint; another user's slip is not a duplicate", async () => {
  const { call, callB, a, b, add } = await start();
  await add("expense", 500, "2026-11-16", { note: "ร้านกาแฟ" });
  const d = await draft(call, a);
  assert.deepEqual([d.included, d.duplicate.reason, d.duplicate.note], [true, "amount_date", "ร้านกาแฟ"]);
  assert.equal((await draft(call, a, { amount: 501 })).duplicate, null);
  await draft(call, a, { slip_ref: "ABC1234567" });
  const theirs = await draft(callB, b, { slip_ref: "ABC1234567" });
  assert.deepEqual([theirs.included, theirs.duplicate], [true, null]);
});

/* ---------- goals ---------- */

test("goals: hand-kept progress, linked account progress, validation", async () => {
  const { call, cash, add } = await start();
  const g = await call("goals.create", { name: "เที่ยวญี่ปุ่น", target: "30000", deadline: "2027-06-01" });
  assert.deepEqual([g.progress, g.saved, g.account_id, g.deadline], [0, 0, null, "2027-06-01"]);
  assert.equal((await call("goals.add", { id: g.id, amount: "5000" })).progress, 5000);
  assert.equal((await call("goals.add", { id: g.id, amount: "-1000" })).progress, 4000);
  await rejects(call("goals.add", { id: g.id, amount: "-5000" }), 400, /ถอนได้ไม่เกิน/);
  await rejects(call("goals.add", { id: g.id, amount: "0" }), 422);
  await rejects(call("goals.create", { name: "", target: "1" }), 422, /ชื่อเป้าหมาย/);
  await rejects(call("goals.create", { name: "x", target: "0" }), 422, /จำนวนเงิน/);

  const savings = await call("accounts.create", { name: "ออมทรัพย์", kind: "savings", opening_balance: "2000" });
  const linked = await call("goals.create", { name: "เงินสำรอง", target: "60000", account_id: savings.id });
  assert.deepEqual([linked.progress, linked.account_name], [2000, "ออมทรัพย์"]);
  await call("transfers.create", { from_account_id: cash.id, to_account_id: savings.id, amount: "3000", date: "2026-11-01" });
  assert.equal((await call("goals.list")).find((x) => x.id === linked.id).progress, 5000);
  await rejects(call("goals.add", { id: linked.id, amount: "1" }), 400, /โอนเงินเข้าบัญชี/);
  await add("expense", 99999, "2026-11-02", { account_id: savings.id });
  assert.equal((await call("goals.list")).find((x) => x.id === linked.id).progress, 0, "never below zero");

  await call("accounts.delete", { id: savings.id, move_to: cash.id });
  assert.equal((await call("goals.list")).find((x) => x.id === linked.id).account_id, cash.id, "follows the move");
  assert.equal((await call("goals.update", { id: g.id, archived: true, name: "ญี่ปุ่น" })).name, "ญี่ปุ่น");
  assert.deepEqual(await call("goals.delete", { id: g.id }), { ok: true });
  await rejects(call("goals.delete", { id: g.id }), 404);
});

test("B cannot see or change A's goals", async () => {
  const { call, callB } = await start();
  const g = await call("goals.create", { name: "x", target: "100" });
  assert.equal((await callB("goals.list")).length, 0);
  await rejects(callB("goals.add", { id: g.id, amount: "1" }), 404);
  await rejects(callB("goals.update", { id: g.id, name: "y" }), 404);
  await rejects(callB("goals.delete", { id: g.id }), 404);
});

/* ---------- tax ---------- */

test("income categories come with their kind of income; tax codes are checked against the type", async () => {
  const { call, cats, food } = await start();
  const list = await call("categories.list");
  assert.deepEqual(list.filter((c) => c.tax_code).map((c) => [c.name, c.tax_code]), [
    ["เงินเดือน", "40_1"], ["งานฟรีแลนซ์", "40_2"], ["โบนัส", "40_1"], ["ขายของ", "40_8"], ["ดอกเบี้ย / เงินปันผล", "40_4"],
  ]);
  const ins = await call("categories.create", { name: "ประกันชีวิต", type: "expense", tax_code: "life_insurance" });
  assert.equal(ins.tax_code, "life_insurance");
  await rejects(call("categories.create", { name: "x", type: "expense", tax_code: "40_1" }), 422, /ประเภทภาษี/);
  await rejects(call("categories.create", { name: "x", type: "income", tax_code: "none" }), 422, /ประเภทภาษี/);
  assert.equal((await call("categories.update", { id: food, name: "อาหาร", color: "#E07A3F", tax_code: "easy_ereceipt" })).tax_code, "easy_ereceipt");
  assert.equal((await call("categories.update", { id: food, name: "อาหาร", color: "#E07A3F" })).tax_code, "easy_ereceipt", "left out = unchanged");
  assert.equal((await call("categories.update", { id: food, name: "อาหาร", color: "#E07A3F", tax_code: "" })).tax_code, null);
  assert.ok(cats["income:เงินเดือน"]);
});

test("entries: withholding tax on income only, an entry can override its category's code", async () => {
  const { call, add, food, salary } = await start();
  const s = await add("income", 48500, "2026-01-25", { wht: "1500" });
  assert.equal(s.wht, 1500);
  await rejects(add("expense", 10, "2026-01-25", { wht: "5" }), 400, /เฉพาะรายรับ/);
  await rejects(add("expense", 10, "2026-01-25", { tax_code: "40_1" }), 422, /ประเภทภาษี/);
  const moved = await call("transactions.update", { id: s.id, type: "expense", amount: "10", date: "2026-01-25", category_id: food, note: "" });
  assert.equal(moved.wht, null, "becoming an expense drops the withholding");
  const back = await call("transactions.update", { id: s.id, type: "income", amount: "48500", date: "2026-01-25", category_id: salary, note: "", wht: "1500", tax_code: "40_2" });
  assert.deepEqual([back.wht, back.tax_code], [1500, "40_2"]);
  const kept = await call("transactions.update", { id: s.id, type: "income", amount: "48500", date: "2026-01-25", category_id: salary, note: "" });
  assert.deepEqual([kept.wht, kept.tax_code], [1500, "40_2"], "left out = unchanged");
  const cleared = await call("transactions.update", { id: s.id, type: "income", amount: "48500", date: "2026-01-25", category_id: salary, note: "", wht: "", tax_code: "" });
  assert.deepEqual([cleared.wht, cleared.tax_code], [null, null]);
});

test("tax.get adds up income by kind and month (gross = received + withheld) and lists allowance spending", async () => {
  const { call, add, cats, food } = await start();
  await add("income", 48500, "2026-01-25", { wht: "1500" });
  await add("income", 48500, "2026-02-25", { wht: "1500" });
  await add("income", 9700, "2026-02-10", { category_id: cats["income:งานฟรีแลนซ์"], wht: "300" });
  await add("income", 500, "2026-02-11", { category_id: cats["income:อื่นๆ"] });
  await add("income", 1000, "2025-12-25"); // another year
  const ins = await call("categories.create", { name: "ประกัน", type: "expense", tax_code: "life_insurance" });
  await add("expense", 20000, "2026-03-01", { category_id: ins.id, note: "AIA" });
  await add("expense", 999, "2026-03-02", { category_id: ins.id, tax_code: "none" });
  await add("expense", 3000, "2026-03-03", { category_id: food, tax_code: "donation" });
  await add("expense", 50, "2026-03-04");

  const t = await call("tax.get", { year: 2026 });
  assert.deepEqual(t.income_by_month, [
    { code: "40_1", month: 1, gross: 50000, wht: 1500, count: 1 },
    { code: "40_1", month: 2, gross: 50000, wht: 1500, count: 1 },
    { code: "40_2", month: 2, gross: 10000, wht: 300, count: 1 },
    { code: null, month: 2, gross: 500, wht: 0, count: 1 },
  ]);
  assert.deepEqual(t.deduction_items.map((d) => [d.code, d.amount, d.date]), [["life_insurance", 20000, "2026-03-01"], ["donation", 3000, "2026-03-03"]]);
  assert.equal(t.last_date, "2026-03-04");
  assert.deepEqual(t.profile, {});
  await rejects(call("tax.get", { year: "abc" }), 422, /ปี/);
});

test("tax profile: saved per year, replaced on save, checked, private", async () => {
  const { call, callB } = await start();
  await call("tax.profile_save", { year: 2026, data: { spouse: true, children: 1 } });
  await call("tax.profile_save", { year: 2026, data: { children: 2 } });
  await call("tax.profile_save", { year: 2025, data: { parents: 2 } });
  assert.deepEqual((await call("tax.get", { year: 2026 })).profile, { children: 2 });
  assert.deepEqual((await call("tax.get", { year: 2025 })).profile, { parents: 2 });
  await rejects(call("tax.profile_save", { year: 2026, data: [1] }), 422);
  await rejects(call("tax.profile_save", { year: 2026, data: { x: "y".repeat(17000) } }), 422);
  await rejects(call("tax.profile_save", { year: 1999, data: {} }), 422, /ปี/);
  assert.deepEqual((await callB("tax.get", { year: 2026 })).profile, {});
});
