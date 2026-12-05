"use strict";
/* Receipts page: shrink in the browser -> upload -> Google Drive OCR -> review -> running total -> save as expenses */

const MAX_UPLOAD_BYTES = 2 * 1024 * 1024; // Drive OCR limit, and it keeps the request under Vercel's 4.5 MB cap
const MAX_SOURCE_BYTES = 40 * 1024 * 1024;
const PDF_ICON = `<span class="pdf-icon">${icon("file")}<b>PDF</b></span>`;
const rs = {
  categories: [],
  accounts: [],
  slips: [], // {key, status: uploading|ready|error, name, file, localUrl, isPdf, data, error}
  queue: [],
  active: 0,
  seq: 0,
  timers: new Map(),
  pendingChanges: new Map(),
};

/* ---------------- loading ---------------- */
async function init() {
  try {
    const [cats, pending, accounts] = await Promise.all([rpc("categories.list"), rpc("receipts.list", { status: "pending" }),
      rpc("accounts.list")]);
    rs.categories = cats.filter((c) => c.type === "expense");
    rs.accounts = accounts.filter((a) => !a.archived);
    $("#rc-account").innerHTML = rs.accounts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
    $("#rc-account-wrap").hidden = rs.accounts.length < 2;
    rs.slips = pending.map((r) => ({ key: "r" + r.id, status: "ready", data: withUrls(r) }));
  } catch (e) {
    toast(e.message, true);
  }
  renderAll();
}

/* ---------------- adding files ---------------- */
function addFiles(files) {
  const list = [...files].filter((f) => f && f.size !== undefined);
  if (!list.length) return;
  for (const file of list) {
    const isPdf = file.type === "application/pdf" || /\.pdf$/i.test(file.name);
    const slip = { key: "u" + ++rs.seq, status: "uploading", name: file.name || "ใบเสร็จ", file, isPdf, localUrl: null };
    if (isPdf && file.size > MAX_UPLOAD_BYTES) {
      Object.assign(slip, { status: "error", error: "PDF ใหญ่เกิน 2 MB — ลองบันทึกเฉพาะหน้าที่มียอดรวม หรือถ่ายเป็นรูปแทน", file: null });
    } else if (file.size > MAX_SOURCE_BYTES) {
      Object.assign(slip, { status: "error", error: "ไฟล์ใหญ่เกิน 40 MB", file: null });
    } else {
      if (!isPdf && /^image\/(jpeg|png|webp|gif|bmp)$/.test(file.type)) slip.localUrl = URL.createObjectURL(file);
      rs.queue.push(slip);
    }
    rs.slips.unshift(slip);
  }
  renderAll();
  pump();
}

function pump() {
  while (rs.active < 2 && rs.queue.length) {
    const slip = rs.queue.shift();
    rs.active++;
    upload(slip).finally(() => { rs.active--; pump(); renderTape(); });
  }
  renderTape();
}

/** Receipt as the page uses it: where to load its picture and its original file from. */
function withUrls(r, thumbUrl = null) {
  r.file_url = receiptFileUrl(r.id);
  r.image_url = r.is_pdf ? null : thumbUrl || r.file_url;
  return r;
}

/** Photos from a phone are 3-12 MB; redraw them at most 2000 px wide as JPEG (this also drops location data). */
async function shrinkImage(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("เปิดรูปนี้ไม่ได้ — ถ้าเป็นไฟล์ HEIC ให้แปลงเป็น JPG ก่อน");
  }
  let edge = 2000, quality = 0.85;
  for (let attempt = 0; attempt < 6; attempt++) {
    const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff"; // transparent PNGs would otherwise turn black as JPEG
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= MAX_UPLOAD_BYTES) return blob;
    edge = Math.round(edge * 0.8);
    quality = Math.max(0.5, quality - 0.07);
  }
  throw new Error("ย่อรูปให้เล็กกว่า 2 MB ไม่ได้");
}

function toBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] || "");
    reader.onerror = () => reject(new Error("อ่านไฟล์ไม่ได้"));
    reader.readAsDataURL(blob);
  });
}

/* ---------------- slip QR code ---------------- */
let jsQrLoading = null;
/** jsQR (vendor/jsQR.js, Apache-2.0) is only fetched the first time a picture has to be searched for a QR code. */
function loadJsQr() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  jsQrLoading ||= new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = "/vendor/jsQR.js";
    s.onload = () => resolve(window.jsQR);
    s.onerror = () => { jsQrLoading = null; reject(new Error("jsQR")); };
    document.head.append(s);
  });
  return jsQrLoading;
}

/**
 * The text of a QR code in the picture, or "" — a Thai bank slip carries one with its transaction reference, which
 * lets the server spot a slip that was already saved. Uses the browser's own detector where there is one.
 * Tries the whole picture, then its lower half enlarged (the slip QR is small and sits near the bottom).
 */
async function readQr(file) {
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    return "";
  }
  const views = [
    { sx: 0, sy: 0, sw: bitmap.width, sh: bitmap.height, max: 1600 },
    { sx: 0, sy: Math.floor(bitmap.height / 2), sw: bitmap.width, sh: Math.ceil(bitmap.height / 2), max: 1600 },
  ];
  for (const v of views) {
    const scale = Math.min(2, v.max / Math.max(v.sw, v.sh));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(v.sw * scale));
    canvas.height = Math.max(1, Math.round(v.sh * scale));
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, v.sx, v.sy, v.sw, v.sh, 0, 0, canvas.width, canvas.height);
    if ("BarcodeDetector" in window && !readQr.noDetector) {
      try {
        const found = await new window.BarcodeDetector({ formats: ["qr_code"] }).detect(canvas);
        const slipLike = found.map((f) => f.rawValue).find((t) => /^00\d{2}/.test(t)) || found[0]?.rawValue;
        if (slipLike) return slipLike;
        continue;
      } catch {
        readQr.noDetector = true; // e.g. no QR support on this device: use jsQR from now on
      }
    }
    try {
      const jsQR = await loadJsQr();
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const code = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
      if (code?.data) return code.data;
    } catch {
      return ""; // no detector and no jsQR: the printed reference (read by OCR) still works
    }
  }
  return "";
}

async function upload(slip) {
  try {
    const qr = slip.isPdf ? "" : await readQr(slip.file);
    const blob = slip.isPdf ? slip.file : await shrinkImage(slip.file);
    const data = await rpc("receipts.upload", { name: slip.name, data: await toBase64(blob), ...(qr ? { qr } : {}) });
    // show the picture we already have instead of fetching it back from Drive
    slip.data = withUrls(data, slip.isPdf ? null : URL.createObjectURL(blob));
    slip.status = "ready";
  } catch (e) {
    slip.status = "error";
    slip.error = e.message;
  }
  if (slip.localUrl) URL.revokeObjectURL(slip.localUrl);
  slip.localUrl = null;
  slip.file = null;
  if (rs.slips.includes(slip)) replaceSlip(slip);
}

/* ---------------- rendering ---------------- */
function categoryOptions(selected) {
  const opts = rs.categories.map((c) => `<option value="${c.id}"${c.id === selected ? " selected" : ""}>${esc(c.name)}</option>`).join("");
  return (selected ? "" : '<option value="" selected disabled>เลือกหมวด</option>') + opts;
}

function slipHTML(slip) {
  if (slip.status === "uploading") {
    return `<li class="slip loading" data-key="${slip.key}">
      <div class="slip-thumb">${slip.localUrl ? `<img src="${slip.localUrl}" alt="">` : PDF_ICON}</div>
      <div class="slip-body">
        <p class="slip-name">${esc(slip.name)}</p>
        <p class="slip-status"><span class="spinner" aria-hidden="true"></span>กำลังอ่านใบเสร็จ…</p>
      </div></li>`;
  }
  if (slip.status === "error") {
    return `<li class="slip failed" data-key="${slip.key}">
      <div class="slip-thumb">${PDF_ICON}</div>
      <div class="slip-body">
        <p class="slip-name">${esc(slip.name)}</p>
        <p class="slip-flag">${icon("alert", "icon-sm")}${esc(slip.error)}</p>
        <div><button class="btn btn-sm btn-secondary" type="button" data-act="dismiss">นำออก</button></div>
      </div></li>`;
  }
  const d = slip.data;
  const cands = d.candidates.filter((v) => v !== d.amount).slice(0, 5);
  const label = d.merchant || d.original_name || "ใบเสร็จ";
  const dup = duplicateNote(d.duplicate);
  return `<li class="slip${d.included ? "" : " excluded"}" data-key="${slip.key}">
    <button type="button" class="slip-thumb" data-act="view" aria-label="${d.is_pdf ? "เปิดไฟล์ PDF" : "ดูรูปใบเสร็จ"} ${esc(label)}">
      ${d.image_url ? `<img src="${esc(d.image_url)}" alt="" loading="lazy">` : PDF_ICON}
    </button>
    <div class="slip-body">
      <div class="slip-top">
        <input class="slip-merchant" data-field="merchant" value="${esc(d.merchant)}" placeholder="ชื่อร้าน" maxlength="200" aria-label="ชื่อร้าน">
        <label class="switch slip-include"><input type="checkbox" role="switch" data-field="included"${d.included ? " checked" : ""}><span class="switch-track" aria-hidden="true"></span>รวมยอด</label>
      </div>
      <div class="slip-fields">
        <label class="field"><span class="field-label">ยอดรวม (บาท)</span>
          <input class="input slip-amount num${d.amount ? "" : " invalid"}" data-field="amount" inputmode="decimal" autocomplete="off"
                 value="${d.amount != null ? d.amount.toFixed(2) : ""}" placeholder="ใส่ยอด"></label>
        <label class="field"><span class="field-label">วันที่</span>
          <input class="input" type="date" data-field="date" value="${esc(d.date || "")}"></label>
        <label class="field"><span class="field-label">หมวดหมู่</span>
          <select class="input" data-field="category_id">${categoryOptions(d.category_id)}</select></label>
      </div>
      ${dup}
      ${cands.length ? `<div class="slip-cands"><span>ยอดอื่นที่พบ</span>${cands.map((v) =>
        `<button type="button" class="chip cand num" data-act="pick" data-v="${v}">฿${fmt(v)}</button>`).join("")}</div>` : ""}
      <div class="slip-foot">
        <button class="btn btn-sm btn-ghost danger-text" type="button" data-act="remove">${icon("trash", "icon-sm")}ลบใบนี้</button>
      </div>
    </div></li>`;
}

/** Why this receipt may already be in the book. */
function duplicateNote(dup) {
  if (!dup) return "";
  const when = dup.date ? new Intl.DateTimeFormat("th-TH", { day: "numeric", month: "short", year: "2-digit" }).format(parseISO(dup.date)) : "";
  if (dup.reason === "slip") {
    return `<p class="slip-flag dup">${icon("alert", "icon-sm")}สลิปนี้บันทึกไปแล้วเมื่อ ${esc(when)} (฿${fmt(dup.amount)}${dup.note ? ` · ${esc(dup.note)}` : ""}) — ไม่นับรวมยอดให้</p>`;
  }
  if (dup.reason === "slip_pending") return `<p class="slip-flag dup">${icon("alert", "icon-sm")}สลิปเดียวกันกับอีกใบที่รอตรวจอยู่ — ไม่นับรวมยอดให้</p>`;
  return `<p class="slip-flag maybe">${icon("alert", "icon-sm")}อาจซ้ำกับ “${esc(dup.note || "รายการ")}” ฿${fmt(dup.amount)} วันที่ ${esc(when)} ที่มีอยู่แล้ว</p>`;
}

function renderAll() {
  $("#slips").innerHTML = rs.slips.map(slipHTML).join("");
  $("#rc-empty").hidden = rs.slips.length > 0;
  $("#rc-toolbar").hidden = rs.slips.length === 0;
  renderTape();
}

function replaceSlip(slip) {
  const li = $(`#slips [data-key="${slip.key}"]`);
  if (!li) return renderAll();
  li.outerHTML = slipHTML(slip);
}

function readySlips() {
  return rs.slips.filter((s) => s.status === "ready");
}

function renderTape() {
  const ready = readySlips();
  const inc = ready.filter((s) => s.data.included);
  const uploading = rs.slips.filter((s) => s.status === "uploading").length;
  const missing = inc.filter((s) => !(s.data.amount > 0)).length;
  const sum = inc.reduce((t, s) => t + (s.data.amount > 0 ? s.data.amount : 0), 0);

  $("#slips-title").textContent = uploading && !ready.length ? `กำลังอ่าน ${uploading} ใบ…` : `รอตรวจ ${ready.length} ใบ`;
  $("#tape-lines").innerHTML = [...inc].reverse().map((s) => `<li>
      <span class="t-name">${esc(s.data.merchant || "ไม่มีชื่อร้าน")}</span>
      <span class="t-amt num${s.data.amount > 0 ? "" : " t-missing"}">${s.data.amount > 0 ? "฿" + fmt(s.data.amount) : "ยอดไม่ครบ"}</span>
    </li>`).join("") || `<li class="t-blank">ใบที่เลือกจะมาบวกกันที่นี่</li>`;
  $("#tape-count").textContent = `รวม ${inc.length} ใบ`;
  $("#tape-sum").textContent = fmt(sum);

  const byCat = new Map();
  for (const s of inc) {
    if (!(s.data.amount > 0)) continue;
    const c = rs.categories.find((x) => x.id === s.data.category_id);
    const key = c ? c.id : 0;
    const row = byCat.get(key) || { name: c ? c.name : "ยังไม่เลือกหมวด", color: c ? c.color : cssVar("--color-text-subtle"), total: 0 };
    row.total += s.data.amount;
    byCat.set(key, row);
  }
  $("#tape-cats").innerHTML = [...byCat.values()].sort((a, b) => b.total - a.total)
    .map((c) => `<li style="--c:${esc(c.color)}"><span><i></i>${esc(c.name)}</span><span class="num">฿${fmt(c.total)}</span></li>`).join("");

  const btn = $("#save-all");
  const noCat = inc.some((s) => !s.data.category_id);
  btn.disabled = inc.length === 0 || missing > 0 || noCat;
  btn.textContent = inc.length ? `บันทึก ${inc.length} ใบเป็นรายจ่าย` : "บันทึกเป็นรายจ่าย";
  const hints = [];
  if (uploading) hints.push(`กำลังอ่านอีก ${uploading} ใบ…`);
  if (missing) hints.push(`มี ${missing} ใบที่ยอดว่างหรือไม่ถูกต้อง แก้ยอดหรือเอาเครื่องหมาย “รวมยอด” ออกก่อน`);
  if (noCat) hints.push("เลือกหมวดหมู่ให้ครบทุกใบ");
  $("#tape-hint").textContent = hints.join(" · ") || "ลงสมุดบัญชีตามวันที่บนใบเสร็จ แนบรูปไว้ดูภายหลังได้";
}

/* ---------------- editing ---------------- */
function slipFromEl(el) {
  const li = el.closest(".slip");
  return li && rs.slips.find((s) => s.key === li.dataset.key);
}

function queueSave(slip, changes, delay = 500) {
  const id = slip.data.id;
  rs.pendingChanges.set(id, { ...(rs.pendingChanges.get(id) || {}), ...changes });
  clearTimeout(rs.timers.get(id));
  rs.timers.set(id, setTimeout(async () => {
    const body = rs.pendingChanges.get(id);
    rs.pendingChanges.delete(id);
    rs.timers.delete(id);
    try {
      await rpc("receipts.update", { id, ...body });
    } catch (e) {
      toast(e.message, true);
    }
  }, delay));
}

function cancelSave(id) {
  clearTimeout(rs.timers.get(id));
  rs.timers.delete(id);
  rs.pendingChanges.delete(id);
}

function applyField(slip, field, el) {
  const d = slip.data;
  if (field === "amount") {
    const { amount, valid } = readAmount(el.value);
    el.classList.toggle("invalid", amount === null);
    d.amount = amount; // invalid text clears the amount, which blocks saving until it is fixed
    if (valid) queueSave(slip, { amount: amount === null ? null : amount.toFixed(2) });
  } else if (field === "merchant") {
    d.merchant = el.value;
    queueSave(slip, { merchant: el.value });
  } else if (field === "date") {
    if (!el.value) return;
    d.date = el.value;
    queueSave(slip, { date: el.value }, 0);
  } else if (field === "category_id") {
    d.category_id = Number(el.value);
    queueSave(slip, { category_id: d.category_id }, 0);
  } else if (field === "included") {
    d.included = el.checked;
    el.closest(".slip").classList.toggle("excluded", !el.checked);
    queueSave(slip, { included: el.checked }, 0);
  }
  renderTape();
}

const slipsEl = $("#slips");
slipsEl.addEventListener("input", (e) => {
  const field = e.target.dataset.field;
  const slip = slipFromEl(e.target);
  if (field && slip?.data && (field === "amount" || field === "merchant")) applyField(slip, field, e.target);
});
slipsEl.addEventListener("change", (e) => {
  const field = e.target.dataset.field;
  const slip = slipFromEl(e.target);
  if (!field || !slip?.data) return;
  if (field === "amount") {
    const { amount } = readAmount(e.target.value);
    if (amount !== null) e.target.value = amount.toFixed(2); // show "45+60" as 105.00
  }
  if (field !== "merchant") applyField(slip, field, e.target);
});
slipsEl.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-act]");
  if (!btn) return;
  const slip = slipFromEl(btn);
  if (!slip) return;
  const act = btn.dataset.act;
  if (act === "view") {
    if (slip.data.is_pdf) { window.open(slip.data.file_url, "_blank", "noopener"); return; }
    $("#viewer-img").src = slip.data.image_url;
    $("#viewer-img").alt = `ใบเสร็จ ${slip.data.merchant || ""}`;
    $("#viewer-title").textContent = slip.data.merchant || slip.data.original_name || "ใบเสร็จ";
    $("#viewer-open").href = slip.data.file_url;
    $("#viewer").showModal();
  } else if (act === "pick") {
    const input = btn.closest(".slip").querySelector('[data-field="amount"]');
    input.value = Number(btn.dataset.v).toFixed(2);
    applyField(slip, "amount", input);
  } else if (act === "dismiss") {
    rs.slips = rs.slips.filter((s) => s !== slip);
    renderAll();
  } else if (act === "remove") {
    if (!confirm(`ลบใบเสร็จ “${slip.data.merchant || slip.data.original_name || "ไม่มีชื่อ"}” ?`)) return;
    try {
      cancelSave(slip.data.id);
      await rpc("receipts.delete", { id: slip.data.id });
      rs.slips = rs.slips.filter((s) => s !== slip);
      renderAll();
      toast("ลบใบเสร็จแล้ว");
    } catch (err) {
      toast(err.message, true);
    }
  }
});

function setAllIncluded(on) {
  for (const s of readySlips()) {
    if (s.data.included === on) continue;
    s.data.included = on;
    queueSave(s, { included: on }, 0);
  }
  renderAll();
}
$("#include-all").addEventListener("click", () => setAllIncluded(true));
$("#exclude-all").addEventListener("click", () => setAllIncluded(false));

/* ---------------- saving ---------------- */
$("#save-all").addEventListener("click", async () => {
  const items = readySlips().filter((s) => s.data.included);
  const bad = items.find((s) => !(s.data.amount > 0) || !s.data.category_id || !s.data.date);
  if (bad) {
    toast("ยังมีใบที่ข้อมูลไม่ครบ", true);
    $(`#slips [data-key="${bad.key}"] [data-field="amount"]`)?.focus();
    return;
  }
  const btn = $("#save-all");
  btn.disabled = true;
  try {
    items.forEach((s) => cancelSave(s.data.id));
    const res = await rpc("receipts.commit", {
      account_id: $("#rc-account").value || null,
      items: items.map((s) => ({
        id: s.data.id, amount: s.data.amount.toFixed(2), date: s.data.date,
        category_id: s.data.category_id, merchant: s.data.merchant || "",
      })),
    });
    const latest = items.map((s) => s.data.date).sort().pop();
    rs.slips = rs.slips.filter((s) => !items.includes(s));
    renderAll();
    showSaved(res, latest.slice(0, 7));
  } catch (e) {
    toast(e.message, true);
    renderTape();
  }
});

function showSaved(res, month) {
  let banner = $("#saved-banner");
  if (!banner) {
    banner = document.createElement("p");
    banner.id = "saved-banner";
    banner.className = "banner banner-ok saved-banner";
    banner.setAttribute("role", "status");
    $(".rc-head").after(banner);
  }
  banner.innerHTML = `${icon("check")}<span>บันทึก ${res.saved} ใบ รวม <b>${fmt(res.total)}</b> บาท ลงสมุดบัญชีแล้ว
    </span><a class="btn btn-sm btn-secondary" href="/#${month}/tx">ดูใน${esc(monthName(month))}</a>`;
  toast(`บันทึก ${res.saved} ใบแล้ว`);
}

/* ---------------- file inputs, drag & drop, paste ---------------- */
$("#file-input").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
$("#camera-input").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
$("#fab-camera-input").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });

const dz = $("#dropzone");
let dragDepth = 0;
document.addEventListener("dragenter", (e) => {
  if (![...(e.dataTransfer?.types || [])].includes("Files")) return;
  dragDepth++;
  dz.classList.add("over");
});
document.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; dz.classList.remove("over"); } });
document.addEventListener("dragover", (e) => e.preventDefault());
document.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0;
  dz.classList.remove("over");
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});
document.addEventListener("paste", (e) => {
  if (e.target.closest?.("input, textarea")) return;
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) addFiles(files.map((f, i) => (f.name && f.name !== "image.png" ? f
    : new File([f], `วางจากคลิปบอร์ด-${Date.now()}-${i}.png`, { type: f.type }))));
});
window.addEventListener("beforeunload", (e) => {
  if (rs.active || rs.queue.length || rs.timers.size) { e.preventDefault(); e.returnValue = ""; }
});

init();
