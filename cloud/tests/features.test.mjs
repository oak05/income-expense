// Accounts and transfers (migration 0007), in PGlite, called the way PostgREST calls them.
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
