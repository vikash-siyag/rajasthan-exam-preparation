// Student-facing OMR API: verification -> paper confirmation -> answer entry -> one-time submission -> result.
import { scoreSubmission, finalize, normalizedFrom, validAnswer } from "./omr-score.js";
import { readUpload, now, num, isLink, normalizeLink } from "./omr.js";
import { portalCaptcha, portalVerify } from "./omr-portal.js";

const negExpr = (e) => (e.negative_den === 1 ? String(e.negative_num) : `${e.negative_num}/${e.negative_den}`);
const maskName = (n) => { const p = String(n || "Student").trim().split(/\s+/); return p.length > 1 ? `${p[0]} ${p[p.length - 1][0].toUpperCase()}.` : p[0]; };
const dobOk = (s) => { if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false; const d = new Date(s + "T00:00:00Z"); if (Number.isNaN(+d) || d.toISOString().slice(0, 10) !== s) return false; const y = d.getUTCFullYear(); return y >= 1940 && y <= new Date().getUTCFullYear() - 14; };
const cleanId = (s, min, max) => { const v = String(s || "").trim().toUpperCase().replace(/\s+/g, ""); return v.length >= min && v.length <= max && /^[A-Z0-9\/\-]+$/.test(v) ? v : null; };

function publicExam(e) {
  return {
    id: e.id, name: e.name, exam_date: e.exam_date, description: e.description, instructions: e.instructions, status: e.status,
    total_questions: e.total_questions, max_marks: e.max_marks, duration_minutes: e.duration_minutes,
    marking: { correct: e.correct_marks, negative: negExpr(e), unattempted: e.unattempted_marks, has_option_e: !!e.has_option_e, e_marks: e.e_marks },
    qualify_percent: e.qualify_percent, result_visibility: e.result_visibility, verification_mode: e.verification_mode, max_submissions: e.max_submissions,
  };
}

// Optional authorized official verification API (configured per exam by the admin). The RSSB site itself (CAPTCHA) is never scraped.
async function officialCheck(env, st, p) {
  const headers = { Accept: "application/json" };
  if (env.OMR_VERIFY_API_KEY) headers.Authorization = "Bearer " + env.OMR_VERIFY_API_KEY;
  const url = new URL(st.verify_api_url), init = { method: st.verify_api_method === "GET" ? "GET" : "POST", headers, signal: AbortSignal.timeout(8000) };
  if (init.method === "GET") { for (const k in p) if (p[k]) url.searchParams.set(k, p[k]); } else { headers["Content-Type"] = "application/json"; init.body = JSON.stringify(p); }
  let res; try { res = await fetch(url, init); } catch { return { error: "The official verification service is not reachable right now. Please try again later.", status: 502 }; }
  if (res.status >= 500) return { error: "The official verification service is not reachable right now. Please try again later.", status: 502 };
  let j = null; try { j = await res.json(); } catch {}
  const get = (o, path) => (path ? path.split(".").reduce((x, k) => (x == null ? undefined : x[k]), o) : undefined);
  let ok = res.ok;
  if (st.verify_success_field) ok = res.ok && String(get(j, st.verify_success_field)).toLowerCase() === String(st.verify_success_value || "true").toLowerCase();
  if (!ok) return { error: "Official verification failed: the official source did not confirm these details (admit card not available). Check your application number and date of birth.", status: 422 };
  const nm = st.verify_name_field ? get(j, st.verify_name_field) : null;
  return { name: typeof nm === "string" && nm.trim() ? nm.trim().slice(0, 80) : null };
}

export async function studentRoutes(c) {
  const { m, path, DB, ok, bad, env } = c;
  const u = await c.getUser(); // optional: exam list/detail, captcha and verify are PUBLIC (no website login needed)

  const myVer = (examId) => (u ? DB.prepare("SELECT * FROM omr_verifications WHERE exam_id=? AND user_id=? ORDER BY id DESC LIMIT 1").bind(examId, u.id).first() : null);
  const mySub = (examId) => (u ? DB.prepare("SELECT * FROM omr_submissions WHERE exam_id=? AND user_id=?").bind(examId, u.id).first() : null);
  const approved = async (examId) => { const v = await myVer(examId); return v && v.status === "approved" ? v : null; };
  const getSt = (examId) => DB.prepare("SELECT * FROM omr_exam_settings WHERE exam_id=?").bind(examId).first();
  const modeOf = (e, st) => (st && st.verify_portal ? "portal" : st && st.verify_official ? "official" : e.verification_mode);
  const newSession = async (userId) => { const token = c.h.randomHex(32); await DB.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)").bind(c.h.randomHex(16), userId, await c.h.sha256(token), new Date(Date.now() + 90 * 864e5).toISOString()).run(); return token; };
  const verInfo = (v) => (v ? { id: v.id, status: v.status, note: v.review_note, has_proof: !!v.proof_key, name: v.name, app_last4: v.app_last4, roll_last4: v.roll_last4, father_name: v.father_name, gender: v.gender, category: v.category, exam_title: v.exam_title, method: v.method } : null);
  const verifyInfo = (e, st) => { const mode = modeOf(e, st); return { mode, official_url: mode === "official" ? st.official_url : null, api: mode === "official" && !!st.verify_api_url, proof_required: mode === "official" && !st.verify_api_url, captcha: mode === "portal" && !!st.portal_captcha_url, portal_note: mode === "portal" ? "I allow this website to open my admit card on the official portal and keep it with my answers." : null }; };
  let r;

  // ---- exams list (public) ----
  if (m === "GET" && path === "/api/omr/exams") {
    const rows = (await DB.prepare("SELECT * FROM omr_exams WHERE status IN ('open','closed') ORDER BY COALESCE(exam_date,'') DESC, id DESC LIMIT 50").all()).results;
    const out = [];
    for (const e of rows) { const v = await myVer(e.id), s2 = await mySub(e.id); out.push({ ...publicExam(e), verification: v ? { id: v.id, status: v.status, note: v.review_note } : null, submission_id: s2 ? s2.id : null }); }
    return ok({ exams: out, signed_in: !!u });
  }

  // ---- exam detail (public; personal parts only when signed in) ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e || !["open", "closed"].includes(e.status)) return bad("Exam not found", 404);
    const shifts = (await DB.prepare("SELECT id,name,shift_date FROM omr_shifts WHERE exam_id=? AND is_active=1 ORDER BY sort_order,id").bind(e.id).all()).results;
    const v = await myVer(e.id), s2 = await mySub(e.id), d = u ? await DB.prepare("SELECT series_id,paper_confirmed_at FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(e.id, u.id).first() : null;
    const st = await getSt(e.id);
    return ok({ signed_in: !!u, verify: verifyInfo(e, st), files_enabled: !!env.FILES, exam: publicExam(e), shifts, verification: verInfo(v), submission_id: s2 ? s2.id : null, attempts: s2 ? { used: s2.attempts_used, max: e.max_submissions } : null, draft: d ? { series_id: d.series_id, confirmed: !!d.paper_confirmed_at } : null });
  }

  // ---- captcha of the official portal (student solves it; only for the "portal" verification method) ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/captcha$/);
  if (r && m === "POST") {
    const e = await c.getExam(num(r[1])); if (!e || e.status !== "open") return bad("This exam is not open", 409);
    const st = await getSt(e.id); if (modeOf(e, st) !== "portal" || !st.portal_captcha_url) return bad("No captcha is needed for this exam", 400);
    if (await c.limited("omr:cap:" + c.ip, 40, 900000)) return bad("Too many captcha requests. Try again later.", 429);
    const res = await portalCaptcha(DB, e.id, st); if (res.error) return bad(res.error, res.status);
    return ok({ captcha_id: res.captcha_id, image: res.image });
  }

  // ---- identity verification (PUBLIC: no website login). Returning students re-enter application number + DOB. ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/verify$/);
  if (r && m === "POST") {
    const e = await c.getExam(num(r[1])); if (!e || !["open", "closed"].includes(e.status)) return bad("This exam is not available", 404);
    if (!env.OMR_HASH_SECRET || String(env.OMR_HASH_SECRET).length < 16) return bad("Verification is not configured yet (server secret OMR_HASH_SECRET missing). Please contact the admin.", 503);
    if (await c.limited("omr:vi:" + c.ip, 40, 900000)) return bad("Too many attempts. Try again later.", 429);
    const b = await c.body(); if (!b) return bad("Invalid request");
    const app = cleanId(b.application_no, 4, 30), roll = b.roll_no ? cleanId(b.roll_no, 3, 30) : null, name = String(b.name || "").trim().replace(/\s+/g, " ");
    if (!app) return bad("Enter a valid application number (letters/digits, 4-30 characters)");
    if (b.roll_no && !roll) return bad("Roll number is invalid");
    if (!dobOk(String(b.dob || ""))) return bad("Enter a valid date of birth");
    const ah = await c.hash("app", e.id, app), dh = await c.hash("dob", e.id, app + ":" + b.dob);
    if (await c.limited("omr:va:" + ah.slice(0, 20), 12, 900000)) return bad("Too many attempts for this application number. Try again later.", 429);
    // returning student: matching application number + DOB gives a fresh session
    const ex = await DB.prepare("SELECT * FROM omr_verifications WHERE exam_id=? AND app_hash=? AND status IN ('pending','approved') LIMIT 1").bind(e.id, ah).first();
    if (ex) {
      if (ex.dob_hash !== dh) return bad("This application number is already registered with a different date of birth.", 403);
      if (u && u.id !== ex.user_id) { await c.audit(u.id, "duplicate_attempt", "verification", e.id, { stage: "verify", user: u.id, last4: app.slice(-4) }); return bad("This application number is already registered for this exam by another account.", 409); }
      return ok({ returning: true, token: u ? null : await newSession(ex.user_id), verification: verInfo(ex) });
    }
    if (e.status !== "open") return bad("This exam is not open for new registrations", 409);
    const userId = u ? u.id : "omr_" + ah.slice(0, 24);
    if (u) {
      const prev = await myVer(e.id);
      if (prev && prev.status !== "rejected") return bad("You already have a verification request for this exam", 409, { status: prev.status });
      if (await mySub(e.id)) return bad("You have already submitted for this exam", 409);
    }
    const st = await getSt(e.id), mode = modeOf(e, st);
    let status = "pending", method = "manual", offName = null, proof = null, note = null, det = {};
    if (mode === "auto") { status = "approved"; method = "auto"; note = "Auto-approved (self-declared, unverified)"; }
    else if (mode === "official") {
      if (st.verify_api_url) {
        const rr = await officialCheck(env, st, { application_no: app, dob: String(b.dob), roll_no: roll || undefined });
        if (rr.error) return bad(rr.error, rr.status);
        status = "approved"; method = "official_api"; offName = rr.name; note = "Verified with the official source";
      } else {
        method = "official_proof";
        if (b.proof_url) { const pl = normalizeLink(b.proof_url, "pdf"); if (pl.error) return bad("Admit card link: " + pl.error); proof = pl.value; }
        else if (!env.FILES) return bad("Paste the link of your downloaded official admit card (Google Drive: Share > Anyone with the link).");
      }
    } else if (mode === "portal") {
      if (b.consent !== true) return bad("Please tick the consent box to continue.");
      const rr = await portalVerify(DB, e.id, st, { application_no: app, dob: String(b.dob), captcha_id: b.captcha_id, captcha_text: b.captcha_text });
      if (rr.error) return bad(rr.error, rr.status);
      status = "approved"; method = "portal"; det = rr.details || {}; note = "Verified from the official admit card";
    }
    const shown = det.name || offName || name;
    if (!shown || shown.length < 2 || shown.length > 80) return bad("Enter your name (2-80 characters)");
    const rollVal = roll || (det.roll_no ? cleanId(det.roll_no, 3, 30) : null);
    const rh = rollVal ? await c.hash("roll", e.id, rollVal) : null;
    if (!u) await DB.prepare("INSERT OR IGNORE INTO users(id,name,email,phone,password_hash,role) VALUES(?,?,NULL,NULL,?,'student')").bind(userId, shown, "!" + c.h.randomHex(24)).run();
    try {
      const ins = await DB.prepare("INSERT INTO omr_verifications(exam_id,user_id,app_hash,app_last4,dob_hash,roll_hash,name,proof_key,method,status,review_note,reviewed_at,father_name,gender,category,exam_title,roll_last4) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
        .bind(e.id, userId, ah, app.slice(-4), dh, rh, shown, proof, method, status, note, status === "approved" ? now() : null, det.father_name || null, det.gender || null, det.category || null, det.exam_title || null, rollVal ? rollVal.slice(-4) : null).run();
      return ok({ verification: { id: ins.meta.last_row_id, status }, token: u ? null : await newSession(userId), card: { name: shown, father_name: det.father_name || null, gender: det.gender || null, category: det.category || null, exam_title: det.exam_title || null, roll_no: det.roll_no || null } }, 201);
    } catch (err) {
      if (String(err.message || err).includes("UNIQUE")) {
        await c.audit(userId, "duplicate_attempt", "verification", e.id, { stage: "verify", user: userId, last4: app.slice(-4) });
        return bad("This application number or roll number is already registered for this exam.", 409);
      }
      throw err;
    }
  }

  // ---- everything below needs a verified session ----
  if (!u) return bad("Please verify your application number to continue", 401);
  if (u.role !== "student" || u.is_guest) return bad("A student session is required (guest accounts cannot use OMR matching)", 403);

  r = path.match(/^\/api\/omr\/verifications\/(\d+)\/proof$/);
  if (r && m === "POST") {
    if (!env.FILES) return bad("File storage (R2) is not enabled on the server, so admit-card upload is unavailable.", 503);
    const v = await DB.prepare("SELECT * FROM omr_verifications WHERE id=? AND user_id=?").bind(num(r[1]), u.id).first();
    if (!v || v.status !== "pending") return bad("Verification request not found or not pending", 404);
    if (await c.limited("omr:p:" + u.id, 8, 3600000)) return bad("Too many uploads. Try later.", 429);
    let fd; try { fd = await c.request.formData(); } catch { return bad("Invalid upload"); }
    const f = await readUpload(fd.get("file"), ["jpg", "png", "pdf"], 5 * 1048576); if (f.error) return bad(f.error);
    const key = `omr/proof/${v.id}/${crypto.randomUUID().replace(/-/g, "")}.${f.ext}`;
    await env.FILES.put(key, f.buf, { httpMetadata: { contentType: f.type } });
    if (v.proof_key) await env.FILES.delete(v.proof_key).catch(() => {});
    await DB.prepare("UPDATE omr_verifications SET proof_key=? WHERE id=?").bind(key, v.id).run();
    return ok({ uploaded: true });
  }

  // ---- admit-card as a link (alternative to file upload when R2 is not enabled) ----
  r = path.match(/^\/api\/omr\/verifications\/(\d+)\/proof-link$/);
  if (r && m === "POST") {
    const v = await DB.prepare("SELECT * FROM omr_verifications WHERE id=? AND user_id=?").bind(num(r[1]), u.id).first();
    if (!v || v.status !== "pending") return bad("Verification request not found or not pending", 404);
    if (await c.limited("omr:p:" + u.id, 8, 3600000)) return bad("Too many attempts. Try later.", 429);
    const b = await c.body() || {}, l = normalizeLink(b.url, "pdf"); if (l.error || !l.value) return bad(l.error || "Enter the link");
    if (v.proof_key && !isLink(v.proof_key) && env.FILES) await env.FILES.delete(v.proof_key).catch(() => {});
    await DB.prepare("UPDATE omr_verifications SET proof_key=? WHERE id=?").bind(l.value, v.id).run();
    return ok({ saved: true });
  }

  // ---- series list + preview + paper ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/shifts\/(\d+)\/series$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e || !["open", "closed"].includes(e.status)) return bad("Exam not found", 404);
    if (!(await approved(e.id))) return bad("Your identity verification is not approved yet", 403);
    const sh = await DB.prepare("SELECT id,name FROM omr_shifts WHERE id=? AND exam_id=? AND is_active=1").bind(num(r[2]), e.id).first(); if (!sh) return bad("Shift not found", 404);
    const series = (await DB.prepare("SELECT id,COALESCE(display_code,code) AS code,symbol,symbol_img,(preview_key IS NOT NULL) has_preview,(paper_pdf_key IS NOT NULL) has_pdf,preview_key,paper_pdf_key FROM omr_series WHERE shift_id=? AND exam_id=? AND is_active=1 ORDER BY code").bind(sh.id, e.id).all()).results.map(({ preview_key, paper_pdf_key, ...x }) => ({ ...x, has_preview: !!x.has_preview, has_pdf: !!x.has_pdf, preview_url: isLink(preview_key) ? preview_key : null, paper_url: isLink(paper_pdf_key) ? paper_pdf_key : null }));
    return ok({ shift: sh, series });
  }
  r = path.match(/^\/api\/omr\/(preview|paper)\/(\d+)$/);
  if (r && m === "GET") {
    if (!env.FILES) return bad("File storage not enabled", 503);
    const s = await DB.prepare("SELECT s.id,s.exam_id,s.preview_key,s.paper_pdf_key FROM omr_series s WHERE s.id=? AND s.is_active=1").bind(num(r[2])).first();
    if (!s || !(await approved(s.exam_id))) return bad("Not found", 404);
    const key = r[1] === "preview" ? s.preview_key : s.paper_pdf_key; if (!key || isLink(key)) return bad("Not uploaded", 404);
    const o = await env.FILES.get(key); if (!o) return bad("File missing", 404);
    return c.file(o, o.httpMetadata?.contentType || "application/octet-stream", { "Content-Disposition": "inline" });
  }

  // ---- paper confirmation ("Yes, this is my question paper") ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/confirm-paper$/);
  if (r && m === "POST") {
    const e = await c.getExam(num(r[1])); if (!e || e.status !== "open") return bad("This exam is not open", 409);
    if (!(await approved(e.id))) return bad("Your identity verification is not approved yet", 403);
    if (await mySub(e.id)) return bad("You have already submitted. Tap “Change answers” to edit your submission.", 409);
    const b = await c.body(); if (!b) return bad("Invalid request");
    const old = await DB.prepare("SELECT series_id FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(e.id, u.id).first();
    if (b.confirmed !== true) {
      await DB.prepare("INSERT INTO omr_drafts(exam_id,user_id,series_id,paper_confirmed_at,answers_json,updated_at) VALUES(?,?,NULL,NULL,'{}',?) ON CONFLICT(exam_id,user_id) DO UPDATE SET series_id=NULL,paper_confirmed_at=NULL,answers_json='{}',updated_at=excluded.updated_at").bind(e.id, u.id, now()).run();
      return ok({ confirmed: false });
    }
    const s = await DB.prepare("SELECT s.id FROM omr_series s JOIN omr_shifts h ON h.id=s.shift_id WHERE s.id=? AND s.shift_id=? AND s.exam_id=? AND s.is_active=1 AND h.is_active=1").bind(num(b.series_id), num(b.shift_id), e.id).first();
    if (!s) return bad("This paper series does not belong to the selected shift", 400);
    const keep = old && old.series_id === s.id;
    await DB.prepare("INSERT INTO omr_drafts(exam_id,user_id,series_id,paper_confirmed_at,answers_json,updated_at) VALUES(?,?,?,?,'{}',?) ON CONFLICT(exam_id,user_id) DO UPDATE SET series_id=excluded.series_id,paper_confirmed_at=excluded.paper_confirmed_at,answers_json=CASE WHEN ? THEN answers_json ELSE '{}' END,updated_at=excluded.updated_at").bind(e.id, u.id, s.id, now(), now(), keep ? 1 : 0).run();
    return ok({ confirmed: true, series_id: s.id });
  }

  // ---- answer sheet: exact original order, NEVER includes the answer key ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/sheet$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e || !["open", "closed"].includes(e.status)) return bad("Exam not found", 404);
    if (!(await approved(e.id))) return bad("Your identity verification is not approved yet", 403);
    const sub = await mySub(e.id);
    if (sub && sub.attempts_used >= e.max_submissions) return bad(`All ${e.max_submissions} submission(s) are used. Your answers are locked.`, 409);
    if (e.status !== "open") return bad("Submissions are closed", 409);
    const d = await DB.prepare("SELECT * FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(e.id, u.id).first();
    if (!d || !d.series_id || !d.paper_confirmed_at) return bad("Please confirm your question paper first", 409);
    const s = await DB.prepare("SELECT s.id,COALESCE(s.display_code,s.code) AS code,s.symbol,s.symbol_img,h.id shift_id,h.name shift_name FROM omr_series s JOIN omr_shifts h ON h.id=s.shift_id WHERE s.id=?").bind(d.series_id).first();
    const qs = (await DB.prepare("SELECT qno,seq,question_text text,opt_a a,opt_b b,opt_c c,opt_d d,opt_e e,status FROM omr_questions WHERE series_id=? ORDER BY seq").bind(d.series_id).all()).results;
    return ok({ exam: publicExam(e), series: s, questions: qs.map((q) => ({ qno: q.qno, seq: q.seq, text: q.text, cancelled: q.status === "cancelled", options: { A: q.a, B: q.b, C: q.c, D: q.d, ...(e.has_option_e ? { E: q.e || "E" } : {}) } })), answers: JSON.parse(d.answers_json || "{}"), attempt: { next: (sub ? sub.attempts_used : 0) + 1, max: e.max_submissions } });
  }

  function cleanAnswers(raw, qnos, hasE) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { error: "answers must be an object" };
    const out = {};
    for (const k of Object.keys(raw)) {
      const q = Number(k); if (!Number.isInteger(q) || !qnos.has(q)) return { error: `Unknown question number ${k} for this paper series` };
      const a = raw[k] === null || raw[k] === "" ? null : String(raw[k]).toUpperCase();
      if (!validAnswer(a, hasE)) return { error: `Invalid option for question ${q}` };
      if (a) out[q] = a;
    }
    return { answers: out };
  }

  r = path.match(/^\/api\/omr\/exams\/(\d+)\/draft$/);
  if (r && m === "PUT") {
    const e = await c.getExam(num(r[1])); if (!e || e.status !== "open") return bad("This exam is not open", 409);
    const sub0 = await mySub(e.id);
    if (sub0 && sub0.attempts_used >= e.max_submissions) return bad(`All ${e.max_submissions} submission(s) are used. Your answers are locked.`, 409);
    const d = await DB.prepare("SELECT series_id,paper_confirmed_at FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(e.id, u.id).first();
    if (!d || !d.series_id || !d.paper_confirmed_at) return bad("Please confirm your question paper first", 409);
    if (await c.limited("omr:d:" + u.id, 240, 900000)) return bad("Too many saves. Slow down.", 429);
    const b = await c.body(); if (!b) return bad("Invalid request");
    const qnos = new Set((await DB.prepare("SELECT qno FROM omr_questions WHERE series_id=?").bind(d.series_id).all()).results.map((x) => x.qno));
    const cl = cleanAnswers(b.answers, qnos, !!e.has_option_e); if (cl.error) return bad(cl.error);
    await DB.prepare("UPDATE omr_drafts SET answers_json=?,updated_at=? WHERE exam_id=? AND user_id=?").bind(JSON.stringify(cl.answers), now(), e.id, u.id).run();
    return ok({ saved: Object.keys(cl.answers).length });
  }

  // ---- FINAL SUBMISSION: atomic, idempotent, one per student (DB UNIQUE constraints) ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/submit$/);
  if (r && m === "POST") {
    const e = await c.getExam(num(r[1])); if (!e) return bad("Exam not found", 404);
    const b = await c.body(); if (!b) return bad("Invalid request");
    const idem = String(b.idempotency_key || ""); if (!/^[A-Za-z0-9_-]{16,64}$/.test(idem)) return bad("idempotency_key (16-64 chars) is required");
    const idemKey = u.id + ":" + e.id + ":" + idem;
    const prior = await mySub(e.id);
    const known = await DB.prepare("SELECT submission_id FROM omr_attempts WHERE idempotency_key=?").bind(idemKey).first();
    if (prior && (known || prior.idempotency_key === idemKey)) return ok({ submission: subView(prior, e), replay: true });
    if (prior && prior.attempts_used >= e.max_submissions) return bad(`All ${e.max_submissions} submission(s) are used. Your answers are locked.`, 409, { submission_id: prior.id });
    if (e.status !== "open") return bad("Submissions are closed for this exam", 409);
    if (b.confirmed !== true) return bad("You must confirm the submission warning", 400);
    const v = await approved(e.id); if (!v) return bad("Your identity verification is not approved yet", 403);
    if (await c.limited("omr:s:" + u.id, 12, 900000)) return bad("Too many attempts. Try again later.", 429);
    const d = await DB.prepare("SELECT * FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(e.id, u.id).first();
    if (!d || !d.series_id || !d.paper_confirmed_at) return bad("Please confirm your question paper first", 409);
    if (num(b.series_id) !== d.series_id) return bad("Paper series does not match your confirmed paper", 409);
    if (prior && prior.series_id !== d.series_id) return bad("You can only edit answers of the paper series you already submitted.", 409);
    const ser = await DB.prepare("SELECT s.id,s.shift_id,s.key_version FROM omr_series s JOIN omr_shifts h ON h.id=s.shift_id WHERE s.id=? AND s.exam_id=? AND s.is_active=1 AND h.is_active=1").bind(d.series_id, e.id).first();
    if (!ser) return bad("Paper series is not available", 409);
    const qs = (await DB.prepare("SELECT qno,correct,status,marks,neg_marks,subject_id FROM omr_questions WHERE series_id=? ORDER BY seq").bind(ser.id).all()).results;
    if (qs.length !== e.total_questions || qs.some((q) => q.status === "active" && !q.correct)) return bad("The answer key for this paper is not ready. Please contact the admin.", 409);
    const cl = cleanAnswers(b.answers, new Set(qs.map((q) => q.qno)), !!e.has_option_e); if (cl.error) return bad(cl.error);

    const sc = scoreSubmission(e, qs, cl.answers);
    const nm = await DB.prepare("SELECT multiplier,adjustment FROM omr_normalization WHERE exam_id=? AND shift_id=? AND is_active=1 ORDER BY id DESC LIMIT 1").bind(e.id, ser.shift_id).first();
    const norm = nm ? normalizedFrom(sc.raw, nm.multiplier, nm.adjustment) : null;
    const fin = finalize(e, sc.raw, norm, sc.max), normAdj = norm === null ? null : Math.round((norm - sc.raw) * 1e4) / 1e4;
    const id = prior ? prior.id : "OMR" + new Date().toISOString().slice(0, 10).replace(/-/g, "") + "-" + Array.from(crypto.getRandomValues(new Uint8Array(4)), (x) => x.toString(16).padStart(2, "0")).join("").toUpperCase();
    const ts = now(), attemptNo = prior ? prior.attempts_used + 1 : 1;
    const ansJson = JSON.stringify(sc.per.map((p) => ({ q: p.qno, s: p.selected, r: p.result, m: p.marks })));
    const subJson = JSON.stringify(sc.subjects);
    const insAnswers = "INSERT OR REPLACE INTO omr_answers(submission_id,qno,selected,result,marks) SELECT ?,json_extract(j.value,'$.q'),json_extract(j.value,'$.s'),json_extract(j.value,'$.r'),json_extract(j.value,'$.m') FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM omr_submissions WHERE id=? AND idempotency_key=?)";
    const insStats = "INSERT OR REPLACE INTO omr_subject_stats(submission_id,subject_id,total,attempted,correct,wrong,blank,e_count,marks,max_marks) SELECT ?,json_extract(j.value,'$.subject_id'),json_extract(j.value,'$.total'),json_extract(j.value,'$.attempted'),json_extract(j.value,'$.correct'),json_extract(j.value,'$.wrong'),json_extract(j.value,'$.blank'),json_extract(j.value,'$.e_count'),json_extract(j.value,'$.marks'),json_extract(j.value,'$.max_marks') FROM json_each(?) j WHERE EXISTS(SELECT 1 FROM omr_submissions WHERE id=? AND idempotency_key=?)";
    try {
      const stmts = [];
      if (!prior) {
        stmts.push(DB.prepare("INSERT INTO omr_submissions(id,exam_id,user_id,verification_id,shift_id,series_id,app_hash,roll_hash,idempotency_key,submitted_at,updated_at,attempts_used,key_version_used,total_questions,correct_count,wrong_count,unattempted_count,e_count,positive_marks,negative_marks,raw_score,norm_adjustment,normalized_score,final_score,max_marks,percentage,qualified,scored_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(id, e.id, u.id, v.id, ser.shift_id, ser.id, v.app_hash, v.roll_hash, idemKey, ts, ts, ser.key_version, sc.total, sc.correct, sc.wrong, sc.blank, sc.e_count, sc.positive, sc.negative, sc.raw, normAdj, norm, fin.final, sc.max, fin.percentage, fin.qualified, ts));
      } else {
        stmts.push(DB.prepare("UPDATE omr_submissions SET key_version_used=?,total_questions=?,correct_count=?,wrong_count=?,unattempted_count=?,e_count=?,positive_marks=?,negative_marks=?,raw_score=?,norm_adjustment=?,normalized_score=?,final_score=?,max_marks=?,percentage=?,qualified=?,scored_at=?,updated_at=?,attempts_used=?,idempotency_key=? WHERE id=? AND attempts_used=?")
          .bind(ser.key_version, sc.total, sc.correct, sc.wrong, sc.blank, sc.e_count, sc.positive, sc.negative, sc.raw, normAdj, norm, fin.final, sc.max, fin.percentage, fin.qualified, ts, ts, attemptNo, idemKey, id, prior.attempts_used));
      }
      stmts.push(DB.prepare(insAnswers).bind(id, ansJson, id, idemKey), DB.prepare(insStats).bind(id, subJson, id, idemKey),
        DB.prepare("INSERT INTO omr_attempts(submission_id,attempt_no,idempotency_key,submitted_at,raw_score) SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM omr_submissions WHERE id=? AND idempotency_key=?)").bind(id, attemptNo, idemKey, ts, sc.raw, id, idemKey),
        DB.prepare("DELETE FROM omr_drafts WHERE exam_id=? AND user_id=?").bind(e.id, u.id));
      await DB.batch(stmts);
    } catch (err) {
      if (!String(err.message || err).includes("UNIQUE")) throw err;
      const again = await mySub(e.id);
      if (again) {
        const k2 = await DB.prepare("SELECT submission_id FROM omr_attempts WHERE idempotency_key=?").bind(idemKey).first();
        if (k2 || again.idempotency_key === idemKey) return ok({ submission: subView(again, e), replay: true });
        return bad(`All ${e.max_submissions} submission(s) are used. Your answers are locked.`, 409, { submission_id: again.id });
      }
      await c.audit(u.id, "duplicate_attempt", "submission", e.id, { stage: "submit", user: u.id, last4: v.app_last4 });
      return bad("A submission already exists for this application/roll number.", 409);
    }
    const after = await mySub(e.id);
    if (!after || after.idempotency_key !== idemKey) return bad("Another save happened at the same time. Please reload and check your answers.", 409);
    await c.audit(u.id, prior ? "resubmit" : "submit", "submission", id, { exam: e.id, series: ser.id, attempt: attemptNo });
    return ok({ submission: subView(after, e) }, prior ? 200 : 201);
  }
  function subView(s2, e) { return { id: s2.id, submitted_at: s2.submitted_at, updated_at: s2.updated_at, status: s2.status, exam_id: s2.exam_id, shift_id: s2.shift_id, series_id: s2.series_id, attempts_used: s2.attempts_used, max_submissions: e.max_submissions, can_edit: s2.attempts_used < e.max_submissions && e.status === "open" }; }

  // ---- "Change answers": reload the submitted answers into an editable draft (while attempts remain) ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/edit-start$/);
  if (r && m === "POST") {
    const e = await c.getExam(num(r[1])); if (!e || e.status !== "open") return bad("This exam is not open", 409);
    const sub = await mySub(e.id); if (!sub) return bad("You have not submitted yet", 404);
    if (sub.attempts_used >= e.max_submissions) return bad(`All ${e.max_submissions} submission(s) are used. Your answers are locked.`, 409);
    if (!(await approved(e.id))) return bad("Your identity verification is not approved yet", 403);
    const rows = (await DB.prepare("SELECT qno,selected FROM omr_answers WHERE submission_id=? AND selected IS NOT NULL").bind(sub.id).all()).results;
    const ans = Object.fromEntries(rows.map((x) => [x.qno, x.selected]));
    await DB.prepare("INSERT INTO omr_drafts(exam_id,user_id,series_id,paper_confirmed_at,answers_json,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(exam_id,user_id) DO UPDATE SET series_id=excluded.series_id,paper_confirmed_at=excluded.paper_confirmed_at,answers_json=excluded.answers_json,updated_at=excluded.updated_at").bind(e.id, u.id, sub.series_id, now(), JSON.stringify(ans), now()).run();
    return ok({ next_attempt: sub.attempts_used + 1, max: e.max_submissions });
  }

  // ---- result dashboard ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/result$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e) return bad("Exam not found", 404);
    const s = await mySub(e.id); if (!s) return bad("You have not submitted for this exam", 404);
    const base = { submission_id: s.id, submitted_at: s.submitted_at, exam: publicExam(e), predicted: true, notice: "Predicted / unofficial result based on your own OMR entries. Not an official RSSB result." };
    if (e.result_visibility === "hidden") return ok({ ...base, visible: false, message: "Results are not published yet." });
    const [sh, se, v] = await Promise.all([DB.prepare("SELECT name FROM omr_shifts WHERE id=?").bind(s.shift_id).first(), DB.prepare("SELECT COALESCE(display_code,code) AS code,symbol,symbol_img FROM omr_series WHERE id=?").bind(s.series_id).first(), DB.prepare("SELECT name FROM omr_verifications WHERE id=?").bind(s.verification_id).first()]);
    const subjects = (await DB.prepare("SELECT t.name,st.total,st.attempted,st.correct,st.wrong,st.blank,st.e_count,st.marks,st.max_marks FROM omr_subject_stats st JOIN omr_subjects t ON t.id=st.subject_id WHERE st.submission_id=? ORDER BY t.sort_order,t.id").bind(s.id).all()).results
      .map((x) => ({ ...x, accuracy: x.attempted ? Math.round((x.correct / x.attempted) * 10000) / 100 : 0, correctness_pct: x.total ? Math.round((x.correct / x.total) * 10000) / 100 : 0 }));
    let ranks = null;
    if (e.leaderboard_visible && s.is_valid) {
      const pol = e.rank_policy;
      const rk = async (shiftOnly) => {
        const w = shiftOnly ? " AND shift_id=?" : "", a = shiftOnly ? [e.id, s.shift_id] : [e.id];
        const tie = pol === "earliest" ? " OR (final_score=? AND (submitted_at<? OR (submitted_at=? AND id<?)))" : "";
        const extra = pol === "earliest" ? [s.final_score, s.submitted_at, s.submitted_at, s.id] : [];
        const higher = (await DB.prepare(`SELECT COUNT(*) c FROM omr_submissions WHERE exam_id=?${w} AND is_valid=1 AND (final_score>?${tie})`).bind(...a, s.final_score, ...extra).first()).c;
        const tot = await DB.prepare(`SELECT COUNT(*) n,MAX(final_score) hi,AVG(final_score) av FROM omr_submissions WHERE exam_id=?${w} AND is_valid=1`).bind(...a).first();
        return { rank: higher + 1, participants: tot.n, highest: tot.hi, average: Math.round(tot.av * 100) / 100 };
      };
      ranks = { shift: await rk(true), overall: await rk(false), label: "Predicted rank (unofficial)", tie_policy: pol };
    }
    return ok({
      ...base, visible: true, answers_visible: e.result_visibility === "full",
      student_name: e.export_show_name ? v?.name : null,
      shift: sh?.name, shift_id: s.shift_id, series: se, submission_valid: !!s.is_valid, attempts: { used: s.attempts_used, max: e.max_submissions, can_edit: s.attempts_used < e.max_submissions && e.status === "open" },
      summary: { total_questions: s.total_questions, correct: s.correct_count, wrong: s.wrong_count, unattempted: s.unattempted_count, option_e: s.e_count, positive_marks: s.positive_marks, negative_marks: s.negative_marks, raw_score: s.raw_score, normalization_marks: s.norm_adjustment, normalized_score: s.normalized_score, final_score: s.final_score, max_marks: s.max_marks, percentage: s.percentage, qualified: !!s.qualified, qualify_percent: e.qualify_percent, qualify_basis: e.qualify_basis, normalization_applied: s.normalized_score !== null },
      subjects: e.export_show_subjects ? subjects : [], ranks: e.export_show_rank ? ranks : null,
      export: { show_rank: !!e.export_show_rank, show_subjects: !!e.export_show_subjects, footer: e.export_footer },
    });
  }

  r = path.match(/^\/api\/omr\/exams\/(\d+)\/result\/answers$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e) return bad("Exam not found", 404);
    if (e.result_visibility !== "full") return bad("Answer comparison is not published for this exam", 403);
    const s = await mySub(e.id); if (!s) return bad("You have not submitted for this exam", 404);
    const rows = (await DB.prepare("SELECT a.qno,a.selected,q.correct,a.result,a.marks FROM omr_answers a JOIN omr_questions q ON q.series_id=? AND q.qno=a.qno WHERE a.submission_id=? ORDER BY q.seq").bind(s.series_id, s.id).all()).results;
    return ok({ answers: rows.map((x) => ({ qno: x.qno, selected: x.selected, correct: x.correct, result: x.result === "e" ? "option_e" : x.result === "blank" ? "unattempted" : x.result, marks: x.marks })) });
  }

  // ---- leaderboard (names masked, no private data, valid final submissions only) ----
  r = path.match(/^\/api\/omr\/exams\/(\d+)\/leaderboard$/);
  if (r && m === "GET") {
    const e = await c.getExam(num(r[1])); if (!e) return bad("Exam not found", 404);
    if (!e.leaderboard_visible || e.result_visibility === "hidden") return bad("Leaderboard is not published", 403);
    if (!(await mySub(e.id))) return bad("Submit your answers to view the leaderboard", 403);
    const sp = c.url.searchParams, scope = ["overall", "shift", "series"].includes(sp.get("scope")) ? sp.get("scope") : "overall";
    const page = Math.max(1, num(sp.get("page"), 1)), size = 25;
    let w = "", args = [e.id];
    if (scope === "shift") { w = " AND s.shift_id=?"; args.push(num(sp.get("shift_id"))); }
    if (scope === "series") { w = " AND s.series_id=?"; args.push(num(sp.get("series_id"))); }
    const rankExpr = e.rank_policy === "earliest" ? "ROW_NUMBER() OVER (ORDER BY s.final_score DESC, s.submitted_at, s.id)" : "RANK() OVER (ORDER BY s.final_score DESC)";
    const stats = await DB.prepare(`SELECT COUNT(*) n,MAX(final_score) hi,AVG(final_score) av FROM omr_submissions s WHERE s.exam_id=? AND s.is_valid=1${w}`).bind(...args).first();
    const rows = (await DB.prepare(`SELECT * FROM (SELECT s.id,s.user_id,s.final_score,s.percentage,s.qualified,s.submitted_at,${rankExpr} rnk,h.name shift_name,COALESCE(se.display_code,se.code) AS code,se.symbol,v.name FROM omr_submissions s JOIN omr_shifts h ON h.id=s.shift_id JOIN omr_series se ON se.id=s.series_id JOIN omr_verifications v ON v.id=s.verification_id WHERE s.exam_id=? AND s.is_valid=1${w}) ORDER BY rnk,submitted_at,id LIMIT ? OFFSET ?`).bind(...args, size, (page - 1) * size).all()).results;
    return ok({ scope, label: "Predicted ranks - unofficial", tie_policy: e.rank_policy, participants: stats.n, highest: stats.hi, average: stats.av === null ? null : Math.round(stats.av * 100) / 100, page, pages: Math.max(1, Math.ceil(stats.n / size)), rows: rows.map((x) => ({ rank: x.rnk, name: maskName(x.name), shift: x.shift_name, series: x.code, symbol: x.symbol, score: x.final_score, percentage: x.percentage, you: x.user_id === u.id })) });
  }
  return null;
}
