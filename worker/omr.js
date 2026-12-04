// OMR Answer Matching & Result Prediction - entry point. Mounted in worker/index.js; only handles /api/omr/* and /api/admin/omr/*.
import { studentRoutes } from "./omr-student.js";
import { adminRoutes } from "./omr-admin.js";

export const ORIGIN = "https://rajasthan-exam-preparation.pages.dev";
export const now = () => new Date().toISOString();
export const num = (v, d = 0) => (v === "" || v === null || v === undefined || !Number.isFinite(Number(v)) ? d : Number(v));
const hdr = (extra = {}) => ({
  "Access-Control-Allow-Origin": ORIGIN, "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization", Vary: "Origin", "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY", ...extra,
});

export async function hmacHex(secret, data) {
  const k = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const s = await crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
  return Array.from(new Uint8Array(s), (b) => b.toString(16).padStart(2, "0")).join("");
}

const MAGIC = { pdf: (h) => h.startsWith("25504446"), png: (h) => h.startsWith("89504e47"), jpg: (h) => h.startsWith("ffd8ff"), webp: (h) => h.startsWith("52494646") && h.slice(16, 24) === "57454250" };
const MIME = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };
// Validates type by declared MIME AND magic bytes, enforces size. Returns { ext, buf } or { error }.
export async function readUpload(file, allowed, maxBytes) {
  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") return { error: "No file received" };
  const ext = MIME[file.type];
  if (!ext || !allowed.includes(ext)) return { error: "Allowed file types: " + allowed.join(", ").toUpperCase() };
  if (file.size > maxBytes) return { error: `File too large (max ${Math.round(maxBytes / 1048576)} MB)` };
  const buf = await file.arrayBuffer();
  if (buf.byteLength < 16 || buf.byteLength > maxBytes) return { error: "Invalid file size" };
  const hex = Array.from(new Uint8Array(buf, 0, 12), (x) => x.toString(16).padStart(2, "0")).join("");
  if (!MAGIC[ext](hex)) return { error: "File content does not match its type" };
  return { ext, buf, type: file.type };
}

// External file links (Google Drive etc.) as an alternative to R2. Only https; Drive share links are converted to direct forms.
export const isLink = (k) => typeof k === "string" && k.startsWith("https://");
export function normalizeLink(raw, kind) {
  const s = String(raw ?? "").trim();
  if (!s) return { value: null };
  if (s.length > 600) return { error: "Link is too long" };
  let u; try { u = new URL(s); } catch { return { error: "Enter a valid link starting with https://" }; }
  if (u.protocol !== "https:") return { error: "Only https:// links are allowed" };
  if (u.hostname === "drive.google.com" || u.hostname === "docs.google.com") {
    const m = u.pathname.match(/\/d\/([\w-]+)/), id = m ? m[1] : u.searchParams.get("id");
    if (id) {
      if (!/^[\w-]{10,}$/.test(id)) return { error: "Invalid Google Drive link" };
      return { value: kind === "image" ? `https://drive.google.com/thumbnail?id=${id}&sz=w1600` : `https://drive.google.com/file/d/${id}/view` };
    }
  }
  return { value: u.toString() };
}

export async function handleOmr(request, env, h) {
  const url = new URL(request.url), path = url.pathname, m = request.method;
  const isAdmin = /^\/api\/admin\/omr(\/|$)/.test(path), isStu = /^\/api\/omr(\/|$)/.test(path);
  if (!isAdmin && !isStu) return null;

  const json = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: hdr({ "Content-Type": "application/json; charset=utf-8" }) });
  const ok = (d = {}, s = 200) => json({ ok: true, ...d }, s);
  const bad = (e, s = 400, x = {}) => json({ ok: false, error: e, ...x }, s);
  if (m === "OPTIONS") return new Response(null, { status: 204, headers: hdr() });
  const origin = request.headers.get("Origin");
  if (origin && origin !== ORIGIN) return bad("Origin not allowed", 403);

  const DB = env.DB;
  const ip = request.headers.get("CF-Connecting-IP") || "x";
  const ctx = {
    request, env, h, url, path, m, DB, ip, ok, bad, json, hdr, now, num,
    body: async (max = 4 * 1048576) => {
      if (num(request.headers.get("Content-Length")) > max) return null;
      const t = await request.text().catch(() => null); if (t === null || t.length > max) return null;
      try { return JSON.parse(t); } catch { return null; }
    },
    file: (obj, contentType, extra = {}) => new Response(obj.body ?? obj, { headers: hdr({ "Content-Type": contentType, "Cache-Control": "private, max-age=300", ...extra }) }),
    audit: (actor, action, entity, id, details) => DB.prepare("INSERT INTO omr_audit_logs(actor_id,action,entity,entity_id,details) VALUES(?,?,?,?,?)").bind(actor || null, action, entity || null, String(id ?? ""), details ? JSON.stringify(details).slice(0, 4000) : null).run(),
    limited: async (key, max, winMs) => {
      const c = (await DB.prepare("SELECT COUNT(*) c FROM login_attempts WHERE key=? AND created_at>?").bind(key, new Date(Date.now() - winMs).toISOString()).first()).c;
      if (c >= max) return true;
      await DB.prepare("INSERT INTO login_attempts(key,created_at) VALUES(?,?)").bind(key, now()).run();
      if (Math.random() < 0.02) await DB.prepare("DELETE FROM login_attempts WHERE key LIKE 'omr:%' AND created_at<?").bind(new Date(Date.now() - 86400000).toISOString()).run();
      return false;
    },
    hash: async (label, examId, value) => {
      if (!env.OMR_HASH_SECRET || String(env.OMR_HASH_SECRET).length < 16) return null;
      return hmacHex(env.OMR_HASH_SECRET, `${label}:${examId}:${value}`);
    },
    getUser: async () => {
      const x = request.headers.get("Authorization") || ""; const t = x.startsWith("Bearer ") ? x.slice(7) : "";
      if (!t || t.length > 200) return null;
      return DB.prepare("SELECT users.id,users.name,users.email,users.role,users.is_guest FROM admin_sessions JOIN users ON users.id=admin_sessions.user_id WHERE admin_sessions.token_hash=? AND admin_sessions.expires_at>? AND users.is_active=1").bind(await h.sha256(t), now()).first();
    },
    getExam: (id) => DB.prepare("SELECT * FROM omr_exams WHERE id=?").bind(id).first(),
  };
  try {
    if (isStu && m === "GET" && path === "/api/omr/public") { // no login: which OMR exams the admin chose to show on the home page
      const rows = (await DB.prepare("SELECT e.id,e.name,s.home_title FROM omr_exams e JOIN omr_exam_settings s ON s.exam_id=e.id WHERE s.show_on_home=1 AND e.status IN ('open','closed') ORDER BY e.id DESC LIMIT 3").all()).results;
      return new Response(JSON.stringify({ ok: true, visible: rows.length > 0, exams: rows.map((x) => ({ id: x.id, name: x.name, title: x.home_title })) }), { headers: hdr({ "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60" }) });
    }
    const res = await (isAdmin ? adminRoutes(ctx) : studentRoutes(ctx));
    return res || bad("API route not found", 404);
  } catch (e) {
    console.error("omr error", e && e.stack || e);
    return bad("Internal server error", 500);
  }
}
