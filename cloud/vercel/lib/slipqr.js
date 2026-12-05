/**
 * The small QR code on a Thai bank transfer slip (Bank of Thailand "slip verification" format).
 * It is EMVCo-style tag-length-value: tag 00 holds the API id (00), the sending bank's code (01) and the
 * transaction reference (02); tag 51 is the country ("TH"); tag 91 is a CRC-16 of everything before its value.
 * The amount is NOT in it, so the reference is only used to recognise a slip that was already saved.
 *
 * Example: 0041000600000101030040220014242082547BPM049885102TH9104xxxx
 */

/** Tag-length-value pairs, or null when the text does not split cleanly into them. */
export function parseTlv(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (i + 4 > text.length) return null;
    const tag = text.slice(i, i + 2);
    const len = Number(text.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(tag) || !/^\d{2}$/.test(text.slice(i + 2, i + 4)) || i + 4 + len > text.length) return null;
    out.push({ tag, value: text.slice(i + 4, i + 4 + len), start: i });
    i += 4 + len;
  }
  return out;
}

/** CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF), as 4 upper-case hex digits — the EMVCo QR checksum. */
export function crc16(text) {
  let crc = 0xffff;
  for (const byte of Buffer.from(text, "utf8")) {
    crc ^= byte << 8;
    for (let b = 0; b < 8; b++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

/**
 * QR text -> {bank, ref} for a slip-verification code, or null for anything else (a PromptPay payment QR,
 * a shop's QR, a damaged read). `ref` is upper-case letters and digits.
 */
export function parseSlipQr(raw) {
  const text = String(raw ?? "").trim();
  if (!text || text.length > 512) return null;
  const top = parseTlv(text);
  if (!top) return null;
  const tags = Object.fromEntries(top.map((t) => [t.tag, t]));
  if (!tags["00"] || tags["51"]?.value !== "TH") return null;
  if (tags["00"].value.startsWith("01")) return null; // "000201…" = a payment QR (payload format indicator)
  const crc = tags["91"];
  if (crc && crc.value.toUpperCase() !== crc16(text.slice(0, crc.start + 4))) return null;
  const inner = parseTlv(tags["00"].value);
  if (!inner) return null;
  const sub = Object.fromEntries(inner.map((t) => [t.tag, t.value]));
  const ref = String(sub["02"] || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z0-9]{6,40}$/.test(ref)) return null;
  return { bank: /^\d{3}$/.test(sub["01"] || "") ? sub["01"] : "", ref };
}

const REF_LABEL = /(เลขที่รายการ|รหัสอ้างอิง|หมายเลขอ้างอิง|เลขที่อ้างอิง|เลขอ้างอิง|transaction\s*(?:id|no\.?|ref(?:erence)?)|\bref(?:erence)?\b\s*(?:no\.?|id|code)?)\s*[:：.]?\s*/i;

/**
 * A transaction reference printed on a slip ("เลขที่รายการ: 015320124512ABC1234"), for when the QR code could
 * not be read. Only long references with digits count, so a phone number or a short code is not mistaken for one.
 */
export function slipRefFromText(text) {
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const m = REF_LABEL.exec(line);
    if (!m) continue;
    let rest = line.slice(m.index + m[0].length);
    if (!rest.trim()) {
      // the value is often on the next line
      const lines = String(text).split(/\r?\n/);
      rest = lines[lines.indexOf(line) + 1] || "";
    }
    const token = (/^[A-Za-z0-9][A-Za-z0-9 -]{8,48}/.exec(rest.trim()) || [""])[0].replace(/[\s-]/g, "").toUpperCase();
    if (/^[A-Z0-9]{10,40}$/.test(token) && /\d{6}/.test(token)) return token;
  }
  return null;
}
