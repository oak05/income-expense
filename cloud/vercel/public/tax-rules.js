"use strict";
/*
 * Thai personal income tax rules, one entry per tax year (= calendar year, ค.ศ.; the return is filed by
 * 31 March of the next year). The numbers come from the Revenue Department's published allowances for each year.
 * A new year is a copy of the last one with what changed. A cap of null means "not confirmed for this year": the
 * page shows the spending but does not deduct it.
 *
 * Sources checked December 2026: rd.go.th allowance list, plus 2569 summaries (Thai ESG 30% / 300,000 for 2567–2569,
 * social security 10,500 for 2569 after the wage ceiling rose to 17,500, Easy e-Receipt 2.0 50,000 for
 * 16 Jan – 28 Feb 2568, none announced for 2569).
 */

const TAX_CODES_INCOME = {
  "40_1": { label: "40(1) เงินเดือน ค่าจ้าง โบนัส", short: "40(1) เงินเดือน" },
  "40_2": { label: "40(2) ค่าจ้างทำงาน ค่าธรรมเนียม ค่านายหน้า (ฟรีแลนซ์)", short: "40(2) ฟรีแลนซ์" },
  "40_3": { label: "40(3) ค่าลิขสิทธิ์ ค่ากู๊ดวิลล์", short: "40(3) ลิขสิทธิ์" },
  "40_4": { label: "40(4) ดอกเบี้ย เงินปันผล (เลือกไม่รวมได้ ถ้าถูกหักภาษีไว้แล้ว)", short: "40(4) ดอกเบี้ย/ปันผล" },
  "40_5": { label: "40(5) ค่าเช่าทรัพย์สิน", short: "40(5) ค่าเช่า" },
  "40_6": { label: "40(6) วิชาชีพอิสระ (แพทย์ ทนาย วิศวกร สถาปนิก บัญชี ศิลปกรรม)", short: "40(6) วิชาชีพอิสระ" },
  "40_7": { label: "40(7) รับเหมาที่ผู้รับเหมาจัดหาสัมภาระเอง", short: "40(7) รับเหมา" },
  "40_8": { label: "40(8) ธุรกิจ การค้า ขายของ และเงินได้อื่น", short: "40(8) ธุรกิจ/ขายของ" },
  exempt: { label: "ไม่ต้องเสียภาษี (เงินได้ที่ได้รับยกเว้น)", short: "ยกเว้นภาษี" },
};

const TAX_CODES_DEDUCTION = {
  social_security: { label: "เงินสมทบประกันสังคม", group: "insurance" },
  life_insurance: { label: "เบี้ยประกันชีวิต (สัญญา 10 ปีขึ้นไป)", group: "insurance" },
  health_insurance: { label: "เบี้ยประกันสุขภาพตัวเอง", group: "insurance" },
  parent_health_insurance: { label: "เบี้ยประกันสุขภาพพ่อแม่", group: "insurance" },
  pension_insurance: { label: "เบี้ยประกันชีวิตแบบบำนาญ", group: "retirement" },
  pvd: { label: "กองทุนสำรองเลี้ยงชีพ (PVD)", group: "retirement" },
  gpf: { label: "กองทุนบำเหน็จบำนาญข้าราชการ (กบข.)", group: "retirement" },
  nsf: { label: "กองทุนการออมแห่งชาติ (กอช.)", group: "retirement" },
  ssf: { label: "กองทุนรวมเพื่อการออม (SSF)", group: "retirement" },
  rmf: { label: "กองทุนรวมเพื่อการเลี้ยงชีพ (RMF)", group: "retirement" },
  thai_esg: { label: "กองทุน Thai ESG / ESGX", group: "invest" },
  home_loan_interest: { label: "ดอกเบี้ยเงินกู้ซื้อบ้าน", group: "other" },
  prenatal: { label: "ค่าฝากครรภ์และคลอดบุตร", group: "other" },
  easy_ereceipt: { label: "Easy e-Receipt (ซื้อสินค้า/บริการที่มีใบกำกับภาษีอิเล็กทรอนิกส์)", group: "other" },
  donation_double: { label: "บริจาคการศึกษา กีฬา โรงพยาบาลรัฐ (หักได้ 2 เท่า)", group: "donation" },
  donation: { label: "เงินบริจาคทั่วไป", group: "donation" },
  donation_political: { label: "บริจาคพรรคการเมือง", group: "donation" },
};

const TAX_RULES_2025 = {
  year: 2025,
  // net income up to `upto` is taxed at `rate` (ขั้นบันไดภาษี)
  brackets: [
    { upto: 150000, rate: 0 }, { upto: 300000, rate: 0.05 }, { upto: 500000, rate: 0.10 }, { upto: 750000, rate: 0.15 },
    { upto: 1000000, rate: 0.20 }, { upto: 2000000, rate: 0.25 }, { upto: 5000000, rate: 0.30 }, { upto: Infinity, rate: 0.35 },
  ],
  // ค่าใช้จ่ายแบบเหมา; 40(1) and 40(2) share one 100,000 cap
  expenses: {
    "40_1": { rate: 0.5, cap: 100000, shared: "40_1_2" },
    "40_2": { rate: 0.5, cap: 100000, shared: "40_1_2" },
    "40_3": { rate: 0.5, cap: 100000 },
    "40_4": { rate: 0 },
    "40_5": { rate: 0.3 },
    "40_6": { rate: 0.3 },
    "40_7": { rate: 0.6 },
    "40_8": { rate: 0.6 },
  },
  // the 0.5%-of-income method for 40(2)–40(8): used when that income reaches 120,000 and the result exceeds 5,000
  method2: { threshold: 120000, rate: 0.005, exempt_upto: 5000 },
  allowances: {
    personal: 60000,
    spouse: 60000, // spouse with no income, married by law
    child: 30000,
    child_bonus: 60000, // second child onwards born in 2561 (2018) or later
    parent: 30000, // each parent 60+ with income under 30,000; at most 4 (own and spouse's)
    parent_max: 4,
    disabled: 60000,
  },
  deductions: {
    social_security: { cap: 9000 },
    life_insurance: { cap: 100000 },
    health_insurance: { cap: 25000 },
    life_health_total: 100000,
    parent_health_insurance: { cap: 15000 },
    pension_insurance: { rate: 0.15, cap: 200000 },
    pvd: { rate: 0.15, of: "wages", cap: 500000 },
    gpf: { rate: 0.3, of: "wages", cap: 500000 },
    nsf: { cap: 30000 },
    ssf: { rate: 0.3, cap: 200000 },
    rmf: { rate: 0.3, cap: 500000 },
    retirement_total: 500000,
    thai_esg: { rate: 0.3, cap: 300000 },
    home_loan_interest: { cap: 100000 },
    prenatal: { cap: 60000 },
    easy_ereceipt: { cap: 50000, from: "2025-01-16", to: "2025-02-28" },
    donation_political: { cap: 10000 },
    donation_rate: 0.1, // donations: at most 10% of income after expenses and allowances
  },
  notes: [
    "Easy e-Receipt 2.0: ซื้อ 16 ม.ค. – 28 ก.พ. 2568 ลดหย่อนได้ไม่เกิน 50,000 บาท (เกิน 30,000 ต้องเป็นสินค้าชุมชน/OTOP/วิสาหกิจเพื่อสังคม)",
    "Thai ESGX (เงินลงทุนใหม่ปี 2568) มีวงเงินแยกอีก 300,000 บาท — ระบบนี้นับรวมไว้กับ Thai ESG",
  ],
};

const TAX_RULES = {
  2025: TAX_RULES_2025,
  2026: {
    ...TAX_RULES_2025,
    year: 2026,
    deductions: {
      ...TAX_RULES_2025.deductions,
      social_security: { cap: 10500 }, // 875 × 12 after the wage ceiling rose to 17,500 baht
      easy_ereceipt: { cap: null }, // no programme confirmed for 2569 when these rules were written
    },
    notes: [
      "ยังไม่มีมาตรการ Easy e-Receipt ที่ยืนยันสำหรับปี 2569 — รายการที่ติดป้ายไว้จะแสดงแต่ไม่นำมาหัก",
      "Thai ESG และ ESGX (เงินลงทุนใหม่) ใช้วงเงินรวมกันไม่เกิน 300,000 บาท",
    ],
  },
};

/** The rules for a year; a year with none uses the closest one and says so. */
function taxRulesFor(year) {
  if (TAX_RULES[year]) return { rules: TAX_RULES[year], exact: true };
  const years = Object.keys(TAX_RULES).map(Number).sort((a, b) => a - b);
  const pick = year < years[0] ? years[0] : years[years.length - 1];
  return { rules: { ...TAX_RULES[pick], year }, exact: false, from: pick };
}
