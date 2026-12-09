// Admin OMR API (admin role only): exams, shifts, series, subjects, answer keys, uploads, verification, submissions,
// analysis, normalization, rescoring, audit.
import { parseFraction, scoreSubmission, finalize, normalizedFrom } from "./omr-score.js";
import { parseKeyFile, validateRows } from "./omr-import.js";
import { readUpload, now, num, isLink, normalizeLink } from "./omr.js";
import { portalCaptcha, portalVerify } from "./omr-portal.js";
import { refreshKeyString } from "./omr-keys.js";
import { RSSB_PRESET } from "./omr-presets.js";

const SCORING = ["total_questions", "max_marks", "correct_marks", "negative_num", "negative_den", "unattempted_marks", "has_option_e", "e_marks", "special_rules", "qualify_percent", "qualify_basis"];
const exprOf = (e) => (e.negative_den === 1 ? String(e.negative_num) : `${e.negative_num}/${e.negative_den}`);
const withExpr = (e) => (e ? { ...e, negative_expr: exprOf(e), special_rules: e.special_rules ? JSON.parse(e.special_rules) : null } : e);
const oneOf = (v, list, d) => (list.includes(v) ? v : d);
const bool = (v, d) => (v === undefined ? d : v === true || v === 1 || v === "1" ? 1 : 0);
const str = (v, max) => { const s = String(v ?? "").trim(); return s ? s.slice(0, max) : null; };
const timeOk = (t) => !t || /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
const dateOk = (s) => !s || (/^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(+new Date(s + "T00:00:00Z")));

// Merge body onto existing exam row and validate EVERYTHING (marking rules are never hardcoded).
function buildExam(b, cur) {
  const e = { ...(cur || { total_questions: 120, max_marks: 240, duration_minutes: 180, correct_marks: 2, negative_num: 1, negative_den: 3, unattempted_marks: 0, has_option_e: 0, e_marks: 0, special_rules: null, qualify_percent: 40, qualify_basis: "final", result_visibility: "summary", leaderboard_visible: 1, rank_policy: "shared", verification_mode: "manual", max_submissions: 3, max_set_changes: 3, export_show_name: 1, export_show_rank: 1, export_show_subjects: 1 }) };
  if (b.name !== undefined || !cur) { e.name = str(b.name, 200); if (!e.name) return { error: "Examination name is required" }; }
  if (b.exam_date !== undefined) { if (!dateOk(b.exam_date)) return { error: "Exam date must be YYYY-MM-DD" }; e.exam_date = b.exam_date || null; }
  if (b.description !== undefined) e.description = str(b.description, 2000);
  if (b.instructions !== undefined) e.instructions = str(b.instructions, 5000);
  const intf = (k, lo, hi, label) => { if (b[k] === undefined) return null; const n = Number(b[k]); if (!Number.isInteger(n) || n < lo || n > hi) return `${label} must be a whole number ${lo}-${hi}`; e[k] = n; return null; };
  const numf = (k, lo, hi, label) => { if (b[k] === undefined) return null; const n = Number(b[k]); if (b[k] === "" || !Number.isFinite(n) || n < lo || n > hi) return `${label} must be a number ${lo} to ${hi}`; e[k] = n; return null; };
  const errs = [intf("total_questions", 1, 500, "Total questions"), intf("duration_minutes", 1, 1440, "Duration (minutes)"), intf("max_submissions", 1, 10, "Submissions allowed per student"), intf("max_set_changes", 0, 10, "Set re-choose limit"), numf("max_marks", 0.01, 100000, "Maximum marks"), numf("correct_marks", 0, 1000, "Correct marks"), numf("unattempted_marks", -1000, 1000, "Unattempted marks"), numf("e_marks", -1000, 1000, "Option E marks"), numf("qualify_percent", 0, 100, "Qualification %")].filter(Boolean);
  if (errs.length) return { error: errs[0] };
  if (b.negative !== undefined) { const f = parseFraction(b.negative); if (!f) return { error: "Negative marks must be like 0.25 or 1/3" }; e.negative_num = f.num; e.negative_den = f.den; }
  if (b.has_option_e !== undefined) e.has_option_e = bool(b.has_option_e, 0);
  if (b.special_rules !== undefined) {
    const o = b.special_rules || {};
    const sr = { blank_threshold: o.blank_threshold === null || o.blank_threshold === "" || o.blank_threshold === undefined ? null : Number(o.blank_threshold), blank_penalty: Number(o.blank_penalty) || 0, count_e_as_blank: !!o.count_e_as_blank };
    if (sr.blank_threshold !== null && (!Number.isInteger(sr.blank_threshold) || sr.blank_threshold < 0)) return { error: "Blank-question threshold must be a whole number" };
    e.special_rules = sr.blank_threshold === null && !sr.blank_penalty ? null : JSON.stringify(sr);
  }
  e.qualify_basis = oneOf(b.qualify_basis ?? e.qualify_basis, ["raw", "normalized", "final"], "final");
  e.result_visibility = oneOf(b.result_visibility ?? e.result_visibility, ["hidden", "summary", "full"], "summary");
  e.rank_policy = oneOf(b.rank_policy ?? e.rank_policy, ["shared", "earliest"], "shared");
  e.verification_mode = oneOf(b.verification_mode ?? e.verification_mode, ["manual", "auto"], "manual");
  for (const k of ["leaderboard_visible", "export_show_name", "export_show_rank", "export_show_subjects"]) e[k] = bool(b[k], e[k]);
  if (b.export_footer !== undefined) e.export_footer = str(b.export_footer, 300);
  return { e };
}
const EXAM_COLS = ["name", "exam_date", "description", "instructions", "total_questions", "max_marks", "duration_minutes", "correct_marks", "negative_num", "negative_den", "unattempted_marks", "has_option_e", "e_marks", "special_rules", "qualify_percent", "qualify_basis", "result_visibility", "leaderboard_visible", "rank_policy", "verification_mode", "max_submissions", "max_set_changes", "export_show_name", "export_show_rank", "export_show_subjects", "export_footer"];

// Per-exam options: home-page visibility + verification method (manual / auto / official).
function parseSettings(b, cur) {
  const x = { roll_sets: null, roll_base: null, show_on_home: 0, home_title: null, verify_official: 0, official_url: null, verify_api_url: null, verify_api_method: "POST", verify_success_field: null, verify_success_value: null, verify_name_field: null, verify_portal: 0, portal_form_url: null, portal_captcha_url: null, portal_submit_url: null, portal_method: "POST", portal_app_field: null, portal_dob_field: null, portal_captcha_field: null, portal_dob_format: "DD/MM/YYYY", portal_extra_fields: null, portal_success_text: null, portal_fail_text: null, portal_parse: null, ...(cur || {}) };
  const s = b.settings || {};
  const link = (v, label) => {
    const t = String(v ?? "").trim(); if (!t) return { value: null };
    let u; try { u = new URL(t); } catch { return { error: label + " must be a valid https:// link" }; }
    if (u.protocol !== "https:") return { error: label + " must start with https://" };
    if (/^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[)/i.test(u.hostname) || /\.(internal|local)$/i.test(u.hostname)) return { error: label + ": this host is not allowed" };
    return { value: u.toString().slice(0, 500) };
  };
  if (s.show_on_home !== undefined) x.show_on_home = bool(s.show_on_home, 0);
  if (s.home_title !== undefined) x.home_title = str(s.home_title, 80);
  if (b.verification_mode !== undefined) { x.verify_official = b.verification_mode === "official" ? 1 : 0; x.verify_portal = b.verification_mode === "portal" ? 1 : 0; }
  for (const k of ["portal_form_url", "portal_captcha_url", "portal_submit_url"]) if (s[k] !== undefined) { const l = link(s[k], "Portal " + k.replace("portal_", "").replace("_url", "") + " URL"); if (l.error) return { error: l.error }; x[k] = l.value; }
  if (s.portal_method !== undefined) x.portal_method = String(s.portal_method).toUpperCase() === "GET" ? "GET" : "POST";
  if (s.portal_dob_format !== undefined) { const f = String(s.portal_dob_format || "DD/MM/YYYY").trim(); if (!/^[DMYon\/\-. ]{8,14}$/.test(f) || !f.includes("DD") || !f.includes("YYYY") || !(f.includes("MM") || f.includes("Mon"))) return { error: "DOB format must contain DD, YYYY and MM or Mon (e.g. DD/MM/YYYY or DD-Mon-YYYY)" }; x.portal_dob_format = f; }
  for (const k of ["portal_app_field", "portal_dob_field", "portal_captcha_field"]) if (s[k] !== undefined) { const t = str(s[k], 80); if (t && !/^[\w.\-\[\]$:]{1,80}$/.test(t)) return { error: "Portal field names may contain only letters, digits and _ . - [ ] $ :" }; x[k] = t; }
  for (const k of ["portal_success_text", "portal_fail_text"]) if (s[k] !== undefined) x[k] = str(s[k], 200);
  if (s.portal_extra_fields !== undefined) { const t = String(s.portal_extra_fields || "").trim(); if (!t) x.portal_extra_fields = null; else { let o; try { o = JSON.parse(t); } catch { return { error: "Extra fields must be a JSON object" }; } if (!o || typeof o !== "object" || Array.isArray(o) || Object.keys(o).length > 20 || Object.values(o).some((v) => typeof v !== "string" && typeof v !== "number")) return { error: "Extra fields: a JSON object of up to 20 text values" }; x.portal_extra_fields = JSON.stringify(o); } }
  if (s.portal_parse !== undefined) { const t = String(s.portal_parse || "").trim(); if (!t) x.portal_parse = null; else { let o; try { o = JSON.parse(t); } catch { return { error: "Details patterns must be a JSON object" }; } if (!o || typeof o !== "object" || Array.isArray(o)) return { error: "Details patterns must be a JSON object" }; for (const [k, v] of Object.entries(o)) { if (!["name", "father_name", "roll_no", "gender", "category", "exam_title", "exam_date", "exam_time"].includes(k)) return { error: "Unknown details field: " + k }; try { new RegExp(v, "i"); } catch { return { error: "Invalid pattern for " + k } } } x.portal_parse = JSON.stringify(o); } }
  for (const k of ["roll_sets", "roll_base"]) if (s[k] !== undefined) { const t = s[k] === "" || s[k] === null ? null : Number(s[k]); if (t !== null && !Number.isInteger(t)) return { error: "Roll-number rule values must be whole numbers" }; if (k === "roll_sets" && t !== null && (t < 2 || t > 100)) return { error: "Sets per shift must be 2-100" }; x[k] = t; }
  if (x.verify_portal && (!x.portal_submit_url || !x.portal_app_field || !x.portal_dob_field)) return { error: "Portal verification needs the submit URL and the application-number and date-of-birth field names" };
  if (x.verify_portal && x.portal_captcha_url && !x.portal_captcha_field) return { error: "Portal captcha URL is set, so the captcha field name is required" };
  for (const k of ["official_url", "verify_api_url"]) if (s[k] !== undefined) { const l = link(s[k], k === "official_url" ? "Official admit-card page link" : "Verification API URL"); if (l.error) return { error: l.error }; x[k] = l.value; }
  if (s.verify_api_method !== undefined) x.verify_api_method = String(s.verify_api_method).toUpperCase() === "GET" ? "GET" : "POST";
  for (const k of ["verify_success_field", "verify_success_value", "verify_name_field"]) if (s[k] !== undefined) { const t = str(s[k], 100); if (t && k !== "verify_success_value" && !/^[\w.]+$/.test(t)) return { error: "Response field names may contain only letters, digits, _ and ." }; x[k] = t; }
  if (x.verify_official && !x.official_url && !x.verify_api_url) return { error: "Official verification needs the official admit-card page link and/or an API URL" };
  return { x };
}
async function writeSettingsImpl(DB, id, x) {
  await DB.prepare(`INSERT INTO omr_exam_settings(exam_id,${SET_COLS.join(",")}) VALUES(?,${SET_COLS.map(() => "?").join(",")}) ON CONFLICT(exam_id) DO UPDATE SET ${SET_COLS.map((k) => k + "=excluded." + k).join(",")}`).bind(id, ...SET_COLS.map((k) => x[k] ?? null)).run();
}
const SET_COLS = ["roll_sets", "roll_base", "show_on_home", "home_title", "verify_portal", "portal_form_url", "portal_captcha_url", "portal_submit_url", "portal_method", "portal_app_field", "portal_dob_field", "portal_captcha_field", "portal_dob_format", "portal_extra_fields", "portal_success_text", "portal_fail_text", "portal_parse", "verify_official", "official_url", "verify_api_url", "verify_api_method", "verify_success_field", "verify_success_value", "verify_name_field"];

// Symbol = typed/pasted text and/or a small image (PNG/JPG/WEBP/SVG as data URL). Same code + different symbol = different paper.
function symOf(b) {
  const symbol = b.symbol === undefined ? undefined : str(b.symbol, 12);
  const img = b.symbol_img;
  if (img === undefined) return { symbol, img: undefined };
  if (img === null || img === "") return { symbol, img: null };
  if (typeof img !== "string" || img.length > 70000 || !/^data:image\/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+\/=]+$/.test(img)) return { error: "Symbol image must be PNG/JPG/WEBP/SVG, under about 50 KB" };
  if (img.startsWith("data:image/svg+xml")) { let t = ""; try { t = atob(img.split(",")[1]); } catch { return { error: "Invalid SVG file" }; } if (/<script|onload\s*=|onerror\s*=|javascript:|<foreignObject|<iframe|xlink:href\s*=\s*["']?https?:/i.test(t)) return { error: "This SVG contains unsafe content" }; }
  return { symbol, img };
}
const sameSym = (r, symbol, img) => (r.symbol || "") === (symbol || "") && (r.symbol_img || "") === (img || "");
const uniqueKey = (display, taken) => { let k = display, n = 2; while (taken.has(k)) k = `${display}~${n++}`; return k; };

export async function adminRoutes(c) {
  const { m, path, DB, ok, bad, env, h } = c;
  const a = await h.getAdmin(c.request, env);
  if (!a) return bad("Unauthorized", 401);
  const q = c.url.searchParams, P = "/api/admin/omr";
  const writeSettings = (id, x) => writeSettingsImpl(DB, id, x);
  let r;
  const hasSubs = async (where, ...args) => !!(await DB.prepare(`SELECT 1 x FROM omr_submissions WHERE ${where} LIMIT 1`).bind(...args).first());
  const r2 = (label) => (env.FILES ? null : bad(`${label}: file storage (Cloudflare R2) is not configured. Create an R2 bucket and bind it as FILES - see DEPLOY.md.`, 503));

  // ---------- validation used for publishing ----------
  async function validateExam(examId) {
    const e = await c.getExam(examId), errors = [], warnings = [];
    if (!e) return { errors: ["Exam not found"], warnings };
    const shifts = (await DB.prepare("SELECT id,name FROM omr_shifts WHERE exam_id=? AND is_active=1").bind(examId).all()).results;
    if (!shifts.length) errors.push("Add at least one active shift");
    for (const sh of shifts) {
      const ser = (await DB.prepare("SELECT id,COALESCE(display_code,code) AS code,symbol,preview_key,paper_pdf_key FROM omr_series WHERE shift_id=? AND is_active=1").bind(sh.id).all()).results;
      if (!ser.length) errors.push(`Shift "${sh.name}": add at least one paper series`);
      for (const s of ser) {
        const tag = `Shift "${sh.name}" / Series ${s.code}${s.symbol ? " " + s.symbol : ""}`;
        const qs = (await DB.prepare("SELECT qno,seq,correct,status,subject_id,marks FROM omr_questions WHERE series_id=?").bind(s.id).all()).results;
        if (qs.length !== e.total_questions) errors.push(`${tag}: ${qs.length} questions loaded, exam expects ${e.total_questions}`);
        else {
          const set = new Set(qs.map((x) => x.qno)); const miss = []; for (let n = 1; n <= e.total_questions; n++) if (!set.has(n)) miss.push(n);
          if (miss.length) errors.push(`${tag}: missing question numbers ${miss.slice(0, 15).join(", ")}`);
          const nokey = qs.filter((x) => x.status === "active" && !x.correct).map((x) => x.qno); if (nokey.length) errors.push(`${tag}: answer key missing for Q${nokey.slice(0, 15).join(", Q")}`);
          const nosub = qs.filter((x) => !x.subject_id).map((x) => x.qno); if (nosub.length) errors.push(`${tag}: subject not mapped for Q${nosub.slice(0, 15).join(", Q")}`);
          const sum = qs.reduce((t, x) => t + (x.marks ?? e.correct_marks), 0);
          if (Math.abs(sum - e.max_marks) > 0.001) errors.push(`${tag}: question marks add up to ${sum}, but maximum marks is ${e.max_marks}`);
        }
        if (!s.preview_key) warnings.push(`${tag}: no first-page preview uploaded - students cannot visually confirm this paper`);
      }
    }
    return { errors, warnings };
  }

  // ---------- EXAMS ----------
  if (path === P + "/exams" && m === "GET") {
    const rows = (await DB.prepare("SELECT e.*,(SELECT COUNT(*) FROM omr_shifts s WHERE s.exam_id=e.id) shifts,(SELECT COUNT(*) FROM omr_series s WHERE s.exam_id=e.id) series,(SELECT COUNT(*) FROM omr_submissions s WHERE s.exam_id=e.id) submissions,(SELECT COUNT(*) FROM omr_verifications v WHERE v.exam_id=e.id AND v.status='pending') pending FROM omr_exams e ORDER BY e.id DESC LIMIT 200").all()).results;
    return ok({ exams: rows.map(withExpr) });
  }
  if (path === P + "/exams" && m === "POST") {
    const b = await c.body(); if (!b) return bad("Invalid request");
    const o = buildExam(b, null); if (o.error) return bad(o.error);
    const ps = parseSettings(b, null); if (ps.error) return bad(ps.error);
    const e = o.e;
    const res = await DB.prepare(`INSERT INTO omr_exams(${EXAM_COLS.join(",")},created_by) VALUES(${EXAM_COLS.map(() => "?").join(",")},?)`).bind(...EXAM_COLS.map((k) => e[k] ?? null), a.id).run();
    await writeSettings(res.meta.last_row_id, ps.x);
    await c.audit(a.id, "exam.create", "exam", res.meta.last_row_id, { name: e.name });
    return ok({ id: res.meta.last_row_id }, 201);
  }
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)$/);
  if (r) {
    const id = num(r[1]), cur = await c.getExam(id); if (!cur) return bad("Exam not found", 404);
    if (m === "GET") {
      const shifts = (await DB.prepare("SELECT * FROM omr_shifts WHERE exam_id=? ORDER BY COALESCE(shift_date,''),COALESCE(start_time,''),sort_order,id").bind(id).all()).results;
      const series = (await DB.prepare("SELECT s.*,(SELECT COUNT(*) FROM omr_questions q WHERE q.series_id=s.id) questions,(SELECT COUNT(*) FROM omr_questions q WHERE q.series_id=s.id AND (q.correct IS NOT NULL OR q.status!='active')) keyed,(SELECT COUNT(*) FROM omr_submissions x WHERE x.series_id=s.id) submissions FROM omr_series s WHERE s.exam_id=? ORDER BY COALESCE(s.display_code,s.code),s.id").bind(id).all()).results.map((x) => ({ ...x, code: x.display_code || x.code }));
      const subjects = (await DB.prepare("SELECT * FROM omr_subjects WHERE exam_id=? ORDER BY sort_order,id").bind(id).all()).results;
      const topics = (await DB.prepare("SELECT t.* FROM omr_topics t JOIN omr_subjects s ON s.id=t.subject_id WHERE s.exam_id=? ORDER BY t.id").bind(id).all()).results;
      const cnt = await DB.prepare("SELECT COUNT(*) n FROM omr_submissions WHERE exam_id=?").bind(id).first();
      const settings = await DB.prepare("SELECT * FROM omr_exam_settings WHERE exam_id=?").bind(id).first() || {};
      const ex = withExpr(cur); if (settings.verify_portal) ex.verification_mode = "portal"; else if (settings.verify_official) ex.verification_mode = "official";
      return ok({ settings, api_key_set: !!env.OMR_VERIFY_API_KEY, exam: ex, shifts: shifts.map((s) => ({ ...s, series: series.filter((x) => x.shift_id === s.id) })), subjects: subjects.map((s) => ({ ...s, topics: topics.filter((t) => t.subject_id === s.id) })), submissions: cnt.n, files_enabled: !!env.FILES, hash_secret_set: !!(env.OMR_HASH_SECRET && String(env.OMR_HASH_SECRET).length >= 16) });
    }
    if (m === "PUT") {
      const b = await c.body(); if (!b) return bad("Invalid request");
      const o = buildExam(b, cur); if (o.error) return bad(o.error);
      const ps = parseSettings(b, await DB.prepare("SELECT * FROM omr_exam_settings WHERE exam_id=?").bind(id).first()); if (ps.error) return bad(ps.error);
      const e = o.e, subs = await hasSubs("exam_id=?", id);
      if (subs && (e.total_questions !== cur.total_questions || e.has_option_e !== cur.has_option_e)) return bad("Total questions and the Option-E setting cannot change after students have submitted.", 409);
      const changed = SCORING.some((k) => String(e[k] ?? "") !== String(cur[k] ?? ""));
      await DB.prepare(`UPDATE omr_exams SET ${EXAM_COLS.map((k) => k + "=?").join(",")},updated_at=? WHERE id=?`).bind(...EXAM_COLS.map((k) => e[k] ?? null), now(), id).run();
      await writeSettings(id, ps.x);
      await c.audit(a.id, "exam.update", "exam", id, { scoring_changed: changed, verification: b.verification_mode, home: b.settings && b.settings.show_on_home });
      return ok({ needs_rescore: !!(subs && changed) });
    }
    if (m === "DELETE") {
      if (await hasSubs("exam_id=?", id) || (await DB.prepare("SELECT 1 x FROM omr_verifications WHERE exam_id=? LIMIT 1").bind(id).first())) return bad("This exam has student data. Set status to Archived instead of deleting.", 409);
      if (env.FILES) { const ks = (await DB.prepare("SELECT paper_pdf_key k1,preview_key k2 FROM omr_series WHERE exam_id=? UNION ALL SELECT paper_pdf_key,preview_key FROM omr_shifts WHERE exam_id=?").bind(id, id).all()).results; for (const x of ks) for (const k of [x.k1, x.k2]) if (k) await env.FILES.delete(k).catch(() => {}); }
      await DB.prepare("DELETE FROM omr_exams WHERE id=?").bind(id).run();
      await c.audit(a.id, "exam.delete", "exam", id, { name: cur.name });
      return ok();
    }
  }
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/validate$/);
  if (r && m === "GET") { const v = await validateExam(num(r[1])); return ok({ valid: !v.errors.length, ...v }); }
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/status$/);
  if (r && m === "PUT") {
    const id = num(r[1]), cur = await c.getExam(id); if (!cur) return bad("Exam not found", 404);
    const b = await c.body() || {}; const st = oneOf(b.status, ["draft", "open", "closed", "archived"], null); if (!st) return bad("Invalid status");
    if (st === "open") { const v = await validateExam(id); if (v.errors.length) return bad("Cannot publish: the exam is incomplete or the answer key does not match.", 422, { errors: v.errors, warnings: v.warnings }); }
    if (st === "draft" && await hasSubs("exam_id=?", id)) return bad("Cannot move to draft after submissions exist. Use Closed or Archived.", 409);
    await DB.prepare("UPDATE omr_exams SET status=?,updated_at=? WHERE id=?").bind(st, now(), id).run();
    await c.audit(a.id, "exam.status", "exam", id, { from: cur.status, to: st });
    return ok({ status: st });
  }

  // ---------- SHIFTS ----------
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/shifts$/);
  if (r && m === "POST") {
    const b = await c.body() || {}, name = str(b.name, 80); if (!name) return bad("Shift name required");
    if (!(await c.getExam(num(r[1])))) return bad("Exam not found", 404);
    if (!dateOk(b.shift_date)) return bad("Shift date must be YYYY-MM-DD"); if (!timeOk(b.start_time)) return bad("Start time must be HH:MM (24 hour)");
    try { const x = await DB.prepare("INSERT INTO omr_shifts(exam_id,name,shift_date,start_time,sort_order) VALUES(?,?,?,?,?)").bind(num(r[1]), name, b.shift_date || null, b.start_time || null, num(b.sort_order)).run(); await c.audit(a.id, "shift.create", "shift", x.meta.last_row_id, { name }); return ok({ id: x.meta.last_row_id }, 201); }
    catch (e) { if (String(e.message).includes("UNIQUE")) return bad("A shift with this name already exists", 409); throw e; }
  }
  r = path.match(/^\/api\/admin\/omr\/shifts\/(\d+)$/);
  if (r) {
    const id = num(r[1]);
    if (m === "PUT") {
      const b = await c.body() || {}, name = str(b.name, 80); if (!name) return bad("Shift name required"); if (!dateOk(b.shift_date)) return bad("Shift date must be YYYY-MM-DD"); if (!timeOk(b.start_time)) return bad("Start time must be HH:MM (24 hour)");
      try { await DB.prepare("UPDATE omr_shifts SET name=?,shift_date=?,start_time=?,sort_order=?,is_active=? WHERE id=?").bind(name, b.shift_date || null, b.start_time === undefined ? (await DB.prepare("SELECT start_time FROM omr_shifts WHERE id=?").bind(id).first() || {}).start_time ?? null : b.start_time || null, num(b.sort_order), bool(b.is_active, 1), id).run(); } catch (e) { if (String(e.message).includes("UNIQUE")) return bad("A shift with this name already exists", 409); throw e; }
      await c.audit(a.id, "shift.update", "shift", id, { name }); return ok();
    }
    if (m === "DELETE") {
      const n = (await DB.prepare("SELECT COUNT(*) n FROM omr_submissions WHERE shift_id=?").bind(id).first()).n;
      if (n && q.get("force") !== "1") return bad(`${n} student submission(s) exist in this shift. Archive it instead, or delete it together with those submissions (students can then submit again).`, 409, { submissions: n });
      const keys = (await DB.prepare("SELECT paper_pdf_key k1,preview_key k2 FROM omr_series WHERE shift_id=? UNION ALL SELECT paper_pdf_key,preview_key FROM omr_shifts WHERE id=?").bind(id, id).all()).results;
      await DB.batch([
        DB.prepare("UPDATE omr_drafts SET series_id=NULL,paper_confirmed_at=NULL,answers_json='{}' WHERE series_id IN (SELECT id FROM omr_series WHERE shift_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_attempts WHERE submission_id IN (SELECT id FROM omr_submissions WHERE shift_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_answers WHERE submission_id IN (SELECT id FROM omr_submissions WHERE shift_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_subject_stats WHERE submission_id IN (SELECT id FROM omr_submissions WHERE shift_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_submissions WHERE shift_id=?").bind(id),
        DB.prepare("DELETE FROM omr_shifts WHERE id=?").bind(id),
      ]);
      if (env.FILES) for (const x of keys) for (const k of [x.k1, x.k2]) if (k && !isLink(k)) await env.FILES.delete(k).catch(() => {});
      await c.audit(a.id, "shift.delete", "shift", id, { submissions_deleted: n }); return ok({ submissions_deleted: n });
    }
  }

  // ---------- SERIES ----------
  r = path.match(/^\/api\/admin\/omr\/shifts\/(\d+)\/series$/);
  if (r && m === "POST") {
    const sh = await DB.prepare("SELECT id,exam_id FROM omr_shifts WHERE id=?").bind(num(r[1])).first(); if (!sh) return bad("Shift not found", 404);
    const b = await c.body(3 * 1048576) || {}, code = String(b.code || "").trim().toUpperCase(); if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return bad("Series code: 1-20 letters/digits (e.g. D347)");
    const sy = symOf(b); if (sy.error) return bad(sy.error);
    const symbol = sy.symbol ?? null, img = sy.img ?? null;
    const rows = (await DB.prepare("SELECT code,display_code,symbol,symbol_img FROM omr_series WHERE shift_id=?").bind(sh.id).all()).results;
    if (rows.some((x) => (x.display_code || x.code) === code && sameSym(x, symbol, img))) return bad("This series code with the same symbol already exists in the shift. To add another paper with the same code, give it a different symbol.", 409);
    const key = uniqueKey(code, new Set(rows.map((x) => x.code)));
    const x = await DB.prepare("INSERT INTO omr_series(exam_id,shift_id,code,display_code,symbol,symbol_img,set_label) VALUES(?,?,?,?,?,?,?)").bind(sh.exam_id, sh.id, key, code, symbol, img, str(b.set_label, 30)).run();
    await c.audit(a.id, "series.create", "series", x.meta.last_row_id, { code, symbol });
    return ok({ id: x.meta.last_row_id }, 201);
  }
  r = path.match(/^\/api\/admin\/omr\/series\/(\d+)$/);
  if (r) {
    const id = num(r[1]);
    if (m === "PUT") {
      const cur = await DB.prepare("SELECT * FROM omr_series WHERE id=?").bind(id).first(); if (!cur) return bad("Not found", 404);
      const b = await c.body(3 * 1048576) || {}, code = String(b.code || "").trim().toUpperCase(); if (!/^[A-Z0-9_-]{1,20}$/.test(code)) return bad("Invalid series code");
      const sy = symOf(b); if (sy.error) return bad(sy.error);
      const symbol = sy.symbol === undefined ? cur.symbol : sy.symbol, img = sy.img === undefined ? cur.symbol_img : sy.img;
      const others = (await DB.prepare("SELECT code,display_code,symbol,symbol_img FROM omr_series WHERE shift_id=? AND id!=?").bind(cur.shift_id, id).all()).results;
      if (others.some((x) => (x.display_code || x.code) === code && sameSym(x, symbol, img))) return bad("Another paper with this code and the same symbol already exists in the shift. Use a different symbol.", 409);
      const key = (cur.display_code || cur.code) === code ? cur.code : uniqueKey(code, new Set(others.map((x) => x.code)));
      await DB.prepare("UPDATE omr_series SET code=?,display_code=?,symbol=?,symbol_img=?,set_label=?,is_active=? WHERE id=?").bind(key, code, symbol ?? null, img ?? null, b.set_label === undefined ? cur.set_label : str(b.set_label, 30), bool(b.is_active, 1), id).run();
      await c.audit(a.id, "series.update", "series", id, { code, symbol }); return ok();
    }
    if (m === "DELETE") {
      const n = (await DB.prepare("SELECT COUNT(*) n FROM omr_submissions WHERE series_id=?").bind(id).first()).n;
      if (n && q.get("force") !== "1") return bad(`${n} student submission(s) exist for this series. Archive it instead, or delete it together with those submissions (students can then submit again).`, 409, { submissions: n });
      const s = await DB.prepare("SELECT paper_pdf_key,preview_key FROM omr_series WHERE id=?").bind(id).first();
      await DB.batch([
        DB.prepare("UPDATE omr_drafts SET series_id=NULL,paper_confirmed_at=NULL,answers_json='{}' WHERE series_id=?").bind(id),
        DB.prepare("DELETE FROM omr_attempts WHERE submission_id IN (SELECT id FROM omr_submissions WHERE series_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_answers WHERE submission_id IN (SELECT id FROM omr_submissions WHERE series_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_subject_stats WHERE submission_id IN (SELECT id FROM omr_submissions WHERE series_id=?)").bind(id),
        DB.prepare("DELETE FROM omr_submissions WHERE series_id=?").bind(id),
        DB.prepare("DELETE FROM omr_series WHERE id=?").bind(id),
      ]);
      if (env.FILES && s) for (const k of [s.paper_pdf_key, s.preview_key]) if (k && !isLink(k)) await env.FILES.delete(k).catch(() => {});
      await c.audit(a.id, "series.delete", "series", id, { submissions_deleted: n }); return ok({ submissions_deleted: n });
    }
  }

  // Sets pack: one shift per call (name, date, start time, paper code and its 12 sets with symbols). Existing shifts/sets are kept.
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/import-pack$/);
  if (r && m === "POST") {
    const examId = num(r[1]); if (!(await c.getExam(examId))) return bad("Exam not found", 404);
    const b = await c.body(3 * 1048576) || {}, sh = b.shift || {}, name = str(sh.name, 80), code = String(sh.code || "").trim().toUpperCase();
    if (!name || !/^[A-Z0-9_-]{1,20}$/.test(code) || !Array.isArray(sh.sets) || !sh.sets.length || sh.sets.length > 40) return bad("shift needs name, code and sets (1-40)");
    if (!dateOk(sh.date) || !timeOk(sh.start_time)) return bad("Invalid shift date/time");
    let shiftId, created = 0, skipped = 0, newShift = false;
    const ex = await DB.prepare("SELECT id,shift_date,start_time FROM omr_shifts WHERE exam_id=? AND name=?").bind(examId, name).first();
    if (ex) { shiftId = ex.id; if ((!ex.shift_date && sh.date) || (!ex.start_time && sh.start_time)) await DB.prepare("UPDATE omr_shifts SET shift_date=COALESCE(shift_date,?),start_time=COALESCE(start_time,?) WHERE id=?").bind(sh.date || null, sh.start_time || null, shiftId).run(); }
    else { const x = await DB.prepare("INSERT INTO omr_shifts(exam_id,name,shift_date,start_time,sort_order) VALUES(?,?,?,?,?)").bind(examId, name, sh.date || null, sh.start_time || null, num(sh.sort_order)).run(); shiftId = x.meta.last_row_id; newShift = true; }
    const rows = (await DB.prepare("SELECT code,display_code,set_label,symbol,symbol_img FROM omr_series WHERE shift_id=?").bind(shiftId).all()).results;
    const taken = new Set(rows.map((x) => x.code));
    for (const st of sh.sets) {
      const no = Number(st.set); if (!Number.isInteger(no) || no < 1 || no > 99) return bad("Each set needs a number 1-99");
      const label = "Set " + no, sy = symOf({ symbol: st.symbol, symbol_img: st.symbol_img }); if (sy.error) return bad(`Set ${no}: ${sy.error}`);
      if (rows.some((x) => (x.display_code || x.code) === code && (x.set_label === label || sameSym(x, sy.symbol ?? null, sy.img ?? null)))) { skipped++; continue; }
      const key = uniqueKey(code, taken); taken.add(key);
      await DB.prepare("INSERT INTO omr_series(exam_id,shift_id,code,display_code,symbol,symbol_img,set_label) VALUES(?,?,?,?,?,?,?)").bind(examId, shiftId, key, code, sy.symbol ?? null, sy.img ?? null, label).run(); created++;
    }
    await c.audit(a.id, "pack.import", "shift", shiftId, { name, code, created, skipped });
    return ok({ shift_id: shiftId, new_shift: newShift, created, skipped });
  }
  // How well does the roll-number rule agree with the answer-based detection? (a data-driven check of the rule)
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/roll-rule-stats$/);
  if (r && m === "GET") {
    const rows = (await DB.prepare("SELECT v.roll_set_hint hint,se.set_label FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id JOIN omr_series se ON se.id=s.series_id WHERE s.exam_id=? AND s.is_valid=1 AND v.roll_set_hint IS NOT NULL LIMIT 5000").bind(num(r[1])).all()).results;
    const agree = rows.filter((x) => Number((String(x.set_label || "").match(/\d+/) || [])[0]) === x.hint).length;
    return ok({ compared: rows.length, agree, percent: rows.length ? Math.round((agree / rows.length) * 1000) / 10 : null, note: "Compares the set suggested by the roll-number rule with the set the student's answers matched (or the student chose)." });
  }

  if (path === P + "/preset/rssb" && m === "GET") return ok({ preset: RSSB_PRESET });

  // ---------- SUBJECTS / TOPICS ----------
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/subjects$/);
  if (r && m === "POST") {
    const b = await c.body() || {}, name = str(b.name, 80); if (!name) return bad("Subject name required");
    try { const x = await DB.prepare("INSERT INTO omr_subjects(exam_id,name,sort_order) VALUES(?,?,?)").bind(num(r[1]), name, num(b.sort_order)).run(); await c.audit(a.id, "subject.create", "subject", x.meta.last_row_id, { name }); return ok({ id: x.meta.last_row_id }, 201); }
    catch (e) { if (String(e.message).includes("UNIQUE")) return bad("Subject already exists", 409); throw e; }
  }
  r = path.match(/^\/api\/admin\/omr\/subjects\/(\d+)$/);
  if (r) {
    const id = num(r[1]);
    if (m === "PUT") { const b = await c.body() || {}, name = str(b.name, 80); if (!name) return bad("Subject name required"); try { await DB.prepare("UPDATE omr_subjects SET name=?,sort_order=? WHERE id=?").bind(name, num(b.sort_order), id).run(); } catch (e) { if (String(e.message).includes("UNIQUE")) return bad("Subject already exists", 409); throw e; } await c.audit(a.id, "subject.update", "subject", id, { name }); return ok(); }
    if (m === "DELETE") {
      if (await DB.prepare("SELECT 1 x FROM omr_questions WHERE subject_id=? LIMIT 1").bind(id).first()) return bad("Questions are mapped to this subject. Remap them first.", 409);
      await DB.prepare("DELETE FROM omr_subjects WHERE id=?").bind(id).run(); await c.audit(a.id, "subject.delete", "subject", id); return ok();
    }
  }
  r = path.match(/^\/api\/admin\/omr\/subjects\/(\d+)\/topics$/);
  if (r && m === "POST") { const b = await c.body() || {}, name = str(b.name, 80); if (!name) return bad("Topic name required"); try { const x = await DB.prepare("INSERT INTO omr_topics(subject_id,name) VALUES(?,?)").bind(num(r[1]), name).run(); return ok({ id: x.meta.last_row_id }, 201); } catch (e) { if (String(e.message).includes("UNIQUE")) return bad("Topic already exists", 409); throw e; } }
  r = path.match(/^\/api\/admin\/omr\/topics\/(\d+)$/);
  if (r && m === "DELETE") { if (await DB.prepare("SELECT 1 x FROM omr_questions WHERE topic_id=? LIMIT 1").bind(num(r[1])).first()) return bad("Questions use this topic", 409); await DB.prepare("DELETE FROM omr_topics WHERE id=?").bind(num(r[1])).run(); return ok(); }

  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/portal-test$/);
  if (r && m === "POST") {
    const st = await DB.prepare("SELECT * FROM omr_exam_settings WHERE exam_id=?").bind(num(r[1])).first();
    if (!st || !st.verify_portal) return bad("Save the exam with verification method 4 (Official portal) first.", 409);
    const res = await portalCaptcha(DB, num(r[1]), st); if (res.error) return bad(res.error, res.status);
    return ok({ image: res.image, hidden_fields: res.hidden_fields, cookies: res.cookies, captcha_id: res.captcha_id });
  }

  // ---------- FILE UPLOAD (R2) + admin file view ----------
  if (path === P + "/upload" && m === "POST") {
    const no = r2("Upload"); if (no) return no;
    let fd; try { fd = await c.request.formData(); } catch { return bad("Invalid upload"); }
    const kind = String(fd.get("kind") || ""), id = num(fd.get("id"));
    const map = { series_pdf: ["omr_series", "paper_pdf_key", ["pdf"], 25], series_preview: ["omr_series", "preview_key", ["jpg", "png", "webp"], 3], shift_pdf: ["omr_shifts", "paper_pdf_key", ["pdf"], 25], shift_preview: ["omr_shifts", "preview_key", ["jpg", "png", "webp"], 3] };
    const spec = map[kind]; if (!spec) return bad("Invalid upload kind");
    const row = await DB.prepare(`SELECT ${spec[1]} k FROM ${spec[0]} WHERE id=?`).bind(id).first(); if (!row) return bad("Target not found", 404);
    const f = await readUpload(fd.get("file"), spec[2], spec[3] * 1048576); if (f.error) return bad(f.error);
    const key = `omr/${kind}/${id}/${crypto.randomUUID().replace(/-/g, "")}.${f.ext}`;
    await env.FILES.put(key, f.buf, { httpMetadata: { contentType: f.type } });
    await DB.prepare(`UPDATE ${spec[0]} SET ${spec[1]}=? WHERE id=?`).bind(key, id).run();
    if (row.k) await env.FILES.delete(row.k).catch(() => {});
    await c.audit(a.id, "file.upload", kind, id, { key, bytes: f.buf.byteLength });
    return ok({ key });
  }
  // External links (Google Drive / any https file) as an alternative to R2 uploads.
  if (path === P + "/links" && m === "PUT") {
    const b = await c.body() || {}, tbl = b.target === "shift" ? "omr_shifts" : b.target === "series" ? "omr_series" : null; if (!tbl) return bad("Invalid target");
    const row = await DB.prepare(`SELECT paper_pdf_key,preview_key FROM ${tbl} WHERE id=?`).bind(num(b.id)).first(); if (!row) return bad("Not found", 404);
    const sets = [], args = [];
    for (const [field, col, kind] of [["paper_url", "paper_pdf_key", "pdf"], ["preview_url", "preview_key", "image"]]) {
      if (b[field] === undefined) continue;
      const l = normalizeLink(b[field], kind); if (l.error) return bad(`${field === "paper_url" ? "Question paper" : "Preview"} link: ${l.error}`);
      sets.push(col + "=?"); args.push(l.value);
      if (row[col] && !isLink(row[col]) && env.FILES) await env.FILES.delete(row[col]).catch(() => {});
    }
    if (!sets.length) return bad("Nothing to update");
    await DB.prepare(`UPDATE ${tbl} SET ${sets.join(",")} WHERE id=?`).bind(...args, num(b.id)).run();
    await c.audit(a.id, "file.link", b.target, b.id, { fields: sets.map((x) => x.split("=")[0]) });
    return ok();
  }
  r = path.match(/^\/api\/admin\/omr\/(series|shifts)\/(\d+)\/file$/);
  if (r && m === "GET") {
    const col = q.get("kind") === "pdf" ? "paper_pdf_key" : "preview_key";
    const row = await DB.prepare(`SELECT ${col} k FROM omr_${r[1]} WHERE id=?`).bind(num(r[2])).first(); if (!row || !row.k) return bad("Not uploaded", 404);
    if (isLink(row.k)) return ok({ url: row.k });
    const no = r2("File"); if (no) return no;
    const o = await env.FILES.get(row.k); if (!o) return bad("File missing", 404);
    return c.file(o, o.httpMetadata?.contentType || "application/octet-stream", { "Content-Disposition": "inline" });
  }

  // ---------- QUESTIONS / ANSWER KEY ----------
  r = path.match(/^\/api\/admin\/omr\/series\/(\d+)\/questions$/);
  if (r && m === "GET") {
    const page = Math.max(1, num(q.get("page"), 1)), size = Math.min(200, Math.max(10, num(q.get("limit"), 50)));
    const tot = (await DB.prepare("SELECT COUNT(*) n FROM omr_questions WHERE series_id=?").bind(num(r[1])).first()).n;
    const rows = (await DB.prepare("SELECT q.*,s.name subject FROM omr_questions q LEFT JOIN omr_subjects s ON s.id=q.subject_id WHERE q.series_id=? ORDER BY q.seq LIMIT ? OFFSET ?").bind(num(r[1]), size, (page - 1) * size).all()).results;
    const versions = (await DB.prepare("SELECT version,source,created_at,created_by FROM omr_key_versions WHERE series_id=? ORDER BY version DESC LIMIT 20").bind(num(r[1])).all()).results;
    return ok({ total: tot, page, pages: Math.max(1, Math.ceil(tot / size)), questions: rows, versions });
  }
  async function snapshot(seriesId, source) {
    const ser = await DB.prepare("SELECT key_version FROM omr_series WHERE id=?").bind(seriesId).first();
    const rows = (await DB.prepare("SELECT qno,correct,status,subject_id FROM omr_questions WHERE series_id=? ORDER BY qno").bind(seriesId).all()).results;
    const nv = ser.key_version + 1;
    await DB.batch([DB.prepare("UPDATE omr_series SET key_version=? WHERE id=?").bind(nv, seriesId), DB.prepare("INSERT INTO omr_key_versions(series_id,version,source,snapshot,created_by) VALUES(?,?,?,?,?)").bind(seriesId, nv, source, JSON.stringify(rows), a.id)]);
    return nv;
  }
  r = path.match(/^\/api\/admin\/omr\/questions\/(\d+)$/);
  if (r && m === "PUT") {
    const qr = await DB.prepare("SELECT q.*,s.exam_id FROM omr_questions q JOIN omr_series s ON s.id=q.series_id WHERE q.id=?").bind(num(r[1])).first(); if (!qr) return bad("Question not found", 404);
    const b = await c.body() || {};
    const status = oneOf(b.status ?? qr.status, ["active", "bonus", "cancelled"], null); if (!status) return bad("Invalid status");
    let correct = b.correct === undefined ? qr.correct : String(b.correct || "").toUpperCase().replace(/\s+/g, "") || null;
    if (correct && !correct.split(",").every((x) => ["A", "B", "C", "D"].includes(x))) return bad("Answer must be A, B, C, D (or A,B for multiple accepted)");
    if (status === "active" && !correct) return bad("An active question needs a correct answer");
    let subj = b.subject_id === undefined ? qr.subject_id : num(b.subject_id, null);
    if (subj && !(await DB.prepare("SELECT 1 x FROM omr_subjects WHERE id=? AND exam_id=?").bind(subj, qr.exam_id).first())) return bad("Invalid subject for this exam");
    const topic = b.topic_id === undefined ? qr.topic_id : num(b.topic_id, null);
    if (topic && !(await DB.prepare("SELECT 1 x FROM omr_topics WHERE id=? AND subject_id=?").bind(topic, subj).first())) return bad("Topic does not belong to the subject");
    const mk = b.marks === undefined ? qr.marks : (b.marks === "" || b.marks === null ? null : Number(b.marks)), ng = b.neg_marks === undefined ? qr.neg_marks : (b.neg_marks === "" || b.neg_marks === null ? null : Number(b.neg_marks));
    if ((mk !== null && !(mk >= 0)) || (ng !== null && !(ng >= 0))) return bad("Marks must be non-negative numbers");
    const t = (k) => (b[k] === undefined ? qr[k] : str(b[k], 4000));
    await DB.prepare("UPDATE omr_questions SET question_text=?,opt_a=?,opt_b=?,opt_c=?,opt_d=?,opt_e=?,correct=?,subject_id=?,topic_id=?,status=?,marks=?,neg_marks=? WHERE id=?").bind(t("question_text"), t("opt_a"), t("opt_b"), t("opt_c"), t("opt_d"), t("opt_e"), correct, subj, topic, status, mk, ng, qr.id).run();
    const keyChanged = correct !== qr.correct || status !== qr.status || mk !== qr.marks || ng !== qr.neg_marks;
    const ver = keyChanged ? await snapshot(qr.series_id, `edit Q${qr.qno}`) : null;
    if (keyChanged) await refreshKeyString(DB, qr.series_id);
    await c.audit(a.id, "question.update", "question", qr.id, { series: qr.series_id, qno: qr.qno, from: qr.correct, to: correct, status });
    return ok({ key_version: ver, needs_rescore: keyChanged && await hasSubs("series_id=?", qr.series_id) });
  }

  // Apply answers (and optionally subject/topic) produced by the master-key matcher to one series in a single call.
  r = path.match(/^\/api\/admin\/omr\/series\/(\d+)\/set-keys$/);
  if (r && m === "POST") {
    const sid = num(r[1]), ser = await DB.prepare("SELECT * FROM omr_series WHERE id=?").bind(sid).first(); if (!ser) return bad("Series not found", 404);
    const b = await c.body(2 * 1048576) || {}; if (!Array.isArray(b.items) || !b.items.length || b.items.length > 500) return bad("items: 1-500 entries of {qno, correct, subject_id, topic_id}");
    const subs = new Set((await DB.prepare("SELECT id FROM omr_subjects WHERE exam_id=?").bind(ser.exam_id).all()).results.map((x) => x.id));
    const items = [];
    for (const it of b.items) {
      const qno = Number(it.qno); if (!Number.isInteger(qno) || qno < 1) return bad("Invalid question number");
      const correct = it.correct === undefined || it.correct === null || it.correct === "" ? null : String(it.correct).toUpperCase().replace(/\s+/g, "");
      if (correct && !correct.split(",").every((x) => ["A", "B", "C", "D"].includes(x))) return bad(`Q${qno}: invalid answer "${it.correct}"`);
      const subject_id = it.subject_id == null ? null : Number(it.subject_id); if (subject_id !== null && !subs.has(subject_id)) return bad(`Q${qno}: invalid subject`);
      items.push({ qno, correct, subject_id, topic_id: it.topic_id == null ? null : Number(it.topic_id) });
    }
    const J = JSON.stringify(items);
    const f = (col) => `COALESCE((SELECT json_extract(j.value,'$.${col}') FROM json_each(?) j WHERE json_extract(j.value,'$.qno')=omr_questions.qno),${col})`;
    const res = await DB.prepare(`UPDATE omr_questions SET correct=${f("correct")},subject_id=${f("subject_id")},topic_id=${f("topic_id")} WHERE series_id=? AND qno IN (SELECT json_extract(value,'$.qno') FROM json_each(?))`).bind(J, J, J, sid, J).run();
    const nv = await snapshot(sid, str(b.source, 60) || "master-key match");
    await refreshKeyString(DB, sid);
    await c.audit(a.id, "key.setkeys", "series", sid, { items: items.length, updated: res.meta.changes, version: nv, source: b.source });
    return ok({ updated: res.meta.changes, key_version: nv, needs_rescore: await hasSubs("series_id=?", sid) });
  }
  // Admin debugging: run a REAL portal lookup once and see exactly what the portal answered (to tune success text / detail patterns).
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/portal-trial$/);
  if (r && m === "POST") {
    const st = await DB.prepare("SELECT * FROM omr_exam_settings WHERE exam_id=?").bind(num(r[1])).first();
    if (!st || !st.verify_portal) return bad("Save the exam with verification method 4 first.", 409);
    const b = await c.body() || {}; if (!b.application_no || !/^\d{4}-\d{2}-\d{2}$/.test(String(b.dob || ""))) return bad("application_no and dob (YYYY-MM-DD) required");
    const res = await portalVerify(DB, num(r[1]), st, { application_no: String(b.application_no).trim(), dob: b.dob, captcha_id: b.captcha_id, captcha_text: b.captcha_text, debug: true });
    if (res.error) return bad(res.error, res.status);
    await c.audit(a.id, "portal.trial", "exam", r[1], { ok: res.ok });
    return ok({ accepted: res.ok, ...res.debug });
  }

  r = path.match(/^\/api\/admin\/omr\/series\/(\d+)\/import$/);
  if (r && m === "POST") {
    const sid = num(r[1]), ser = await DB.prepare("SELECT * FROM omr_series WHERE id=?").bind(sid).first(); if (!ser) return bad("Series not found", 404);
    const e = await c.getExam(ser.exam_id), b = await c.body(3 * 1048576); if (!b) return bad("Invalid or too large request");
    const p = parseKeyFile(b.format, b.data); if (p.error) return bad(p.error);
    const subs = (await DB.prepare("SELECT name FROM omr_subjects WHERE exam_id=?").bind(e.id).all()).results.map((x) => x.name.toLowerCase());
    const v = validateRows(p.rows, { total_questions: e.total_questions, series_code: ser.display_code || ser.code, subjects: new Set(subs), create_subjects: b.create_subjects !== false, keyless: b.keyless === true });
    const hasSub = await hasSubs("series_id=?", sid);
    const existing = (await DB.prepare("SELECT qno FROM omr_questions WHERE series_id=?").bind(sid).all()).results.map((x) => x.qno);
    if (hasSub && !v.errors.length) {
      const inc = new Set(v.questions.map((x) => x.qno));
      if (existing.length !== inc.size || existing.some((n) => !inc.has(n))) v.errors.push("Students have already submitted this series: the set of question numbers cannot change (only answers/subjects/marks can be updated).");
    }
    const newSubjects = [...new Set(v.questions.map((x) => x.subject).filter((s) => s && !subs.includes(s.toLowerCase())))];
    if (subs.length + newSubjects.length > 40) v.errors.push("Too many subjects (max 40)");
    if (v.errors.length) return bad("Validation failed - nothing was saved.", 422, { errors: v.errors.slice(0, 60), warnings: v.warnings });
    const bySubject = {}; v.questions.forEach((x) => { bySubject[x.subject] = (bySubject[x.subject] || 0) + 1; });
    if (b.commit !== true) return ok({ dry_run: true, count: v.questions.length, warnings: v.warnings, new_subjects: newSubjects, by_subject: bySubject, existing_questions: existing.length, will_replace: existing.length > 0 });
    const J = JSON.stringify(v.questions);
    const st = [];
    for (const s of newSubjects) st.push(DB.prepare("INSERT OR IGNORE INTO omr_subjects(exam_id,name,sort_order) VALUES(?,?,(SELECT COUNT(*) FROM omr_subjects WHERE exam_id=?))").bind(e.id, s, e.id));
    for (const t of v.questions.filter((x) => x.topic)) st.push(DB.prepare("INSERT OR IGNORE INTO omr_topics(subject_id,name) SELECT id,? FROM omr_subjects WHERE exam_id=? AND lower(name)=lower(?)").bind(t.topic, e.id, t.subject));
    if (!hasSub) st.push(DB.prepare("DELETE FROM omr_questions WHERE series_id=?").bind(sid));
    const SEL = "SELECT ?,json_extract(j.value,'$.qno'),json_extract(j.value,'$.seq'),json_extract(j.value,'$.question_text'),json_extract(j.value,'$.opt_a'),json_extract(j.value,'$.opt_b'),json_extract(j.value,'$.opt_c'),json_extract(j.value,'$.opt_d'),json_extract(j.value,'$.opt_e'),json_extract(j.value,'$.correct'),(SELECT id FROM omr_subjects WHERE exam_id=? AND lower(name)=lower(json_extract(j.value,'$.subject'))),(SELECT t.id FROM omr_topics t JOIN omr_subjects s ON s.id=t.subject_id WHERE s.exam_id=? AND lower(s.name)=lower(json_extract(j.value,'$.subject')) AND lower(t.name)=lower(json_extract(j.value,'$.topic'))),json_extract(j.value,'$.status'),json_extract(j.value,'$.marks'),json_extract(j.value,'$.neg_marks') FROM json_each(?) j WHERE true";
    st.push(DB.prepare("INSERT INTO omr_questions(series_id,qno,seq,question_text,opt_a,opt_b,opt_c,opt_d,opt_e,correct,subject_id,topic_id,status,marks,neg_marks) " + SEL + " ON CONFLICT(series_id,qno) DO UPDATE SET question_text=excluded.question_text,opt_a=excluded.opt_a,opt_b=excluded.opt_b,opt_c=excluded.opt_c,opt_d=excluded.opt_d,opt_e=excluded.opt_e,correct=excluded.correct,subject_id=excluded.subject_id,topic_id=excluded.topic_id,status=excluded.status,marks=excluded.marks,neg_marks=excluded.neg_marks").bind(sid, e.id, e.id, J));
    await DB.batch(st);
    const nv = existing.length ? await snapshot(sid, "import " + b.format) : (await DB.prepare("INSERT INTO omr_key_versions(series_id,version,source,snapshot,created_by) VALUES(?,?,?,?,?)").bind(sid, ser.key_version, "import " + b.format, JSON.stringify(v.questions.map((x) => ({ qno: x.qno, correct: x.correct, status: x.status, subject: x.subject }))), a.id).run(), ser.key_version);
    await refreshKeyString(DB, sid);
    await c.audit(a.id, "key.import", "series", sid, { rows: v.questions.length, format: b.format, version: nv });
    return ok({ imported: v.questions.length, key_version: nv, needs_rescore: hasSub, warnings: v.warnings });
  }

  // ---------- VERIFICATION QUEUE ----------
  if (path === P + "/verifications" && m === "GET") {
    const page = Math.max(1, num(q.get("page"), 1)), size = 30; const w = ["1=1"], args = [];
    if (q.get("exam_id")) { w.push("v.exam_id=?"); args.push(num(q.get("exam_id"))); }
    if (["pending", "approved", "rejected"].includes(q.get("status"))) { w.push("v.status=?"); args.push(q.get("status")); }
    if (q.get("q")) { w.push("(v.name LIKE ? OR v.app_last4=?)"); args.push("%" + q.get("q").slice(0, 40) + "%", q.get("q").slice(0, 4)); }
    const tot = (await DB.prepare(`SELECT COUNT(*) n FROM omr_verifications v WHERE ${w.join(" AND ")}`).bind(...args).first()).n;
    const rows = (await DB.prepare(`SELECT v.id,v.exam_id,v.name,v.app_last4,(v.roll_hash IS NOT NULL) has_roll,v.method,(v.proof_key IS NOT NULL) has_proof,(CASE WHEN v.proof_key LIKE 'https://%' THEN v.proof_key END) proof_url,v.status,v.review_note,v.created_at,v.reviewed_at,u.email FROM omr_verifications v JOIN users u ON u.id=v.user_id WHERE ${w.join(" AND ")} ORDER BY (v.status='pending') DESC,v.id DESC LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size).all()).results;
    return ok({ total: tot, page, pages: Math.max(1, Math.ceil(tot / size)), verifications: rows });
  }
  r = path.match(/^\/api\/admin\/omr\/verifications\/(\d+)\/proof$/);
  if (r && m === "GET") {
    const v = await DB.prepare("SELECT proof_key FROM omr_verifications WHERE id=?").bind(num(r[1])).first(); if (!v || !v.proof_key) return bad("No proof uploaded", 404);
    if (isLink(v.proof_key)) { await c.audit(a.id, "proof.view", "verification", r[1]); return ok({ url: v.proof_key }); }
    const no = r2("Proof"); if (no) return no;
    const o = await env.FILES.get(v.proof_key); if (!o) return bad("File missing", 404);
    await c.audit(a.id, "proof.view", "verification", r[1]);
    return c.file(o, o.httpMetadata?.contentType || "application/octet-stream", { "Content-Disposition": "inline", "Cache-Control": "no-store" });
  }
  r = path.match(/^\/api\/admin\/omr\/verifications\/(\d+)\/(approve|reject)$/);
  if (r && m === "POST") {
    const id = num(r[1]), v = await DB.prepare("SELECT * FROM omr_verifications WHERE id=?").bind(id).first(); if (!v) return bad("Not found", 404);
    const b = await c.body() || {};
    if (r[2] === "approve") {
      if (v.status === "approved") return bad("Already approved", 409);
      if (v.status !== "pending") return bad("Only pending requests can be approved", 409);
      if (v.method === "official_proof" && !v.proof_key) return bad("This exam requires the official admit-card proof. The student has not attached it yet.", 422);
      // Admin re-types the details seen on the admit card; the server compares keyed hashes (raw values are never stored).
      const app = String(b.application_no || "").trim().toUpperCase().replace(/\s+/g, ""), dob = String(b.dob || "");
      const ah = await c.hash("app", v.exam_id, app), dh = await c.hash("dob", v.exam_id, app + ":" + dob);
      if (!ah) return bad("OMR_HASH_SECRET is not configured", 503);
      if (ah !== v.app_hash || dh !== v.dob_hash) return bad("The application number / date of birth you typed does not match the student's entry. Check the admit card.", 422);
      if (v.roll_hash) { const rh = await c.hash("roll", v.exam_id, String(b.roll_no || "").trim().toUpperCase().replace(/\s+/g, "")); if (rh !== v.roll_hash) return bad("Roll number does not match the student's entry.", 422); }
      await DB.prepare("UPDATE omr_verifications SET status='approved',review_note=?,reviewed_by=?,reviewed_at=? WHERE id=?").bind(str(b.note, 500), a.id, now(), id).run();
    } else {
      if (await hasSubs("verification_id=?", id)) return bad("This student already submitted; verification cannot be rejected.", 409);
      await DB.prepare("UPDATE omr_verifications SET status='rejected',review_note=?,reviewed_by=?,reviewed_at=? WHERE id=?").bind(str(b.note, 500) || "Rejected", a.id, now(), id).run();
    }
    await c.audit(a.id, "verification." + r[2], "verification", id, { last4: v.app_last4 });
    return ok();
  }

  // ---------- SUBMISSIONS ----------
  const subWhere = () => { const w = ["s.exam_id=?"], args = [num(q.get("exam_id"))]; if (q.get("shift_id")) { w.push("s.shift_id=?"); args.push(num(q.get("shift_id"))); } if (q.get("series_id")) { w.push("s.series_id=?"); args.push(num(q.get("series_id"))); } if (q.get("valid") === "0" || q.get("valid") === "1") { w.push("s.is_valid=?"); args.push(num(q.get("valid"))); } if (q.get("q")) { w.push("(s.id LIKE ? OR v.name LIKE ? OR v.app_last4=?)"); const t = q.get("q").slice(0, 40); args.push(t + "%", "%" + t + "%", t.slice(0, 4)); } return { w: w.join(" AND "), args }; };
  if (path === P + "/submissions" && m === "GET") {
    if (!q.get("exam_id")) return bad("exam_id required");
    const page = Math.max(1, num(q.get("page"), 1)), size = 30, { w, args } = subWhere();
    const tot = (await DB.prepare(`SELECT COUNT(*) n FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id WHERE ${w}`).bind(...args).first()).n;
    const rows = (await DB.prepare(`SELECT s.id,v.name,v.app_last4,h.name shift,COALESCE(se.display_code,se.code) series,s.correct_count,s.wrong_count,s.unattempted_count,s.e_count,s.raw_score,s.normalized_score,s.final_score,s.max_marks,s.percentage,s.qualified,s.is_valid,s.invalid_reason,s.submitted_at,s.attempts_used FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id JOIN omr_shifts h ON h.id=s.shift_id JOIN omr_series se ON se.id=s.series_id WHERE ${w} ORDER BY s.final_score DESC,s.submitted_at LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size).all()).results;
    return ok({ total: tot, page, pages: Math.max(1, Math.ceil(tot / size)), submissions: rows });
  }
  if (path === P + "/submissions/export" && m === "GET") {
    if (!q.get("exam_id")) return bad("exam_id required");
    const cur = num(q.get("cursor"), 0), { w, args } = subWhere();
    const rows = (await DB.prepare(`SELECT s.rowid rid,s.id,v.name,v.app_last4,h.name shift,COALESCE(se.display_code,se.code) series,s.correct_count,s.wrong_count,s.unattempted_count,s.e_count,s.raw_score,s.normalized_score,s.final_score,s.max_marks,s.percentage,s.qualified,s.is_valid,s.submitted_at FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id JOIN omr_shifts h ON h.id=s.shift_id JOIN omr_series se ON se.id=s.series_id WHERE ${w} AND s.rowid>? ORDER BY s.rowid LIMIT 500`).bind(...args, cur).all()).results;
    const esc = (x) => { const t = x === null || x === undefined ? "" : String(x); const safe = /^[=+\-@]/.test(t) ? "'" + t : t; return /[",\n]/.test(safe) ? '"' + safe.replace(/"/g, '""') + '"' : safe; };
    const head = "submission_id,name,application_last4,shift,series,correct,wrong,unattempted,option_e,raw_score,normalized_score,final_score,max_marks,percentage,qualified,valid,submitted_at\n";
    const csv = rows.map((x) => [x.id, x.name, x.app_last4, x.shift, x.series, x.correct_count, x.wrong_count, x.unattempted_count, x.e_count, x.raw_score, x.normalized_score, x.final_score, x.max_marks, x.percentage, x.qualified ? "yes" : "no", x.is_valid ? "yes" : "no", x.submitted_at].map(esc).join(",")).join("\n");
    return ok({ header: cur === 0 ? head : "", csv: csv ? csv + "\n" : "", next_cursor: rows.length === 500 ? rows[rows.length - 1].rid : null });
  }
  r = path.match(/^\/api\/admin\/omr\/submissions\/([A-Z0-9-]+)$/);
  if (r && m === "GET") {
    const s = await DB.prepare("SELECT s.*,v.name,v.app_last4 FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id WHERE s.id=?").bind(r[1]).first(); if (!s) return bad("Not found", 404);
    const ans = (await DB.prepare("SELECT a.qno,a.selected,q.correct,a.result,a.marks FROM omr_answers a JOIN omr_questions q ON q.series_id=? AND q.qno=a.qno WHERE a.submission_id=? ORDER BY q.seq").bind(s.series_id, s.id).all()).results;
    delete s.app_hash; delete s.roll_hash; return ok({ submission: s, answers: ans });
  }
  // Delete a student's submission so they can submit again (purge = also remove their verification => they must verify again).
  r = path.match(/^\/api\/admin\/omr\/submissions\/([A-Z0-9-]+)\/delete$/);
  if (r && m === "POST") {
    const b = await c.body() || {}, reason = str(b.reason, 300); if (!reason) return bad("A reason is required");
    const s = await DB.prepare("SELECT s.*,v.app_last4,v.name FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id WHERE s.id=?").bind(r[1]).first(); if (!s) return bad("Not found", 404);
    const st = [DB.prepare("DELETE FROM omr_attempts WHERE submission_id=?").bind(s.id), DB.prepare("DELETE FROM omr_answers WHERE submission_id=?").bind(s.id), DB.prepare("DELETE FROM omr_subject_stats WHERE submission_id=?").bind(s.id), DB.prepare("DELETE FROM omr_submissions WHERE id=?").bind(s.id), DB.prepare("DELETE FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(s.exam_id, s.user_id)];
    if (b.purge === true) st.push(DB.prepare("DELETE FROM omr_verifications WHERE id=?").bind(s.verification_id));
    await DB.batch(st);
    await c.audit(a.id, "submission.delete", "submission", s.id, { reason, purge: b.purge === true, student: s.name, last4: s.app_last4, shift: s.shift_id, series: s.series_id, raw: s.raw_score });
    return ok({ deleted: true, purged: b.purge === true });
  }
  r = path.match(/^\/api\/admin\/omr\/submissions\/([A-Z0-9-]+)\/(invalidate|restore)$/);
  if (r && m === "POST") {
    const b = await c.body() || {}, reason = str(b.reason, 300);
    if (r[2] === "invalidate" && !reason) return bad("A reason is required");
    const x = await DB.prepare("UPDATE omr_submissions SET is_valid=?,invalid_reason=? WHERE id=?").bind(r[2] === "restore" ? 1 : 0, r[2] === "restore" ? null : reason, r[1]).run();
    if (!x.meta.changes) return bad("Not found", 404);
    await c.audit(a.id, "submission." + r[2], "submission", r[1], { reason }); return ok();
  }
  if (path === P + "/duplicates" && m === "GET") {
    if (!q.get("exam_id")) return bad("exam_id required"); const id = num(q.get("exam_id"));
    const attempts = (await DB.prepare("SELECT id,action,entity,details,created_at FROM omr_audit_logs WHERE action='duplicate_attempt' AND (entity_id=? OR entity_id IN (SELECT id FROM omr_submissions WHERE exam_id=?)) ORDER BY id DESC LIMIT 100").bind(String(id), id).all()).results;
    const same = (await DB.prepare("SELECT lower(name) name,app_last4,COUNT(*) n,GROUP_CONCAT(id) verification_ids FROM omr_verifications WHERE exam_id=? AND status!='rejected' GROUP BY lower(name),app_last4 HAVING COUNT(*)>1 LIMIT 100").bind(id).all()).results;
    return ok({ blocked_attempts: attempts, same_name_and_last4: same, note: "Exact duplicate application/roll numbers are rejected by database constraints; this list helps spot near-duplicates and blocked attempts." });
  }

  // ---------- ANALYSIS & LEADERBOARD ----------
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/analysis$/);
  if (r && m === "GET") {
    const id = num(r[1]);
    const agg = "COUNT(*) n,ROUND(AVG(final_score),2) avg,MAX(final_score) hi,MIN(final_score) lo,SUM(qualified) qualified,ROUND(AVG(percentage),2) avg_pct";
    const overall = await DB.prepare(`SELECT ${agg} FROM omr_submissions WHERE exam_id=? AND is_valid=1`).bind(id).first();
    const shifts = (await DB.prepare(`SELECT h.id,h.name,COUNT(s.id) n,ROUND(AVG(s.final_score),2) avg,MAX(s.final_score) hi,MIN(s.final_score) lo,SUM(s.qualified) qualified FROM omr_shifts h LEFT JOIN omr_submissions s ON s.shift_id=h.id AND s.is_valid=1 WHERE h.exam_id=? GROUP BY h.id ORDER BY h.sort_order,h.id`).bind(id).all()).results;
    const series = (await DB.prepare(`SELECT se.id,COALESCE(se.display_code,se.code) AS code,se.symbol,h.name shift,COUNT(s.id) n,ROUND(AVG(s.final_score),2) avg,MAX(s.final_score) hi FROM omr_series se JOIN omr_shifts h ON h.id=se.shift_id LEFT JOIN omr_submissions s ON s.series_id=se.id AND s.is_valid=1 WHERE se.exam_id=? GROUP BY se.id ORDER BY h.sort_order,se.code`).bind(id).all()).results;
    const subjects = (await DB.prepare(`SELECT t.name,COUNT(*) n,ROUND(AVG(st.marks),2) avg_marks,ROUND(AVG(st.max_marks),2) max_marks,ROUND(100.0*SUM(st.correct)/NULLIF(SUM(st.attempted),0),2) accuracy FROM omr_subject_stats st JOIN omr_subjects t ON t.id=st.subject_id JOIN omr_submissions s ON s.id=st.submission_id AND s.is_valid=1 WHERE s.exam_id=? GROUP BY t.id ORDER BY t.sort_order,t.id`).bind(id).all()).results;
    return ok({ overall, shifts, series, subjects });
  }
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/leaderboard$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e) return bad("Not found", 404);
    const page = Math.max(1, num(q.get("page"), 1)), size = 30; let w = "", args = [e.id];
    if (q.get("shift_id")) { w = " AND s.shift_id=?"; args.push(num(q.get("shift_id"))); }
    const rk = e.rank_policy === "earliest" ? "ROW_NUMBER() OVER (ORDER BY s.final_score DESC,s.submitted_at,s.id)" : "RANK() OVER (ORDER BY s.final_score DESC)";
    const n = (await DB.prepare(`SELECT COUNT(*) n FROM omr_submissions s WHERE s.exam_id=? AND s.is_valid=1${w}`).bind(...args).first()).n;
    const rows = (await DB.prepare(`SELECT * FROM (SELECT s.id,${rk} rnk,v.name,v.app_last4,h.name shift,COALESCE(se.display_code,se.code) series,s.raw_score,s.final_score,s.percentage,s.qualified,s.submitted_at FROM omr_submissions s JOIN omr_verifications v ON v.id=s.verification_id JOIN omr_shifts h ON h.id=s.shift_id JOIN omr_series se ON se.id=s.series_id WHERE s.exam_id=? AND s.is_valid=1${w}) ORDER BY rnk,submitted_at LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size).all()).results;
    return ok({ total: n, page, pages: Math.max(1, Math.ceil(n / size)), rows });
  }

  // ---------- NORMALIZATION ----------
  const normSql = (e) => {
    const nExpr = "ROUND(raw_score*?+?,4)", basis = e.qualify_basis === "raw" ? "raw_score" : nExpr;
    return { set: `norm_adjustment=ROUND(raw_score*(?-1)+?,4),normalized_score=${nExpr},final_score=${nExpr},percentage=ROUND(${basis}*100.0/NULLIF(max_marks,0),4),qualified=CASE WHEN ROUND(${basis}*100.0/NULLIF(max_marks,0),4)>=? THEN 1 ELSE 0 END`, basisRaw: e.qualify_basis === "raw" };
  };
  const normArgs = (e, mul, adj) => { const base = [mul, adj, mul, adj]; if (!normSql(e).basisRaw) base.push(mul, adj, mul, adj); base.push(e.qualify_percent); return base; };
  async function normInput() {
    const b = await c.body() || {}, e = await c.getExam(num(b.exam_id)); if (!e) return { error: bad("Exam not found", 404) };
    const sh = await DB.prepare("SELECT id,name FROM omr_shifts WHERE id=? AND exam_id=?").bind(num(b.shift_id), e.id).first(); if (!sh) return { error: bad("Shift not found in this exam", 404) };
    const mul = b.multiplier === undefined || b.multiplier === "" ? 1 : Number(b.multiplier), adj = b.adjustment === undefined || b.adjustment === "" ? 0 : Number(b.adjustment);
    if (!Number.isFinite(mul) || mul <= 0 || mul > 10 || !Number.isFinite(adj) || Math.abs(adj) > e.max_marks) return { error: bad("Multiplier must be 0-10 and adjustment within the exam's marks range") };
    return { b, e, sh, mul, adj };
  }
  if (path === P + "/normalization/preview" && m === "POST") {
    const i = await normInput(); if (i.error) return i.error;
    const pv = await DB.prepare(`SELECT COUNT(*) n,ROUND(AVG(raw_score),3) avg_raw,ROUND(AVG(raw_score*?+?),3) avg_new,ROUND(MIN(raw_score*?+?),3) min_new,ROUND(MAX(raw_score*?+?),3) max_new,SUM(qualified) qualified_now,SUM(CASE WHEN ${i.e.qualify_basis === "raw" ? "raw_score" : "(raw_score*?+?)"}*100.0/NULLIF(max_marks,0)>=? THEN 1 ELSE 0 END) qualified_after FROM omr_submissions WHERE exam_id=? AND shift_id=? AND is_valid=1`).bind(i.mul, i.adj, i.mul, i.adj, i.mul, i.adj, ...(i.e.qualify_basis === "raw" ? [] : [i.mul, i.adj]), i.e.qualify_percent, i.e.id, i.sh.id).first();
    return ok({ preview: pv, shift: i.sh.name, note: "Preview only - nothing has been changed." });
  }
  if (path === P + "/normalization/apply" && m === "POST") {
    const i = await normInput(); if (i.error) return i.error;
    const source = str(i.b.source, 300); if (!source) return bad("Source / reference of the official normalization is required");
    const cnt = (await DB.prepare("SELECT COUNT(*) n FROM omr_submissions WHERE exam_id=? AND shift_id=?").bind(i.e.id, i.sh.id).first()).n;
    const sq = normSql(i.e);
    await DB.batch([
      DB.prepare("UPDATE omr_normalization SET is_active=0 WHERE exam_id=? AND shift_id=? AND is_active=1").bind(i.e.id, i.sh.id),
      DB.prepare("INSERT INTO omr_normalization(exam_id,shift_id,multiplier,adjustment,source,reason,applied_by,affected_count) VALUES(?,?,?,?,?,?,?,?)").bind(i.e.id, i.sh.id, i.mul, i.adj, source, str(i.b.reason, 500), a.id, cnt),
      DB.prepare(`UPDATE omr_submissions SET ${sq.set} WHERE exam_id=? AND shift_id=?`).bind(i.mul, i.adj, ...normArgs(i.e, i.mul, i.adj), i.e.id, i.sh.id),
      DB.prepare("UPDATE omr_exams SET normalization_status='applied',updated_at=? WHERE id=?").bind(now(), i.e.id),
    ]);
    await c.audit(a.id, "normalization.apply", "shift", i.sh.id, { exam: i.e.id, multiplier: i.mul, adjustment: i.adj, source, affected: cnt });
    return ok({ affected: cnt });
  }
  if (path === P + "/normalization/revert" && m === "POST") {
    const b = await c.body() || {}, e = await c.getExam(num(b.exam_id)); if (!e) return bad("Exam not found", 404);
    const sh = await DB.prepare("SELECT id FROM omr_shifts WHERE id=? AND exam_id=?").bind(num(b.shift_id), e.id).first(); if (!sh) return bad("Shift not found", 404);
    const basis = e.qualify_basis === "raw" ? "raw_score" : "raw_score";
    await DB.batch([
      DB.prepare("UPDATE omr_normalization SET is_active=0 WHERE exam_id=? AND shift_id=? AND is_active=1").bind(e.id, sh.id),
      DB.prepare(`UPDATE omr_submissions SET norm_adjustment=NULL,normalized_score=NULL,final_score=raw_score,percentage=ROUND(${basis}*100.0/NULLIF(max_marks,0),4),qualified=CASE WHEN ROUND(${basis}*100.0/NULLIF(max_marks,0),4)>=? THEN 1 ELSE 0 END WHERE exam_id=? AND shift_id=?`).bind(e.qualify_percent, e.id, sh.id),
      DB.prepare("UPDATE omr_exams SET normalization_status=CASE WHEN EXISTS(SELECT 1 FROM omr_normalization WHERE exam_id=? AND is_active=1) THEN 'applied' ELSE 'none' END WHERE id=?").bind(e.id, e.id),
    ]);
    await c.audit(a.id, "normalization.revert", "shift", sh.id, { exam: e.id, note: str(b.reason, 300) });
    return ok();
  }
  r = path.match(/^\/api\/admin\/omr\/exams\/(\d+)\/normalization$/);
  if (r && m === "GET") return ok({ history: (await DB.prepare("SELECT n.*,h.name shift FROM omr_normalization n JOIN omr_shifts h ON h.id=n.shift_id WHERE n.exam_id=? ORDER BY n.id DESC LIMIT 100").bind(num(r[1])).all()).results });

  // ---------- RESCORE (after answer-key or marking-scheme changes) - chunked to respect D1 per-request limits ----------
  if (path === P + "/rescore" && m === "POST") {
    const b = await c.body() || {}, e = await c.getExam(num(b.exam_id)); if (!e) return bad("Exam not found", 404);
    const cursor = num(b.cursor, 0), limit = Math.min(12, Math.max(1, num(b.limit, 10)));
    const rows = (await DB.prepare(`SELECT rowid rid,id,series_id,shift_id FROM omr_submissions WHERE exam_id=? AND rowid>?${b.series_id ? " AND series_id=?" : ""} ORDER BY rowid LIMIT ?`).bind(e.id, cursor, ...(b.series_id ? [num(b.series_id)] : []), limit).all()).results;
    if (!rows.length) { await c.audit(a.id, "rescore.done", "exam", e.id, { series: b.series_id || null }); return ok({ processed: 0, next_cursor: null, done: true }); }
    const ids = rows.map((x) => x.id);
    const ans = (await DB.prepare("SELECT submission_id,qno,selected FROM omr_answers WHERE submission_id IN (SELECT value FROM json_each(?))").bind(JSON.stringify(ids)).all()).results;
    const byId = {}; for (const x of ans) (byId[x.submission_id] ||= {})[x.qno] = x.selected;
    const qcache = {}, vcache = {}, ncache = {}, st = [];
    for (const s of rows) {
      if (!qcache[s.series_id]) { qcache[s.series_id] = (await DB.prepare("SELECT qno,correct,status,marks,neg_marks,subject_id FROM omr_questions WHERE series_id=? ORDER BY seq").bind(s.series_id).all()).results; vcache[s.series_id] = (await DB.prepare("SELECT key_version FROM omr_series WHERE id=?").bind(s.series_id).first()).key_version; }
      if (ncache[s.shift_id] === undefined) ncache[s.shift_id] = (await DB.prepare("SELECT multiplier,adjustment FROM omr_normalization WHERE exam_id=? AND shift_id=? AND is_active=1 ORDER BY id DESC LIMIT 1").bind(e.id, s.shift_id).first()) || null;
      const sc = scoreSubmission(e, qcache[s.series_id], byId[s.id] || {}), nm = ncache[s.shift_id];
      const norm = nm ? normalizedFrom(sc.raw, nm.multiplier, nm.adjustment) : null, fin = finalize(e, sc.raw, norm, sc.max);
      st.push(DB.prepare("UPDATE omr_submissions SET key_version_used=?,total_questions=?,correct_count=?,wrong_count=?,unattempted_count=?,e_count=?,positive_marks=?,negative_marks=?,raw_score=?,norm_adjustment=?,normalized_score=?,final_score=?,max_marks=?,percentage=?,qualified=?,scored_at=? WHERE id=?").bind(vcache[s.series_id], sc.total, sc.correct, sc.wrong, sc.blank, sc.e_count, sc.positive, sc.negative, sc.raw, norm === null ? null : Math.round((norm - sc.raw) * 1e4) / 1e4, norm, fin.final, sc.max, fin.percentage, fin.qualified, now(), s.id));
      st.push(DB.prepare("INSERT OR REPLACE INTO omr_answers(submission_id,qno,selected,result,marks) SELECT ?,json_extract(j.value,'$.q'),json_extract(j.value,'$.s'),json_extract(j.value,'$.r'),json_extract(j.value,'$.m') FROM json_each(?) j").bind(s.id, JSON.stringify(sc.per.map((p) => ({ q: p.qno, s: p.selected, r: p.result, m: p.marks })))));
      st.push(DB.prepare("INSERT OR REPLACE INTO omr_subject_stats(submission_id,subject_id,total,attempted,correct,wrong,blank,e_count,marks,max_marks) SELECT ?,json_extract(j.value,'$.subject_id'),json_extract(j.value,'$.total'),json_extract(j.value,'$.attempted'),json_extract(j.value,'$.correct'),json_extract(j.value,'$.wrong'),json_extract(j.value,'$.blank'),json_extract(j.value,'$.e_count'),json_extract(j.value,'$.marks'),json_extract(j.value,'$.max_marks') FROM json_each(?) j").bind(s.id, JSON.stringify(sc.subjects)));
    }
    await DB.batch(st);
    const last = rows[rows.length - 1].rid;
    return ok({ processed: rows.length, next_cursor: rows.length === limit ? last : null, done: rows.length < limit });
  }

  // ---------- AUDIT ----------
  if (path === P + "/audit" && m === "GET") {
    const page = Math.max(1, num(q.get("page"), 1)), size = 50, w = [], args = [];
    if (q.get("action")) { w.push("action LIKE ?"); args.push(q.get("action").slice(0, 40) + "%"); }
    const rows = (await DB.prepare(`SELECT * FROM omr_audit_logs ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY id DESC LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size).all()).results;
    return ok({ page, logs: rows });
  }
  return null;
}
