// Portal (captcha-relay) verification: the STUDENT solves the official portal's captcha in our page; the server relays the
// student's own application number + date of birth + captcha to the portal and reads the admit-card response.
// Nothing here solves or bypasses captchas. All URLs/fields are admin-configured; nothing is hard-coded to a portal.
const UA = "Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const decodeEntities = (s) => String(s).replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'");
const plainOf = (html) => decodeEntities(String(html).replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]*>/g, " ")).normalize("NFC").replace(/[\s\u200b-\u200d]+/g, " ").trim();
const MONS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
// "01-12-2026" | "01/12/2026" | "1-Dec-2026" -> "2026-12-01"
export function toIsoDate(t) {
  const m = String(t || "").match(/(\d{1,2})[-\/. ]([A-Za-z]{3,9}|\d{1,2})[-\/. ](\d{4})/); if (!m) return null;
  const mon = /^\d+$/.test(m[2]) ? Number(m[2]) : MONS[m[2].slice(0, 3).toLowerCase()]; const d = Number(m[1]);
  if (!mon || mon < 1 || mon > 12 || d < 1 || d > 31) return null;
  return `${m[3]}-${String(mon).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
// "10:00 AM" | "3.00 PM" | "15:00" -> "10:00" / "15:00"
export function toHHMM(t) {
  const m = String(t || "").match(/(\d{1,2})\s*[:.]\s*(\d{2})\s*(am|pm|AM|PM)?/); if (!m) return null;
  let h = Number(m[1]); const mi = m[2], ap = (m[3] || "").toLowerCase();
  if (ap === "pm" && h < 12) h += 12; if (ap === "am" && h === 12) h = 0;
  return h > 23 ? null : `${String(h).padStart(2, "0")}:${mi}`;
}
const cleanText = (s) => decodeEntities(String(s).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim().slice(0, 120);
const jarStr = (j) => Object.entries(j).map(([k, v]) => `${k}=${v}`).join("; ");
function absorb(jar, res) {
  const list = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  for (const sc of list) { const kv = sc.split(";")[0], i = kv.indexOf("="); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); }
}
export function parseHidden(html) {
  const out = {};
  for (const m of String(html).matchAll(/<input[^>]*type=["']?hidden["']?[^>]*>/gi)) {
    const n = m[0].match(/name=["']([^"']+)["']/i), v = m[0].match(/value=["']([^"']*)["']/i);
    if (n) out[n[1]] = v ? decodeEntities(v[1]) : "";
  }
  return out;
}
export const formatDob = (iso, fmt) => { const [y, m, d] = iso.split("-"); return String(fmt || "DD/MM/YYYY").replace("YYYY", y).replace("Mon", MON[Number(m) - 1]).replace("MM", m).replace("DD", d); };
// Patterns run on the reply's PLAIN text (tags removed, &nbsp; decoded, spaces collapsed, Unicode NFC), then on the raw HTML as a fallback.
export function extractDetails(text, parseJson) {
  let map = {}; try { map = JSON.parse(parseJson || "{}"); } catch {}
  const out = {}, plain = plainOf(text);
  for (const k of ["name", "father_name", "roll_no", "gender", "category", "exam_title", "exam_date", "exam_time"]) {
    if (!map[k]) continue;
    let pat; try { pat = new RegExp(String(map[k]).normalize("NFC"), "i"); } catch { continue; }
    const m = pat.exec(plain) || pat.exec(text); if (!m || !m[1]) continue;
    out[k] = cleanText(m[1]);
  }
  if (out.exam_date) out.exam_date = toIsoDate(out.exam_date) || undefined;
  if (out.exam_time) out.exam_time = toHHMM(out.exam_time) || undefined;
  for (const k of Object.keys(out)) if (out[k] === undefined) delete out[k];
  return out;
}
const b64 = (buf) => { let s = ""; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i += 8192) s += String.fromCharCode(...a.subarray(i, i + 8192)); return btoa(s); };
const rid = () => crypto.randomUUID().replace(/-/g, "");

// Step 1: open the portal form (cookies + hidden fields) and fetch its captcha image.
export async function portalCaptcha(DB, examId, st, attempt = 0) {
  const jar = {}; let hidden = {};
  const get = async (url) => { const res = await fetch(url, { headers: { "User-Agent": UA, Cookie: jarStr(jar), Accept: "*/*" }, redirect: "follow", signal: AbortSignal.timeout(10000) }); absorb(jar, res); return res; };
  try {
    if (st.portal_form_url) { const r = await get(st.portal_form_url); hidden = parseHidden((await r.text()).slice(0, 1500000)); }
    let image = null;
    if (st.portal_captcha_url) {
      const r = await get(String(st.portal_captcha_url).replace("{rand}", String(Date.now())));
      const ct = r.headers.get("content-type") || "";
      if (!r.ok || !/^image\//i.test(ct)) return { error: "The official portal did not return a captcha image. Please try again.", status: 502 };
      const buf = await r.arrayBuffer(); if (buf.byteLength > 300000) return { error: "Captcha image too large", status: 502 };
      image = `data:${ct.split(";")[0]};base64,${b64(buf)}`;
    }
    const id = rid();
    await DB.prepare("INSERT INTO omr_portal_sessions(id,exam_id,cookies,hidden,created_at) VALUES(?,?,?,?,?)").bind(id, examId, JSON.stringify(jar), JSON.stringify(hidden), new Date().toISOString()).run();
    if (Math.random() < 0.05) await DB.prepare("DELETE FROM omr_portal_sessions WHERE created_at<?").bind(new Date(Date.now() - 3600000).toISOString()).run();
    return { captcha_id: id, image, hidden_fields: Object.keys(hidden), cookies: Object.keys(jar).length };
  } catch { if (attempt < 1) return portalCaptcha(DB, examId, st, attempt + 1); return { error: "The official portal is not reachable right now. Please try again later.", status: 502 }; }
}

// Step 2: submit the student's details + captcha to the portal; success/failure by admin-configured rules.
export async function portalVerify(DB, examId, st, p) {
  const sess = p.captcha_id ? await DB.prepare("SELECT * FROM omr_portal_sessions WHERE id=? AND exam_id=? AND created_at>?").bind(p.captcha_id, examId, new Date(Date.now() - 15 * 60000).toISOString()).first() : null;
  if (st.portal_captcha_url) {
    if (!sess) return { error: "Captcha expired or missing. Tap the refresh button and type the new captcha.", status: 400 };
    if (!p.captcha_text || String(p.captcha_text).length > 20) return { error: "Type the text shown in the captcha picture.", status: 400 };
    await DB.prepare("DELETE FROM omr_portal_sessions WHERE id=?").bind(sess.id).run(); // one use
  }
  const jar = sess ? JSON.parse(sess.cookies || "{}") : {}, hidden = sess ? JSON.parse(sess.hidden || "{}") : {};
  let extra = {}; try { extra = JSON.parse(st.portal_extra_fields || "{}"); } catch {}
  const f = { ...hidden, ...extra };
  f[st.portal_app_field] = p.application_no; f[st.portal_dob_field] = formatDob(p.dob, st.portal_dob_format);
  if (st.portal_captcha_field) f[st.portal_captcha_field] = p.captcha_text;
  const isGet = st.portal_method === "GET"; let url = new URL(st.portal_submit_url);
  const init = { method: isGet ? "GET" : "POST", headers: { "User-Agent": UA, Cookie: jarStr(jar), Accept: "text/html,application/pdf,application/json,*/*", ...(st.portal_form_url ? { Referer: st.portal_form_url } : {}), Origin: new URL(st.portal_submit_url).origin }, redirect: "follow", signal: AbortSignal.timeout(15000) };
  if (isGet) for (const k in f) url.searchParams.set(k, f[k]); else { init.headers["Content-Type"] = "application/x-www-form-urlencoded"; init.body = new URLSearchParams(f).toString(); }
  let res, text = "";
  try { res = await fetch(url, init); } catch { return { error: "The official portal is not reachable right now. Please try again later.", status: 502 }; }
  const ct = res.headers.get("content-type") || "";
  if (/pdf/i.test(ct)) return { ok: true, details: {} };
  try { text = (await res.text()).slice(0, 2000000); } catch {}
  if (res.status >= 500) return { error: "The official portal is not reachable right now. Please try again later.", status: 502 };
  const plainText = plainOf(text), has = (needle) => needle && plainText.toLowerCase().includes(String(needle).normalize("NFC").toLowerCase());
  let good = res.ok; if (st.portal_success_text) good = res.ok && has(st.portal_success_text);
  if (good && st.portal_fail_text && has(st.portal_fail_text)) good = false;
  const details = extractDetails(text, st.portal_parse);
  // Safety: with no success text configured, success needs at least a name read from the reply (never trust "HTTP 200" alone).
  if (!st.portal_success_text && !details.name) good = false;
  if (p.debug) return { ok: good, debug: { status: res.status, content_type: ct, final_url: res.url, details, text_preview: plainText.slice(0, 3500), html_preview: text.slice(0, 2500) } };
  if (!good) return { error: "The official portal did not accept these details. Check the application number, date of birth and captcha, then try again.", status: 422 };
  return { ok: true, details };
}
