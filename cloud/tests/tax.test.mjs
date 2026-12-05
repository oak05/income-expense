// Thai income tax rules and calculation (browser scripts tax-rules.js + tax-calc.js, loaded into a sandbox).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const ctx = vm.createContext({});
for (const file of ["tax-rules.js", "tax-calc.js"]) {
  vm.runInContext(readFileSync(new URL(`../vercel/public/${file}`, import.meta.url), "utf8"), ctx, { filename: file });
}
vm.runInContext("globalThis.__x = { TAX_RULES, taxRulesFor, computeThaiTax, taxInputFromData, computeHalfYear, cleanTaxProfile, progressiveTax };", ctx);
const { TAX_RULES, taxRulesFor, computeThaiTax, taxInputFromData, computeHalfYear, cleanTaxProfile, progressiveTax } = ctx.__x;
const plain = (v) => JSON.parse(JSON.stringify(v));
const R25 = TAX_RULES[2025];
const R26 = TAX_RULES[2026];
const allowed = (res, code) => res.allowances.find((a) => a.code === code)?.allowed;

test("progressive brackets", () => {
  assert.equal(progressiveTax(R25, 150000).tax, 0);
  assert.equal(progressiveTax(R25, 300000).tax, 7500);
  assert.equal(progressiveTax(R25, 500000).tax, 27500);
  assert.equal(progressiveTax(R25, 750000).tax, 65000);
  assert.equal(progressiveTax(R25, 1000000).tax, 115000);
  assert.equal(progressiveTax(R25, 2000000).tax, 365000);
  assert.equal(progressiveTax(R25, 5000000).tax, 1265000);
  assert.equal(progressiveTax(R25, 6000000).tax, 1615000);
  assert.equal(progressiveTax(R25, 406000).tax, 18100);
});

test("salaried: 50% expense capped at 100,000, insurance and social security, refund of extra withholding", () => {
  const res = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 600000, wht: 20000 } },
    deductions: { social_security: 9000, life_insurance: 20000, health_insurance: 5000 },
    profile: cleanTaxProfile({}),
  });
  assert.equal(res.assessable, 600000);
  assert.equal(res.expense_total, 100000);
  assert.equal(res.allowance_total, 94000);
  assert.equal(res.net_income, 406000);
  assert.equal(res.tax, 18100);
  assert.equal(res.method, 1);
  assert.equal(res.balance, -1900);
  assert.equal(res.form, "ภ.ง.ด.91");
  assert.equal(res.marginal_rate, 0.10);
});

test("freelance 40(2) shares the 100,000 expense cap with salary; 0.5% method only when it is larger and over 5,000", () => {
  const free = computeThaiTax(R26, { incomes: { "40_2": { gross: 800000, wht: 24000 } }, deductions: {}, profile: cleanTaxProfile({}) });
  assert.equal(free.expense_total, 100000);
  assert.equal(free.net_income, 640000);
  assert.equal(free.tax, 48500);
  assert.equal(free.tax2, 4000);
  assert.equal(free.method, 1);
  assert.equal(free.balance, 24500);
  assert.equal(free.form, "ภ.ง.ด.90");

  const both = computeThaiTax(R26, {
    incomes: { "40_1": { gross: 150000, wht: 0 }, "40_2": { gross: 150000, wht: 4500 } }, deductions: {}, profile: cleanTaxProfile({}),
  });
  assert.equal(both.expense_total, 100000, "50% of 300,000 = 150,000, capped at 100,000 for 40(1)+40(2) together");

  const shop = computeThaiTax(R26, {
    incomes: { "40_8": { gross: 1500000, wht: 0 } },
    deductions: { rmf: 180000, ssf: 200000, thai_esg: 100000 }, profile: cleanTaxProfile({}),
  });
  assert.equal(shop.expense_total, 900000, "40(8) 60% with no cap");
  assert.equal(shop.net_income, 60000);
  assert.equal(shop.tax1, 0);
  assert.equal(shop.tax2, 7500);
  assert.equal(shop.method, 2);
  assert.equal(shop.tax, 7500);
});

test("insurance limits: health 25,000 and life+health 100,000; parents' health 15,000", () => {
  const res = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 1200000, wht: 0 } },
    deductions: { life_insurance: 90000, health_insurance: 30000, parent_health_insurance: 20000 }, profile: cleanTaxProfile({}),
  });
  assert.equal(allowed(res, "life_insurance"), 90000);
  assert.equal(allowed(res, "health_insurance"), 10000);
  assert.equal(allowed(res, "parent_health_insurance"), 15000);
});

test("retirement group: SSF 30%/200,000, RMF, PVD 15% of wages, all together at most 500,000", () => {
  const res = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 2000000, wht: 0 } },
    deductions: { pvd: 400000, ssf: 250000, rmf: 300000 }, profile: cleanTaxProfile({}),
  });
  assert.equal(allowed(res, "pvd"), 300000, "15% of 2,000,000");
  assert.equal(allowed(res, "rmf"), 200000, "what is left of the 500,000 group");
  assert.equal(allowed(res, "ssf"), 0);
  const small = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 300000, wht: 0 } }, deductions: { ssf: 200000 }, profile: cleanTaxProfile({}),
  });
  assert.equal(allowed(small, "ssf"), 90000, "30% of income");
});

test("pension insurance uses what is left of the life-insurance 100,000 first", () => {
  const res = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 1000000, wht: 0 } },
    deductions: { life_insurance: 40000, pension_insurance: 250000 }, profile: cleanTaxProfile({}),
  });
  assert.equal(allowed(res, "pension_insurance"), 60000 + 150000, "60,000 via life insurance + 15% of income");
});

test("family allowances", () => {
  const res = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 1000000, wht: 0 } }, deductions: {},
    profile: cleanTaxProfile({ spouse: true, children: 1, children_bonus: 1, parents: 6, disabled: 1 }),
  });
  assert.equal(allowed(res, "spouse"), 60000);
  assert.equal(allowed(res, "children"), 30000);
  assert.equal(allowed(res, "children_bonus"), 60000);
  assert.equal(allowed(res, "parents"), 120000, "at most 4 parents");
  assert.equal(allowed(res, "disabled"), 60000);
});

test("donations: education ×2 then general, each within 10%; political 10,000", () => {
  const res = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 760000, wht: 0 } },
    deductions: { donation_double: 10000, donation: 50000, donation_political: 15000 }, profile: cleanTaxProfile({}),
  });
  // 760,000 - 100,000 expenses - 60,000 personal - 10,000 political = 590,000 before donations
  assert.equal(res.before_donation, 590000);
  assert.equal(res.donations.find((d) => d.code === "donation_double").allowed, 20000);
  assert.equal(res.donations.find((d) => d.code === "donation").allowed, 50000);
  assert.equal(res.net_income, 520000);
  const capped = computeThaiTax(R25, {
    incomes: { "40_1": { gross: 300000, wht: 0 } }, deductions: { donation: 100000 }, profile: cleanTaxProfile({}),
  });
  assert.equal(capped.donations[0].allowed, 14000, "10% of 140,000");
});

test("dividends and interest (40(4)) are left out unless the profile includes them; exempt income never counts", () => {
  const data = { incomes: { "40_1": { gross: 400000, wht: 0 }, "40_4": { gross: 50000, wht: 5000 }, exempt: { gross: 9999, wht: 0 } }, deductions: {} };
  const out = computeThaiTax(R25, { ...data, profile: cleanTaxProfile({}) });
  assert.equal(out.assessable, 400000);
  assert.equal(out.wht, 0);
  const inc = computeThaiTax(R25, { ...data, profile: cleanTaxProfile({ include_40_4: true }) });
  assert.equal(inc.assessable, 450000);
  assert.equal(inc.wht, 5000);
});

test("tips show allowances with room left and the tax they save at the marginal rate", () => {
  const res = computeThaiTax(R26, { incomes: { "40_1": { gross: 900000, wht: 0 } }, deductions: {}, profile: cleanTaxProfile({}) });
  const ssf = res.tips.find((t) => t.code === "ssf");
  assert.equal(ssf.room, 200000);
  assert.equal(ssf.saving, progressiveTax(R26, res.net_income).tax - progressiveTax(R26, res.net_income - 200000).tax);
  assert.ok(res.tips[0].saving >= res.tips.at(-1).saving);
  const none = computeThaiTax(R26, { incomes: { "40_1": { gross: 200000, wht: 0 } }, deductions: {}, profile: cleanTaxProfile({}) });
  assert.deepEqual(plain(none.tips), [], "no tax, no tips");
});

test("taxInputFromData: book figures, 50 ทวิ override, extra allowances, Easy e-Receipt window, projection", () => {
  const data = {
    income_by_month: [
      { code: "40_1", month: 1, gross: 50000, wht: 1500, count: 1 },
      { code: "40_1", month: 2, gross: 50000, wht: 1500, count: 1 },
      { code: "40_2", month: 2, gross: 10000, wht: 300, count: 1 },
      { code: null, month: 2, gross: 700, wht: 0, count: 2 },
    ],
    deduction_items: [
      { code: "life_insurance", date: "2025-02-01", amount: 12000 },
      { code: "easy_ereceipt", date: "2025-01-10", amount: 5000 },
      { code: "easy_ereceipt", date: "2025-02-10", amount: 8000 },
    ],
    profile: { income_override: { "40_2": { gross: "120000", wht: "3600" } }, extra: { social_security: 9000, bogus: 5 }, children: "2" },
    last_date: "2025-02-20",
  };
  const input = taxInputFromData(data, R25);
  assert.deepEqual(plain(input.incomes["40_1"]), { gross: 100000, wht: 3000, count: 2, from: "book" });
  assert.deepEqual(plain(input.incomes["40_2"]), { gross: 120000, wht: 3600, count: 1, from: "certificate" });
  assert.deepEqual(plain(input.unclassified), { gross: 700, count: 2 });
  assert.deepEqual(plain(input.deductions), { social_security: 9000, life_insurance: 12000, easy_ereceipt: 8000 });
  assert.equal(input.outOfWindow.easy_ereceipt, 5000);
  assert.equal(input.profile.children, 2);

  const projected = taxInputFromData(data, R25, { project: true });
  assert.equal(projected.incomes["40_1"].gross, 600000, "two months scaled to twelve");
  assert.equal(projected.incomes["40_2"].gross, 120000, "certificate figures are not scaled");

  const r = computeThaiTax(R26, taxInputFromData(data, R26));
  assert.equal(allowed(r, "easy_ereceipt"), 0, "2026 has no confirmed programme");
});

test("cleanTaxProfile ignores junk", () => {
  assert.deepEqual(plain(cleanTaxProfile({ spouse: "yes", children: -3, parents: 99, pnd94_paid: "abc", income_override: { "40_9": { gross: 1 } } })),
    { spouse: false, children: 0, children_bonus: 0, parents: 4, disabled: 0, include_40_4: false, pnd94_paid: 0, income_override: {}, extra: {} });
  assert.deepEqual(plain(cleanTaxProfile(null)).extra, {});
});

test("half-year ภ.ง.ด.94 for business income of January–June with halved allowances", () => {
  const data = {
    income_by_month: [
      { code: "40_8", month: 3, gross: 600000, wht: 0, count: 3 },
      { code: "40_8", month: 9, gross: 999999, wht: 0, count: 1 },
      { code: "40_1", month: 3, gross: 100000, wht: 0, count: 1 },
    ],
    deduction_items: [{ code: "life_insurance", date: "2026-05-01", amount: 80000 }, { code: "ssf", date: "2026-05-01", amount: 50000 }],
    profile: {},
  };
  const h = computeHalfYear(R26, data);
  assert.equal(h.assessable, 600000);
  assert.equal(h.expense_total, 360000);
  assert.equal(allowed(h, "personal"), 30000);
  assert.equal(allowed(h, "life_insurance"), 50000, "half of 100,000");
  assert.equal(allowed(h, "ssf"), undefined, "funds are not in the half-year return");
  assert.equal(h.net_income, 160000);
  assert.equal(h.tax, 500);
  assert.equal(computeHalfYear(R26, { income_by_month: [{ code: "40_1", month: 1, gross: 1, wht: 0, count: 1 }], deduction_items: [], profile: {} }), null);
});

test("rules: a year without its own rules borrows the nearest and says so", () => {
  assert.equal(taxRulesFor(2026).exact, true);
  const later = taxRulesFor(2031);
  assert.deepEqual([later.exact, later.from, later.rules.year], [false, 2026, 2031]);
  assert.equal(taxRulesFor(2019).from, 2025);
  assert.equal(R26.deductions.social_security.cap, 10500);
  assert.equal(R25.deductions.social_security.cap, 9000);
});
