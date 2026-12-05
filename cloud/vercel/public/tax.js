"use strict";
/* Tax view: this year's Thai personal income tax from the book, the user's family details and figures typed in
   from tax documents (50 ทวิ, insurance certificates). The calculation itself is in tax-calc.js. */

const today0 = new Date();
const taxView = {
  // January–March is filing season for last year
  year: today0.getMonth() < 3 ? today0.getFullYear() - 1 : today0.getFullYear(),
  data: null,
  profile: {},
  project: false,
  saveTimer: null,
};
const be = (y) => y + 543;
const pct = (r) => `${Math.round(r * 100)}%`;

const ALLOWANCE_GROUPS = [
  ["ส่วนตัวและครอบครัว", ["personal", "spouse", "children", "children_bonus", "parents", "disabled"]],
  ["ประกันและประกันสังคม", ["social_security", "life_insurance", "health_insurance", "parent_health_insurance"]],
  ["กองทุนเพื่อการเกษียณ (รวมกันไม่เกิน 500,000)", ["pvd", "gpf", "nsf", "pension_insurance", "rmf", "ssf"]],
  ["การลงทุนและอื่นๆ", ["thai_esg", "home_loan_interest", "prenatal", "easy_ereceipt"]],
  ["เงินบริจาค", ["donation_double", "donation", "donation_political"]],
];
const FAMILY_LABEL = {
  personal: "ค่าลดหย่อนส่วนตัว", spouse: "คู่สมรสไม่มีเงินได้", children: "บุตร", children_bonus: "บุตรคนที่ 2+ เกิดปี 2561 ขึ้นไป",
  parents: "อุปการะพ่อแม่", disabled: "อุปการะคนพิการ",
};

async function loadTaxView() {
  const year = taxView.year;
  $("#tax-year-text").textContent = `ปีภาษี ${be(year)}`;
  $("#tax-next").disabled = year >= today0.getFullYear();
  try {
    const data = await rpc("tax.get", { year });
    if (year !== taxView.year) return;
    taxView.data = data;
    taxView.profile = data.profile && typeof data.profile === "object" ? structuredClone(data.profile) : {};
    renderTaxInputs();
    renderTaxResults();
  } catch (e) {
    toast(e.message, true);
  }
}

$("#tax-prev").addEventListener("click", () => { taxView.year--; loadTaxView(); });
$("#tax-next").addEventListener("click", () => { taxView.year++; loadTaxView(); });
$("#tax-project").addEventListener("change", (e) => { taxView.project = e.target.checked; renderTaxInputs(); renderTaxResults(); });
$("#tax-print").addEventListener("click", () => window.print());

function currentTaxInput() {
  const { rules, exact, from } = taxRulesFor(taxView.year);
  const data = { ...taxView.data, profile: taxView.profile };
  const input = taxInputFromData(data, rules, { project: taxView.project });
  return { rules, exact, from, data, input, result: computeThaiTax(rules, input) };
}

/** What the book says per kind of income, before any 50 ทวิ figures replace it. */
function bookIncome() {
  const out = {};
  for (const row of taxView.data.income_by_month || []) {
    if (!row.code) continue;
    const cur = out[row.code] || { gross: 0, wht: 0, count: 0 };
    out[row.code] = { gross: cur.gross + row.gross, wht: cur.wht + row.wht, count: cur.count + row.count };
  }
  return out;
}

const moneyInput = (value, attrs) => `<input class="input num tax-input" inputmode="decimal" placeholder="—" value="${value ? Number(value).toFixed(2) : ""}" ${attrs}>`;

/* ---------------- inputs (rendered when the year loads, so typing never loses focus) ---------------- */
function renderTaxInputs() {
  const { input } = currentTaxInput();
  const p = taxView.profile;
  const year = taxView.year;
  const isThisYear = year === today0.getFullYear();
  const lastMonth = taxView.data.last_date ? Number(taxView.data.last_date.slice(5, 7)) : 12;
  $("#tax-project-wrap").hidden = !(isThisYear && lastMonth < 12);
  $("#tax-project").checked = taxView.project;

  // income
  const book = bookIncome();
  const override = (p.income_override && typeof p.income_override === "object") ? p.income_override : {};
  const codes = Object.keys(TAX_CODES_INCOME).filter((c) => c !== "exempt" && (book[c] || override[c]));
  const unused = Object.keys(TAX_CODES_INCOME).filter((c) => c !== "exempt" && !codes.includes(c));
  $("#tax-income").innerHTML = `<thead><tr><th>ประเภทเงินได้</th><th class="num">จากสมุด</th><th class="num">หัก ณ ที่จ่าย</th>
      <th class="num">ตาม 50 ทวิ (ถ้ามี)</th><th class="num">ภาษีที่ถูกหัก (50 ทวิ)</th></tr></thead>
    <tbody>${codes.map((c) => {
      const b = book[c];
      const o = override[c] || {};
      const projected = input.incomes[c]?.projected ? ` <span class="tag">ประมาณทั้งปี ฿${fmt(input.incomes[c].gross)}</span>` : "";
      return `<tr>
        <th scope="row">${esc(TAX_CODES_INCOME[c].label)}${c === "40_4" && !p.include_40_4 ? ' <span class="tag">ไม่นำมารวม</span>' : ""}</th>
        <td class="num" data-label="จากสมุด">${b ? baht(b.gross) : "—"}${b ? `<small>${b.count} รายการ</small>` : ""}${projected}</td>
        <td class="num" data-label="หัก ณ ที่จ่าย">${b?.wht ? baht(b.wht) : "—"}</td>
        <td data-label="ตาม 50 ทวิ">${moneyInput(o.gross, `data-override="${c}" data-field="gross" aria-label="${esc(TAX_CODES_INCOME[c].short)} เงินได้ตาม 50 ทวิ"`)}</td>
        <td data-label="ภาษีที่ถูกหัก (50 ทวิ)">${moneyInput(o.wht, `data-override="${c}" data-field="wht" aria-label="${esc(TAX_CODES_INCOME[c].short)} ภาษีที่ถูกหักตาม 50 ทวิ"`)}</td>
      </tr>`;
    }).join("") || `<tr><td colspan="5" class="empty-line">ยังไม่มีรายรับที่ระบุประเภทเงินได้ในปีนี้ — ตั้งที่เมนู “หมวดหมู่” (เงินเดือน = 40(1), ฟรีแลนซ์ = 40(2) …)</td></tr>`}
    </tbody>
    <tfoot><tr><td colspan="5"><label class="add-income">เพิ่มเงินได้จากเอกสาร:
      <select class="input" id="tax-add-income"><option value="">เลือกประเภท…</option>${unused.map((c) => `<option value="${c}">${esc(TAX_CODES_INCOME[c].short)}</option>`).join("")}</select></label></td></tr></tfoot>`;
  const un = input.unclassified;
  $("#tax-unclassified").hidden = !un.count;
  $("#tax-unclassified").textContent = un.count
    ? `มีรายรับ ${baht(un.gross)} (${un.count} รายการ) ที่ยังไม่ได้ระบุประเภทเงินได้ จึงไม่ถูกนับ — ตั้งที่เมนู “หมวดหมู่” หรือในรายการนั้น (“ภาษีและการทำซ้ำ”)`
    : "";

  // allowances
  const extra = (p.extra && typeof p.extra === "object") ? p.extra : {};
  $("#tax-allow").innerHTML = `<thead><tr><th>รายการ</th><th class="num">จากสมุด</th><th class="num">เพิ่มเอง</th><th class="num">หักได้</th></tr></thead>`
    + ALLOWANCE_GROUPS.map(([title, list]) => `<tbody><tr class="group"><th colspan="4" scope="rowgroup">${esc(title)}</th></tr>
      ${list.map((code) => {
        const isFamily = code in FAMILY_LABEL;
        const label = isFamily ? FAMILY_LABEL[code] : TAX_CODES_DEDUCTION[code].label;
        const fromBook = isFamily ? "" : input.fromBook[code] ? baht(input.fromBook[code]) : "—";
        const outside = input.outOfWindow?.[code] ? `<small>นอกช่วงมาตรการ ${baht(input.outOfWindow[code])}</small>` : "";
        return `<tr data-allow-row="${code}">
          <th scope="row">${esc(label)}<small class="allow-note" data-allow-note="${code}"></small></th>
          <td class="num"${isFamily ? "" : ' data-label="จากสมุด"'}>${isFamily ? '<span class="muted">ตามข้อมูลด้านล่าง</span>' : fromBook}${outside}</td>
          <td${isFamily ? ' class="empty"' : ' data-label="เพิ่มเอง"'}>${isFamily ? "" : moneyInput(extra[code], `data-extra="${code}" aria-label="${esc(label)} เพิ่มเอง"`)}</td>
          <td class="num allow-val" data-label="หักได้" data-allow-val="${code}">—</td>
        </tr>`;
      }).join("")}</tbody>`).join("");

  // family
  const f = $("#tax-family");
  f.elements.spouse.checked = p.spouse === true;
  f.elements.include_40_4.checked = p.include_40_4 === true;
  for (const k of ["children", "children_bonus", "parents", "disabled"]) f.elements[k].value = p[k] ? String(p[k]) : "";
  f.elements.pnd94_paid.value = p.pnd94_paid ? Number(p.pnd94_paid).toFixed(2) : "";
}

/* ---------------- results (recomputed on every change) ---------------- */
function renderTaxResults() {
  const { rules, exact, from, data, result: r } = currentTaxInput();
  const year = taxView.year;
  const note = $("#tax-rules-note");
  const notes = [];
  if (!exact) notes.push(`ยังไม่มีกฎภาษีของปี ${be(year)} ในระบบ — คำนวณด้วยกฎปี ${be(from)} ไปก่อน`);
  note.hidden = !notes.length;
  note.textContent = notes.join(" ");

  // hero
  const isThisYear = year === today0.getFullYear();
  let label, value, sub = "";
  if (r.assessable <= 0) {
    label = "ยังไม่มีเงินได้ที่ระบุประเภทในปีนี้";
    value = "฿0.00";
  } else if (r.balance > 0) {
    label = "ต้องจ่ายภาษีเพิ่มตอนยื่นแบบ (ประมาณ)";
    value = baht(r.balance);
    if (isThisYear) {
      const monthsLeft = 12 - today0.getMonth() + 3; // until the end of March next year
      sub = `กันเงินไว้เดือนละ ${baht(Math.ceil(r.balance / monthsLeft))} จนถึงมีนาคม ${be(year + 1)}`;
    }
  } else if (r.balance < 0) {
    label = "ได้ภาษีคืน (ประมาณ)";
    value = baht(-r.balance);
    sub = "ยื่นแบบออนไลน์เพื่อขอคืน — คืนเร็วกว่าถ้าเอกสารครบ";
  } else {
    label = r.tax > 0 ? "ภาษีที่ถูกหักไว้พอดีกับภาษีทั้งปี" : "ไม่ต้องเสียภาษี";
    value = "฿0.00";
  }
  if (r.method === 2) sub = `คิดแบบ 0.5% ของเงินได้ 40(2)–40(8) (${baht(r.other_income)}) เพราะสูงกว่าแบบขั้นบันได` + (sub ? ` · ${sub}` : "");
  $("#tax-hero-label").textContent = label;
  $("#tax-hero-value").textContent = value;
  $("#tax-hero-value").classList.toggle("good", r.balance < 0);
  $("#tax-hero-note").textContent = sub || " ";
  $("#tax-total").textContent = baht(r.tax);
  $("#tax-wht").textContent = baht(r.wht + r.pnd94_paid);
  $("#tax-net").textContent = baht(r.net_income);
  $("#tax-rate").textContent = pct(r.marginal_rate);

  // tips
  $("#tax-tips-card").hidden = !r.tips.length;
  $("#tax-tips").innerHTML = r.tips.map((t) => `<li><span>${esc(t.label)}</span>
      <span class="num">ซื้อ/จ่ายเพิ่มได้อีก ${baht(t.room)} → ภาษีลดลงประมาณ <b>${baht(t.saving)}</b></span></li>`).join("");

  // allowance values
  const all = [...r.allowances, ...r.donations];
  for (const cell of $$("[data-allow-val]")) {
    const a = all.find((x) => x.code === cell.dataset.allowVal);
    cell.textContent = a && a.allowed ? baht(a.allowed) : "—";
    cell.classList.toggle("capped", Boolean(a && a.claimed > a.allowed + 0.004));
    cell.closest("tr").classList.toggle("zero", !a || (!a.allowed && !a.claimed));
  }
  for (const el of $$("[data-allow-note]")) {
    const a = all.find((x) => x.code === el.dataset.allowNote);
    const capped = a && a.claimed > a.allowed + 0.004 ? ` · ใส่ไว้ ${baht(a.claimed)} เกินสิทธิ` : "";
    el.textContent = a?.note || capped ? `${a?.note || ""}${capped}` : "";
  }

  // steps
  const line = (k, v, cls = "") => `<li class="${cls}"><span>${k}</span><span class="num">${v}</span></li>`;
  const exp = r.expenses.map((x) => `${TAX_CODES_INCOME[x.code].short} ${pct(x.rate)}`).join(", ");
  $("#tax-steps").innerHTML = line("เงินได้พึงประเมิน", baht(r.assessable))
    + line(`หัก ค่าใช้จ่าย${exp ? ` (${esc(exp)})` : ""}`, baht(-r.expense_total))
    + line("หัก ค่าลดหย่อน", baht(-r.allowance_total))
    + (r.donation_total ? line("หัก เงินบริจาค", baht(-r.donation_total)) : "")
    + line("เงินได้สุทธิ", baht(r.net_income), "strong")
    + r.steps.filter((s) => s.rate > 0).map((s) => line(`ขั้น ${fmt(s.from)}–${fmt(s.to)} × ${pct(s.rate)}`, baht(s.tax), "sub")).join("")
    + line("ภาษีแบบขั้นบันได", baht(r.tax1))
    + (r.tax2 !== null ? line(`ภาษีแบบ 0.5% ของเงินได้ 40(2)–40(8)${r.tax2 <= rules.method2.exempt_upto ? " (ไม่เกิน 5,000 ได้รับยกเว้น)" : ""}`, baht(r.tax2)) : "")
    + line(`ภาษีทั้งปี (${r.method === 2 ? "แบบ 0.5%" : "แบบขั้นบันได"})`, baht(r.tax), "strong")
    + line("หัก ภาษีหัก ณ ที่จ่าย", baht(-r.wht))
    + (r.pnd94_paid ? line("หัก ภาษีที่จ่ายกับ ภ.ง.ด.94", baht(-r.pnd94_paid)) : "")
    + line(r.balance >= 0 ? "ต้องชำระเพิ่ม" : "ได้คืน", baht(Math.abs(r.balance)), "strong");

  // half year
  const half = computeHalfYear(rules, data);
  $("#tax-94-card").hidden = !half;
  if (half) {
    $("#tax-94-text").textContent = `เงินได้ 40(5)–40(8) เดือนมกราคม–มิถุนายน ${baht(half.assessable)} · ภาษีครึ่งปีประมาณ ${baht(half.tax)}`
      + ` — ยื่น ภ.ง.ด.94 ภายใน 30 กันยายน ${be(year)} (ออนไลน์ถึงประมาณ 8 ตุลาคม) แล้วใส่ยอดที่จ่ายในช่อง “ภาษีที่จ่ายไปแล้วกับ ภ.ง.ด.94” เพื่อหักตอนยื่นปลายปี`;
  }

  // dates & documents
  const docs = [`<li><b>${r.form}</b> ปีภาษี ${be(year)}: ยื่นภายใน 31 มีนาคม ${be(year + 1)} (ยื่นออนไลน์ได้ถึงประมาณ 8 เมษายน)</li>`];
  if (half) docs.push(`<li><b>ภ.ง.ด.94</b> (เงินได้ครึ่งปีแรก): ยื่นภายใน 30 กันยายน ${be(year)}</li>`);
  if (r.income.some((x) => x.wht > 0)) docs.push("<li>หนังสือรับรองการหักภาษี ณ ที่จ่าย (50 ทวิ) จากนายจ้างและผู้จ่ายเงินทุกราย</li>");
  if (r.allowances.some((a) => ["life_insurance", "health_insurance", "pension_insurance", "parent_health_insurance"].includes(a.code) && a.claimed)) {
    docs.push("<li>หนังสือรับรองการชำระเบี้ยประกัน (บริษัทประกันส่งข้อมูลให้กรมสรรพากรได้ถ้ายินยอมไว้)</li>");
  }
  if (r.allowances.some((a) => ["ssf", "rmf", "thai_esg", "pvd"].includes(a.code) && a.claimed)) docs.push("<li>หนังสือรับรองการซื้อหน่วยลงทุน SSF / RMF / Thai ESG จาก บลจ.</li>");
  if (r.donations.length) docs.push("<li>เงินบริจาคผ่านระบบ e-Donation ถูกส่งเข้าระบบให้อัตโนมัติ — ที่ไม่ผ่านระบบต้องมีใบอนุโมทนาบัตร</li>");
  for (const n of rules.notes || []) docs.push(`<li class="muted">${esc(n)}</li>`);
  $("#tax-dates").innerHTML = docs.join("");
}

/* ---------------- editing: profile, 50 ทวิ figures, extra allowances ---------------- */
function saveTaxProfileSoon() {
  clearTimeout(taxView.saveTimer);
  $("#tax-saved-note").textContent = "กำลังบันทึก…";
  const year = taxView.year;
  const data = structuredClone(taxView.profile);
  taxView.saveTimer = setTimeout(async () => {
    try {
      await rpc("tax.profile_save", { year, data });
      if (year === taxView.year) $("#tax-saved-note").textContent = "บันทึกแล้ว";
    } catch (e) {
      $("#tax-saved-note").textContent = "";
      toast(e.message, true);
    }
  }, 600);
}

$("#tax-family").addEventListener("input", (e) => {
  const el = e.target;
  const p = taxView.profile;
  if (el.type === "checkbox") p[el.name] = el.checked;
  else if (el.name === "pnd94_paid") {
    const { amount, valid } = readAmount(el.value);
    if (!valid) return;
    p.pnd94_paid = amount || 0;
  } else p[el.name] = Math.max(0, Math.floor(Number(el.value) || 0));
  if (el.name === "include_40_4") renderTaxInputs();
  renderTaxResults();
  saveTaxProfileSoon();
});

$("#view-tax").addEventListener("change", (e) => {
  const el = e.target;
  const p = taxView.profile;
  if (el.id === "tax-add-income" && el.value) {
    p.income_override = { ...(p.income_override || {}), [el.value]: { gross: "", wht: "" } };
    renderTaxInputs();
    $(`[data-override="${el.value}"][data-field="gross"]`)?.focus();
    return;
  }
  if (!el.matches("[data-override], [data-extra]")) return;
  const { amount, valid } = readAmount(el.value);
  if (!valid) { el.classList.add("invalid"); return; }
  el.classList.remove("invalid");
  el.value = amount ? amount.toFixed(2) : "";
  if (el.dataset.override) {
    const code = el.dataset.override;
    const cur = { ...((p.income_override || {})[code] || {}) };
    cur[el.dataset.field] = amount ?? "";
    p.income_override = { ...(p.income_override || {}), [code]: cur };
    if (cur.gross === "" && !cur.wht) delete p.income_override[code];
  } else {
    p.extra = { ...(p.extra || {}) };
    if (amount) p.extra[el.dataset.extra] = amount;
    else delete p.extra[el.dataset.extra];
  }
  renderTaxResults();
  saveTaxProfileSoon();
});
