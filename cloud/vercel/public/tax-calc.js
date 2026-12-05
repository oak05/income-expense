"use strict";
/*
 * Thai personal income tax, worked out from a year's rules (tax-rules.js) and the year's figures.
 * Pure functions with no page access, so they run the same in the browser and in the tests.
 *
 *   taxInputFromData(data, rules, opts)  api tax.get answer + the user's profile -> {incomes, deductions, profile}
 *   computeThaiTax(rules, input)         -> every step of the calculation, the tax, refund or payment, tips
 *   computeHalfYear(rules, data)         -> rough ภ.ง.ด.94 for rent/professional/business income of Jan–Jun
 */

const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;
const nonNeg = (n) => Math.max(0, r2(n));
/** A count from the profile: a whole number 0–20. */
const count = (v, max = 20) => Math.min(max, Math.max(0, Math.floor(Number(v) || 0)));
const taxMoney = (v) => Math.min(9999999999.99, nonNeg(v));

/** The profile as saved by the page, cleaned so a hand-edited or old one can't break the sums. */
function cleanTaxProfile(raw) {
  const p = raw && typeof raw === "object" ? raw : {};
  const obj = (v) => (v && typeof v === "object" && !Array.isArray(v) ? v : {});
  const income_override = {};
  for (const [code, v] of Object.entries(obj(p.income_override))) {
    if (!TAX_CODES_INCOME[code] || code === "exempt" || !v || typeof v !== "object") continue;
    if (v.gross === "" || v.gross === null || v.gross === undefined) continue;
    income_override[code] = { gross: taxMoney(v.gross), wht: taxMoney(v.wht) };
  }
  const extra = {};
  for (const [code, v] of Object.entries(obj(p.extra))) {
    if (TAX_CODES_DEDUCTION[code] && taxMoney(v) > 0) extra[code] = taxMoney(v);
  }
  return {
    spouse: p.spouse === true,
    children: count(p.children),
    children_bonus: count(p.children_bonus),
    parents: count(p.parents, 4),
    disabled: count(p.disabled),
    include_40_4: p.include_40_4 === true,
    pnd94_paid: taxMoney(p.pnd94_paid),
    income_override,
    extra,
  };
}

/**
 * The tax.get answer -> the figures computeThaiTax needs.
 * opts.project: scale this year's recorded income up to 12 months (a year still in progress), from the month of
 * the last entry. Income typed in from a 50 ทวิ (income_override) replaces what the book says for that kind.
 */
function taxInputFromData(data, rules, { project = false } = {}) {
  const profile = cleanTaxProfile(data.profile);
  const incomes = {};
  let unclassified = { gross: 0, count: 0 };
  for (const row of data.income_by_month || []) {
    if (!row.code) {
      unclassified = { gross: r2(unclassified.gross + row.gross), count: unclassified.count + row.count };
      continue;
    }
    const cur = incomes[row.code] || { gross: 0, wht: 0, count: 0, from: "book" };
    incomes[row.code] = { ...cur, gross: r2(cur.gross + row.gross), wht: r2(cur.wht + row.wht), count: cur.count + row.count };
  }
  const lastMonth = data.last_date ? Number(data.last_date.slice(5, 7)) : 12;
  const factor = project && lastMonth > 0 && lastMonth < 12 ? 12 / lastMonth : 1;
  if (factor !== 1) {
    for (const v of Object.values(incomes)) {
      v.gross = r2(v.gross * factor);
      v.wht = r2(v.wht * factor);
      v.projected = true;
    }
  }
  for (const [code, v] of Object.entries(profile.income_override)) {
    incomes[code] = { gross: v.gross, wht: v.wht, count: incomes[code]?.count || 0, from: "certificate" };
  }

  const deductions = {};
  const fromBook = {};
  const outOfWindow = {};
  for (const item of data.deduction_items || []) {
    const rule = rules.deductions[item.code];
    if (item.code === "easy_ereceipt" && rule && rule.from && (item.date < rule.from || item.date > rule.to)) {
      outOfWindow[item.code] = r2((outOfWindow[item.code] || 0) + item.amount);
      continue;
    }
    fromBook[item.code] = r2((fromBook[item.code] || 0) + item.amount);
  }
  for (const code of Object.keys(TAX_CODES_DEDUCTION)) {
    const total = r2((fromBook[code] || 0) + (profile.extra[code] || 0));
    if (total > 0) deductions[code] = total;
  }
  return { incomes, deductions, profile, unclassified, fromBook, outOfWindow, projected: factor !== 1 };
}

/** Progressive tax on net income, with each bracket's share. */
function progressiveTax(rules, net) {
  let tax = 0, lower = 0;
  const steps = [];
  for (const b of rules.brackets) {
    const part = Math.max(0, Math.min(net, b.upto) - lower);
    if (part > 0) {
      const t = part * b.rate;
      steps.push({ from: lower, to: Math.min(net, b.upto), rate: b.rate, amount: r2(part), tax: r2(t) });
      tax += t;
    }
    if (net <= b.upto) break;
    lower = b.upto;
  }
  return { tax: r2(tax), steps };
}

/** The rate the next baht of net income would be taxed at. */
function marginalRate(rules, net) {
  for (const b of rules.brackets) if (net < b.upto) return b.rate;
  return rules.brackets[rules.brackets.length - 1].rate;
}

/**
 * The whole calculation. Returns:
 *   income: [{code, gross, wht, included}], assessable, wages
 *   expenses: [{code, amount}], expense_total, after_expenses
 *   allowances: [{code, label, claimed, allowed, cap?, note?}], allowance_total
 *   donations: same shape; net_income
 *   tax1 (progressive, with steps), tax2 (0.5% method or null), method, tax
 *   wht, pnd94_paid, balance (> 0 to pay, < 0 refund), marginal_rate
 *   tips: [{code, label, room, saving}] — allowances with room left and the tax they would save
 */
function computeThaiTax(rules, input) {
  const p = input.profile || cleanTaxProfile({});
  const claimed = (code) => nonNeg(input.deductions?.[code] || 0);
  const D = rules.deductions;

  /* 1. income */
  const income = [];
  for (const code of Object.keys(TAX_CODES_INCOME)) {
    const v = input.incomes?.[code];
    if (!v || !(v.gross > 0)) continue;
    const included = code !== "exempt" && (code !== "40_4" || p.include_40_4);
    income.push({ code, gross: r2(v.gross), wht: r2(v.wht || 0), included, from: v.from || "book", projected: Boolean(v.projected) });
  }
  const inc = income.filter((x) => x.included);
  const assessable = r2(inc.reduce((s, x) => s + x.gross, 0));
  const gross = (code) => inc.find((x) => x.code === code)?.gross || 0;
  const wages = gross("40_1");

  /* 2. expenses (ค่าใช้จ่าย) */
  const expenses = [];
  const shared = {};
  for (const x of inc) {
    const rule = rules.expenses[x.code];
    if (!rule || !rule.rate) continue;
    let amount = x.gross * rule.rate;
    if (rule.shared) {
      const used = shared[rule.shared] || 0;
      amount = Math.min(amount, rule.cap - used);
      shared[rule.shared] = used + amount;
    } else if (rule.cap) {
      amount = Math.min(amount, rule.cap);
    }
    expenses.push({ code: x.code, rate: rule.rate, amount: nonNeg(amount) });
  }
  const expense_total = r2(expenses.reduce((s, x) => s + x.amount, 0));
  const after_expenses = nonNeg(assessable - expense_total);

  /* 3. allowances (ค่าลดหย่อน) */
  const A = rules.allowances;
  const allowances = [];
  const add = (code, label, c, allowed, extra = {}) => {
    if (c > 0 || allowed > 0) allowances.push({ code, label, claimed: r2(c), allowed: nonNeg(allowed), ...extra });
  };
  add("personal", "ค่าลดหย่อนส่วนตัว", A.personal, A.personal);
  if (p.spouse) add("spouse", "คู่สมรสไม่มีเงินได้", A.spouse, A.spouse);
  if (p.children) add("children", `บุตร ${p.children} คน`, p.children * A.child, p.children * A.child);
  if (p.children_bonus) add("children_bonus", `บุตรคนที่ 2 ขึ้นไป เกิดปี 2561 เป็นต้นไป ${p.children_bonus} คน`,
    p.children_bonus * A.child_bonus, p.children_bonus * A.child_bonus);
  if (p.parents) add("parents", `อุปการะพ่อแม่ ${p.parents} คน`, p.parents * A.parent, Math.min(p.parents, A.parent_max) * A.parent);
  if (p.disabled) add("disabled", `อุปการะคนพิการ ${p.disabled} คน`, p.disabled * A.disabled, p.disabled * A.disabled);

  const capped = (code, base = assessable) => {
    const rule = D[code];
    if (!rule) return 0;
    let lim = rule.cap ?? Infinity;
    if (rule.rate) lim = Math.min(lim, (rule.of === "wages" ? wages : base) * rule.rate);
    return Math.min(claimed(code), lim);
  };
  const label = (code) => TAX_CODES_DEDUCTION[code].label;
  const capNote = (code) => {
    const rule = D[code];
    if (!rule) return "";
    const parts = [];
    if (rule.rate) parts.push(`${Math.round(rule.rate * 100)}% ของ${rule.of === "wages" ? "ค่าจ้าง" : "เงินได้"}`);
    if (rule.cap) parts.push(`ไม่เกิน ${rule.cap.toLocaleString("en-US")}`);
    return parts.join(" ");
  };

  add("social_security", label("social_security"), claimed("social_security"), capped("social_security"), { note: capNote("social_security") });
  const life = capped("life_insurance");
  add("life_insurance", label("life_insurance"), claimed("life_insurance"), life, { note: capNote("life_insurance") });
  const health = Math.min(capped("health_insurance"), Math.max(0, D.life_health_total - life));
  add("health_insurance", label("health_insurance"), claimed("health_insurance"), health,
    { note: `${capNote("health_insurance")} และรวมกับประกันชีวิตไม่เกิน ${D.life_health_total.toLocaleString("en-US")}` });
  add("parent_health_insurance", label("parent_health_insurance"), claimed("parent_health_insurance"),
    capped("parent_health_insurance"), { note: capNote("parent_health_insurance") });

  // pension insurance may first use what is left of the 100,000 life-insurance allowance, then its own 15% / 200,000
  const lifeRoom = Math.max(0, D.life_health_total - life - health);
  const pensionClaim = claimed("pension_insurance");
  const pensionViaLife = Math.min(pensionClaim, lifeRoom);
  const pensionOwn = Math.min(pensionClaim - pensionViaLife, Math.min(D.pension_insurance.cap, assessable * D.pension_insurance.rate));

  // the retirement group shares 500,000; fill it in a fixed order (employer funds first, own purchases last)
  let groupLeft = D.retirement_total;
  const group = {};
  for (const code of ["pvd", "gpf", "nsf", "pension_insurance", "rmf", "ssf"]) {
    const want = code === "pension_insurance" ? pensionOwn : capped(code);
    group[code] = Math.min(want, groupLeft);
    groupLeft -= group[code];
  }
  for (const code of ["pvd", "gpf", "nsf", "pension_insurance", "rmf", "ssf"]) {
    const allowed = code === "pension_insurance" ? pensionViaLife + group[code] : group[code];
    add(code, label(code), claimed(code), allowed, {
      note: `${capNote(code)}${code === "pension_insurance" ? " (ใช้สิทธิประกันชีวิตที่เหลือก่อน)" : ""} · กลุ่มเกษียณรวมไม่เกิน ${D.retirement_total.toLocaleString("en-US")}`,
    });
  }
  add("thai_esg", label("thai_esg"), claimed("thai_esg"), capped("thai_esg"), { note: capNote("thai_esg") });
  add("home_loan_interest", label("home_loan_interest"), claimed("home_loan_interest"), capped("home_loan_interest"), { note: capNote("home_loan_interest") });
  add("prenatal", label("prenatal"), claimed("prenatal"), capped("prenatal"), { note: capNote("prenatal") });
  if (claimed("easy_ereceipt") > 0) {
    const rule = D.easy_ereceipt || {};
    const ok = rule.cap !== null && rule.cap !== undefined;
    add("easy_ereceipt", label("easy_ereceipt"), claimed("easy_ereceipt"), ok ? Math.min(claimed("easy_ereceipt"), rule.cap) : 0, {
      note: ok ? `ไม่เกิน ${rule.cap.toLocaleString("en-US")}${rule.from ? ` ซื้อ ${rule.from} ถึง ${rule.to}` : ""}` : "ยังไม่มีมาตรการที่ยืนยันสำหรับปีนี้",
    });
  }
  add("donation_political", label("donation_political"), claimed("donation_political"), capped("donation_political"), { note: capNote("donation_political") });
  const allowance_total = r2(allowances.reduce((s, x) => s + x.allowed, 0));

  /* 4. donations: education/hospital ×2 first, then general; each within 10% of what is left */
  const before_donation = nonNeg(after_expenses - allowance_total);
  const donations = [];
  const dd = claimed("donation_double");
  const ddAllowed = Math.min(dd * 2, before_donation * D.donation_rate);
  if (dd > 0) donations.push({ code: "donation_double", label: label("donation_double"), claimed: dd, allowed: nonNeg(ddAllowed),
    note: "หักได้ 2 เท่าของที่จ่าย ไม่เกิน 10% ของเงินได้หลังหักค่าใช้จ่ายและค่าลดหย่อน" });
  const dg = claimed("donation");
  const dgAllowed = Math.min(dg, (before_donation - ddAllowed) * D.donation_rate);
  if (dg > 0) donations.push({ code: "donation", label: label("donation"), claimed: dg, allowed: nonNeg(dgAllowed),
    note: "ไม่เกิน 10% ของเงินได้หลังหักค่าลดหย่อนและเงินบริจาค 2 เท่า" });
  const donation_total = r2(donations.reduce((s, x) => s + x.allowed, 0));
  const net_income = nonNeg(before_donation - donation_total);

  /* 5. tax */
  const tax1 = progressiveTax(rules, net_income);
  const other = r2(inc.filter((x) => x.code !== "40_1").reduce((s, x) => s + x.gross, 0));
  let tax2 = null;
  if (other >= rules.method2.threshold) tax2 = r2(other * rules.method2.rate);
  const useMethod2 = tax2 !== null && tax2 > rules.method2.exempt_upto && tax2 > tax1.tax;
  const tax = useMethod2 ? tax2 : tax1.tax;
  const wht = r2(inc.reduce((s, x) => s + x.wht, 0));
  const balance = r2(tax - wht - p.pnd94_paid);

  /* 6. tips: allowances with room left, and what using all of it would save */
  const tips = [];
  if (!useMethod2 && tax1.tax > 0) {
    const room = {
      ssf: Math.min(Math.min(D.ssf.cap, assessable * D.ssf.rate) - group.ssf, groupLeft),
      rmf: Math.min(Math.min(D.rmf.cap, assessable * D.rmf.rate) - group.rmf, groupLeft),
      thai_esg: Math.min(D.thai_esg.cap, assessable * D.thai_esg.rate) - capped("thai_esg"),
      life_insurance: D.life_insurance.cap - life - health,
      health_insurance: Math.min(D.health_insurance.cap - health, D.life_health_total - life - health),
    };
    for (const [code, r] of Object.entries(room)) {
      const left = nonNeg(r);
      if (left < 1) continue;
      // donations shrink when net income does; recompute roughly by taking the room off the net income
      const saving = r2(tax1.tax - progressiveTax(rules, Math.max(0, net_income - left)).tax);
      if (saving >= 1) tips.push({ code, label: label(code), room: left, saving });
    }
    tips.sort((a, b) => b.saving - a.saving);
  }

  return {
    year: rules.year, income, assessable, wages, other_income: other,
    expenses, expense_total, after_expenses,
    allowances, allowance_total, before_donation, donations, donation_total, net_income,
    tax1: tax1.tax, steps: tax1.steps, tax2, method: useMethod2 ? 2 : 1, tax,
    wht, pnd94_paid: p.pnd94_paid, balance, marginal_rate: marginalRate(rules, net_income),
    form: inc.some((x) => x.code !== "40_1") ? "ภ.ง.ด.90" : "ภ.ง.ด.91",
    tips,
  };
}

/**
 * ภ.ง.ด.94 (half-year return, due 30 September) for 40(5)–40(8) income received January–June.
 * Personal and family allowances are halved; insurance, home-loan interest and donations paid in those months
 * count up to half their yearly caps. A rough estimate to know whether a half-year return will cost anything.
 */
function computeHalfYear(rules, data) {
  const p = cleanTaxProfile(data.profile);
  const codes = ["40_5", "40_6", "40_7", "40_8"];
  const incomes = {};
  for (const row of data.income_by_month || []) {
    if (!codes.includes(row.code) || row.month > 6) continue;
    const cur = incomes[row.code] || { gross: 0, wht: 0 };
    incomes[row.code] = { gross: r2(cur.gross + row.gross), wht: r2(cur.wht + row.wht) };
  }
  const total = r2(Object.values(incomes).reduce((s, x) => s + x.gross, 0));
  if (!(total > 0)) return null;
  const half = (rule) => (rule ? { ...rule, cap: rule.cap ? rule.cap / 2 : rule.cap } : rule);
  const D = rules.deductions;
  const halfRules = {
    ...rules,
    allowances: Object.fromEntries(Object.entries(rules.allowances).map(([k, v]) => [k, k === "parent_max" ? v : v / 2])),
    deductions: {
      ...D,
      social_security: half(D.social_security), life_insurance: half(D.life_insurance), health_insurance: half(D.health_insurance),
      life_health_total: D.life_health_total / 2, parent_health_insurance: half(D.parent_health_insurance),
      home_loan_interest: half(D.home_loan_interest), prenatal: half(D.prenatal),
    },
    method2: { ...rules.method2, threshold: rules.method2.threshold / 2 },
  };
  const deductions = {};
  for (const item of data.deduction_items || []) {
    if (item.date.slice(5, 7) > "06") continue;
    if (!["social_security", "life_insurance", "health_insurance", "parent_health_insurance", "home_loan_interest",
      "prenatal", "donation", "donation_double", "donation_political"].includes(item.code)) continue;
    deductions[item.code] = r2((deductions[item.code] || 0) + item.amount);
  }
  const result = computeThaiTax(halfRules, { incomes, deductions, profile: { ...p, pnd94_paid: 0, include_40_4: false } });
  return { ...result, half_year: true };
}
