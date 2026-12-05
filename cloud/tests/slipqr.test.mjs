// The Thai bank-slip QR code and the printed transaction reference (vercel/lib/slipqr.js).
import { test } from "node:test";
import assert from "node:assert/strict";
import { crc16, parseSlipQr, parseTlv, slipRefFromText } from "../vercel/lib/slipqr.js";

const tlv = (tag, value) => tag + String(value.length).padStart(2, "0") + value;
/** A slip-verification payload as banks print it, with a correct checksum. */
function slipQr(bank, ref, { country = "TH", crc = true } = {}) {
  const body = tlv("00", tlv("00", "000001") + tlv("01", bank) + tlv("02", ref)) + tlv("51", country) + (crc ? "9104" : "");
  return crc ? body + crc16(body) : body;
}

test("crc16 is CRC-16/CCITT-FALSE", () => {
  assert.equal(crc16("123456789"), "29B1");
});

test("tag-length-value splitting", () => {
  assert.deepEqual(parseTlv("0002AB5102TH").map((t) => [t.tag, t.value]), [["00", "AB"], ["51", "TH"]]);
  assert.equal(parseTlv("0005AB"), null);
  assert.equal(parseTlv("0x02AB"), null);
});

test("a slip QR gives its bank and transaction reference", () => {
  assert.deepEqual(parseSlipQr(slipQr("004", "015320124512ABC1234")), { bank: "004", ref: "015320124512ABC1234" });
  assert.deepEqual(parseSlipQr(slipQr("014", "2025111612345678", { crc: false })), { bank: "014", ref: "2025111612345678" });
  assert.deepEqual(parseSlipQr("  " + slipQr("002", "abc123def456") + "\n"), { bank: "002", ref: "ABC123DEF456" });
});

test("other QR codes and damaged reads are not slips", () => {
  const good = slipQr("004", "015320124512ABC1234");
  assert.equal(parseSlipQr(good.slice(0, -1) + (good.at(-1) === "0" ? "1" : "0")), null, "checksum mismatch");
  assert.equal(parseSlipQr(slipQr("004", "015320124512ABC1234", { country: "US" })), null);
  assert.equal(parseSlipQr("00020101021129370016A000000677010111011300668123456785802TH53037646304ABCD"), null, "PromptPay payment QR");
  assert.equal(parseSlipQr("https://example.com/receipt/123"), null);
  assert.equal(parseSlipQr(slipQr("004", "12345")), null, "too short to be a reference");
  assert.equal(parseSlipQr(""), null);
  assert.equal(parseSlipQr(null), null);
  assert.equal(parseSlipQr("0".repeat(600)), null);
});

test("printed references are found next to their label", () => {
  assert.equal(slipRefFromText("โอนเงินสำเร็จ\nเลขที่รายการ: 015320124512ABC1234\nจำนวน 500.00 บาท"), "015320124512ABC1234");
  assert.equal(slipRefFromText("รหัสอ้างอิง\n2025 1116 1234 5678"), "2025111612345678");
  assert.equal(slipRefFromText("Transaction ID 0153-2012-4512"), "015320124512");
  assert.equal(slipRefFromText("Ref No. 202511160001234567"), "202511160001234567");
  assert.equal(slipRefFromText("โทร 02 123 4567\nรวม 500.00"), null);
  assert.equal(slipRefFromText("เลขที่รายการ: ABCDEFGHIJK"), null, "needs digits");
  assert.equal(slipRefFromText("Refund 1234567890"), null, "a word that starts with ref");
  assert.equal(slipRefFromText(""), null);
});
