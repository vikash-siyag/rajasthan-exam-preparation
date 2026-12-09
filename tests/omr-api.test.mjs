import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import worker from "../worker/index.js";
import { makeDB, makeR2 } from "./d1-shim.mjs";

const SITE = "https://rajasthan-exam-preparation.pages.dev";
const db = makeDB(), FILES = makeR2();
const env = { DB: db, FILES, OMR_HASH_SECRET: "test-secret-0123456789abcdef", ADMIN_SETUP_KEY: "x" };
const sha = (t) => crypto.createHash("sha256").update(t).digest("base64");
function user(id, role, name) {
  db.raw.prepare("INSERT INTO users(id,name,email,password_hash,role) VALUES(?,?,?,?,?)").run(id, name, id + "@t.in", "x", role);
  const tok = "tok-" + id + "-" + "z".repeat(20);
  db.raw.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)").run("s" + id, id, sha(tok), "2999-01-01T00:00:00Z");
  return tok;
}
const ADM = user("adm", "admin", "Admin"), S1 = user("s1", "student", "Ravi Kumar"), S2 = user("s2", "student", "Sita Devi"), S3 = user("s3", "student", "Mohan Lal"), S4 = user("s4", "student", "Geeta Rani"), EDT = user("ed", "editor", "Editor");
db.raw.prepare("INSERT INTO users(id,name,email,password_hash,role,is_guest) VALUES('g1','Guest','g@t.in','x','student',1)").run();
const GUEST = "tok-g1-" + "z".repeat(20); db.raw.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,expires_at) VALUES('sg','g1',?,?)").run(sha(GUEST), "2999-01-01T00:00:00Z");

let TEST_IP = "1.1.1.1";
async function call(method, path, body, token, raw) {
  const init = { method, headers: { Origin: SITE, "CF-Connecting-IP": TEST_IP, ...(token ? { Authorization: "Bearer " + token } : {}) } };
  if (raw) init.body = raw; else if (body !== undefined) { init.headers["Content-Type"] = "application/json"; init.body = JSON.stringify(body); }
  const res = await worker.fetch(new Request("https://api.test" + path, init), env);
  const ct = res.headers.get("Content-Type") || "";
  return { status: res.status, body: ct.includes("json") ? await res.json() : res, headers: res.headers };
}
const A = (m, p, b) => call(m, "/api/admin/omr" + p, b, ADM);
const S = (tok, m, p, b, raw) => call(m, "/api/omr" + p, b, tok, raw);

// 10-question exam: +2, -1/3, option E allowed. Series D347 (shift 1) and K201 (shift 2) have DIFFERENT orders/keys.
const csv = (code, keys, order) => "qno,seq,series_code,question,option_a,option_b,option_c,option_d,correct,subject,topic\n" +
  keys.map((k, i) => `${i + 1},${order[i]},${code},"Q${i + 1} text of ${code}",a${i + 1},b${i + 1},c${i + 1},d${i + 1},${k},${i < 5 ? "Rajasthan GK" : "Reasoning"},${i < 5 ? "History" : ""}`).join("\n");
const KEY1 = ["A", "B", "C", "D", "A", "B", "C", "D", "A", "B"], KEY2 = ["D", "C", "B", "A", "D", "C", "B", "A", "D", "C"];
const ORDER2 = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
let exam, sh1, sh2, se1, se2, subs;

test("admin endpoints reject anonymous, students, editors and guests", async () => {
  for (const t of [undefined, S1, EDT, GUEST]) assert.equal((await call("GET", "/api/admin/omr/exams", undefined, t)).status, 401);
  assert.equal((await call("GET", "/api/omr/exams")).status, 200); // exam list is public now (no login)
  assert.equal((await call("GET", "/api/omr/exams/1/sheet")).status, 401); // personal routes need a verified session
  assert.equal((await call("GET", "/api/omr/exams/1/sheet", undefined, GUEST)).status, 403);
  assert.equal((await call("GET", "/api/health")).body.ok, true); // existing routes untouched
  assert.equal((await call("GET", "/api/omr/exams", undefined, S1, undefined)).status, 200);
});

test("exam creation validates and stores configurable marking rules", async () => {
  assert.equal((await A("POST", "/exams", { name: "" })).status, 400);
  assert.equal((await A("POST", "/exams", { name: "X", negative: "1/0" })).status, 400);
  assert.equal((await A("POST", "/exams", { name: "X", qualify_percent: 120 })).status, 400);
  const r = await A("POST", "/exams", { name: "RSSB Test 2026", exam_date: "2026-12-01", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", unattempted_marks: 0, has_option_e: true, e_marks: 0, qualify_percent: 40, duration_minutes: 180, result_visibility: "full", max_submissions: 1 });
  assert.equal(r.status, 201); exam = r.body.id;
  const g = (await A("GET", "/exams/" + exam)).body.exam;
  assert.equal(g.negative_expr, "1/3"); assert.equal(g.has_option_e, 1); assert.equal(g.status, "draft");
});

test("shifts, series, symbols; duplicates rejected", async () => {
  sh1 = (await A("POST", `/exams/${exam}/shifts`, { name: "Shift 1 - Morning", shift_date: "2026-12-01" })).body.id;
  sh2 = (await A("POST", `/exams/${exam}/shifts`, { name: "Shift 2 - Afternoon" })).body.id;
  assert.equal((await A("POST", `/exams/${exam}/shifts`, { name: "Shift 1 - Morning" })).status, 409);
  se1 = (await A("POST", `/shifts/${sh1}/series`, { code: "d347", symbol: "⭐" })).body.id;
  se2 = (await A("POST", `/shifts/${sh2}/series`, { code: "K201", symbol: "▲" })).body.id;
  assert.equal((await A("POST", `/shifts/${sh1}/series`, { code: "D347", symbol: "⭐" })).status, 409);
  assert.equal((await A("POST", `/shifts/${sh1}/series`, { code: "bad code!" })).status, 400);
});

test("publish is blocked until every series has a complete, correctly-mapped key", async () => {
  const p = await A("PUT", `/exams/${exam}/status`, { status: "open" });
  assert.equal(p.status, 422); assert.ok(p.body.errors.length >= 2);
});

test("key import: validation catches errors and saves nothing", async () => {
  const bad = (d) => A("POST", `/series/${se1}/import`, { format: "csv", data: d, commit: true });
  let r = await bad(csv("D347", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).replace("\n2,2,", "\n1,2,")); // duplicate qno 1, missing 2
  assert.equal(r.status, 422); assert.match(r.body.errors.join(), /duplicate question number 1/); assert.match(r.body.errors.join(), /Missing question numbers/);
  r = await bad(csv("D347", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]).replace(",B,Rajasthan", ",Q,Rajasthan"));
  assert.match(r.body.errors.join(), /invalid answer/);
  r = await bad(csv("K201", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10])); // wrong series mapping
  assert.match(r.body.errors.join(), /wrong series mapping/);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_questions").get().c, 0);
});

test("key import: dry-run then commit, JSON also works, version history kept", async () => {
  const dry = await A("POST", `/series/${se1}/import`, { format: "csv", data: csv("D347", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: false });
  assert.equal(dry.body.dry_run, true); assert.equal(dry.body.count, 10);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_questions").get().c, 0);
  assert.equal((await A("POST", `/series/${se1}/import`, { format: "csv", data: csv("D347", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).body.imported, 10);
  const j = KEY2.map((k, i) => ({ qno: i + 1, seq: ORDER2[i], question: `Q${i + 1} of K201`, option_a: "a", option_b: "b", option_c: "c", option_d: "d", correct: k, subject: i < 5 ? "Rajasthan GK" : "Reasoning" }));
  assert.equal((await A("POST", `/series/${se2}/import`, { format: "json", data: JSON.stringify(j), commit: true })).status, 200);
  const q = (await A("GET", `/series/${se1}/questions`)).body; assert.equal(q.total, 10); assert.equal(q.versions.length, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_subjects").get().c, 2);
});

test("publish succeeds when complete (preview missing is only a warning)", async () => {
  const v = (await A("GET", `/exams/${exam}/validate`)).body; assert.equal(v.valid, true); assert.ok(v.warnings.length >= 1);
  assert.equal((await A("PUT", `/exams/${exam}/status`, { status: "open" })).status, 200);
});

test("file upload: magic-byte validation, private preview linked to exact series", async () => {
  const png = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64, 1)]);
  const up = (kind, id, buf, type) => { const fd = new FormData(); fd.set("kind", kind); fd.set("id", String(id)); fd.set("file", new File([buf], "x", { type })); return call("POST", "/api/admin/omr/upload", undefined, ADM, fd); };
  assert.equal((await up("series_preview", se1, Buffer.from("not an image at all!!"), "image/png")).status, 400);
  assert.equal((await up("series_preview", se1, png, "text/html")).status, 400);
  assert.equal((await up("series_preview", se1, png, "image/png")).status, 200);
  assert.equal((await up("series_pdf", se1, Buffer.from("%PDF-1.4 hello world data"), "application/pdf")).status, 200);
  assert.equal(FILES.m.size, 2);
});

let ver = {};
test("identity verification: hashed storage, admin review, duplicates blocked", async () => {
  const body = (o = {}) => ({ application_no: "RSSB-2026-001234", dob: "2000-05-17", name: "Ravi Kumar", roll_no: "R9001", ...o });
  assert.equal((await S(S1, "POST", `/exams/${exam}/verify`, body({ dob: "2999-01-01" }))).status, 400);
  const r = await S(S1, "POST", `/exams/${exam}/verify`, body()); assert.equal(r.status, 201); ver.s1 = r.body.verification.id;
  const row = db.raw.prepare("SELECT * FROM omr_verifications WHERE id=?").get(ver.s1);
  assert.equal(row.app_last4, "1234"); assert.ok(!JSON.stringify(row).includes("RSSB-2026-001234")); assert.ok(!JSON.stringify(row).includes("2000-05-17")); assert.equal(row.app_hash.length, 64);
  // same application number from another account -> rejected by DB uniqueness
  assert.equal((await S(S2, "POST", `/exams/${exam}/verify`, body({ name: "Sita", roll_no: "R9002" }))).status, 409);
  // same roll number, different application number -> rejected
  assert.equal((await S(S2, "POST", `/exams/${exam}/verify`, body({ application_no: "RSSB-2026-999999", roll_no: "R9001" }))).status, 409);
  // same student again
  assert.equal((await S(S1, "POST", `/exams/${exam}/verify`, body({ application_no: "OTHER-0001" }))).status, 409);
  // pending students cannot proceed
  assert.equal((await S(S1, "GET", `/exams/${exam}/shifts/${sh1}/series`)).status, 403);
  assert.equal((await S(S1, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh1, series_id: se1 })).status, 403);
  // admin must retype matching details
  const bad = await A("POST", `/verifications/${ver.s1}/approve`, { application_no: "RSSB-2026-001234", dob: "2000-05-18", roll_no: "R9001" });
  assert.equal(bad.status, 422);
  assert.equal((await A("POST", `/verifications/${ver.s1}/approve`, { application_no: "rssb-2026-001234", dob: "2000-05-17", roll_no: "r9001" })).status, 200);
  // others
  ver.s2 = (await S(S2, "POST", `/exams/${exam}/verify`, body({ application_no: "RSSB-2026-222222", roll_no: "R9002", name: "Sita Devi" }))).body.verification.id;
  ver.s3 = (await S(S3, "POST", `/exams/${exam}/verify`, body({ application_no: "RSSB-2026-333333", roll_no: "", name: "Mohan Lal" }))).body.verification.id;
  assert.equal((await A("POST", `/verifications/${ver.s2}/approve`, { application_no: "RSSB-2026-222222", dob: "2000-05-17", roll_no: "R9002" })).status, 200);
  assert.equal((await A("POST", `/verifications/${ver.s3}/approve`, { application_no: "RSSB-2026-333333", dob: "2000-05-17" })).status, 200);
  // rejected request can be re-filed
  ver.s4 = (await S(S4, "POST", `/exams/${exam}/verify`, body({ application_no: "RSSB-2026-444444", roll_no: "", name: "Geeta Rani" }))).body.verification.id;
  assert.equal((await A("POST", `/verifications/${ver.s4}/reject`, { note: "blurry" })).status, 200);
  assert.equal((await S(S4, "POST", `/exams/${exam}/verify`, body({ application_no: "RSSB-2026-444444", roll_no: "", name: "Geeta Rani" }))).status, 201);
  const list = (await A("GET", `/verifications?exam_id=${exam}&status=approved`)).body; assert.equal(list.total, 3);
  assert.ok(!JSON.stringify(list).includes("hash"));
});

test("admit-card proof upload is private (admin-only fetch)", async () => {
  const jpg = Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(80, 2)]);
  const v = db.raw.prepare("SELECT id FROM omr_verifications WHERE user_id='s4' AND status='pending'").get().id;
  const fd = new FormData(); fd.set("file", new File([jpg], "a.jpg", { type: "image/jpeg" }));
  assert.equal((await call("POST", `/api/omr/verifications/${v}/proof`, undefined, S4, fd)).status, 200);
  assert.equal((await call("GET", `/api/admin/omr/verifications/${v}/proof`, undefined, S4)).status, 401);
  assert.equal((await call("GET", `/api/admin/omr/verifications/${v}/proof`, undefined, ADM)).status, 200);
  const other = new FormData(); other.set("file", new File([jpg], "a.jpg", { type: "image/jpeg" }));
  assert.equal((await call("POST", `/api/omr/verifications/${v}/proof`, undefined, S1, other)).status, 404);
});

test("paper selection: preview only for the exact series; confirmation required; mismatched shift rejected", async () => {
  const l = await S(S1, "GET", `/exams/${exam}/shifts/${sh1}/series`);
  assert.deepEqual(l.body.series.map((s) => [s.code, s.symbol]), [["D347", "⭐"]]); assert.equal(l.body.series[0].has_preview, true);
  const pv = await call("GET", `/api/omr/preview/${se1}`, undefined, S1); assert.equal(pv.status, 200); assert.equal(pv.headers.get("Content-Type"), "image/png");
  assert.equal((await call("GET", `/api/omr/preview/${se2}`, undefined, S1)).status, 404); // no preview for K201
  assert.equal((await call("GET", `/api/omr/preview/${se1}`, undefined, S4)).status, 404); // S4 not approved
  const gen = (await S(S1, "GET", `/exams/${exam}/sheet`)).body; assert.equal(gen.series, null); assert.equal(gen.set_known, false); assert.equal(gen.questions.length, 10); assert.equal(gen.questions[0].text, null); // generic bubble sheet until the set is known
  assert.equal((await S(S1, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh2, series_id: se1 })).status, 400); // series not in shift
  assert.equal((await S(S1, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh1, series_id: se1 })).body.confirmed, true);
});

test("answer sheet: exact original sequence, never leaks the key", async () => {
  const sh = await S(S1, "GET", `/exams/${exam}/sheet`);
  assert.deepEqual(sh.body.questions.map((q) => q.qno), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(Object.keys(sh.body.questions[0].options), ["A", "B", "C", "D", "E"]);
  assert.equal(sh.body.questions[0].options.A, "a1"); assert.ok(!/"correct"|"subject"|marks/i.test(JSON.stringify(sh.body.questions)));
  // series with a different sequence keeps its own order
  await S(S2, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh2, series_id: se2 });
  const s2 = await S(S2, "GET", `/exams/${exam}/sheet`);
  assert.deepEqual(s2.body.questions.map((q) => q.qno), [10, 9, 8, 7, 6, 5, 4, 3, 2, 1]); assert.equal(s2.body.questions[0].text, "Q10 of K201");
});

test("draft: validation, series change resets answers", async () => {
  assert.equal((await S(S1, "PUT", `/exams/${exam}/draft`, { answers: { 99: "A" } })).status, 400);
  assert.equal((await S(S1, "PUT", `/exams/${exam}/draft`, { answers: { 1: "Z" } })).status, 400);
  assert.equal((await S(S1, "PUT", `/exams/${exam}/draft`, { answers: { 1: "A", 2: "A" } })).body.saved, 2);
  await S(S3, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh1, series_id: se1 });
  await S(S3, "PUT", `/exams/${exam}/draft`, { answers: { 1: "A" } });
  await S(S3, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh2, series_id: se2 }); // switched paper
  assert.equal((await S(S3, "GET", `/exams/${exam}/sheet`)).body.answers[1], undefined);
  await S(S3, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh1, series_id: se1 });
});

let sub1;
test("final submission: server-side scoring, confirmation + idempotency required", async () => {
  // S1 on D347 key A B C D A B C D A B: Q1 A ok, Q2 A wrong, Q3 E, Q4 blank, Q5 A ok, Q6 C wrong, rest blank
  const answers = { 1: "A", 2: "A", 3: "E", 5: "A", 6: "C", 7: "", 8: null };
  const key = "idem-" + "k".repeat(20);
  assert.equal((await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers, idempotency_key: key })).status, 400); // no confirm
  assert.equal((await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers, confirmed: true })).status, 400); // no idem key
  assert.equal((await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se2, answers, confirmed: true, idempotency_key: key })).status, 409); // wrong series
  assert.equal((await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers: { ...answers, 1: "Q" }, confirmed: true, idempotency_key: key })).status, 400);
  const r = await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers: { ...answers, score: 999 }, confirmed: true, idempotency_key: key });
  assert.equal(r.status, 400); // unknown "question 999"-style fields are rejected, client can never inject marks
  const ok = await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers, confirmed: true, idempotency_key: key });
  assert.equal(ok.status, 201); sub1 = ok.body.submission.id;
  const row = db.raw.prepare("SELECT * FROM omr_submissions WHERE id=?").get(sub1);
  assert.equal(row.correct_count, 2); assert.equal(row.wrong_count, 2); assert.equal(row.e_count, 1); assert.equal(row.unattempted_count, 5);
  assert.equal(row.positive_marks, 4); assert.equal(row.negative_marks, 0.6667); assert.equal(row.raw_score, 3.3333); assert.equal(row.final_score, 3.3333);
  assert.equal(row.percentage, 16.6665); assert.equal(row.qualified, 0); assert.equal(row.max_marks, 20);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_answers WHERE submission_id=?").get(sub1).c, 10);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_drafts WHERE user_id='s1'").get().c, 0);
});

test("one student = one submission: replay, retry, second key, edits, second account", async () => {
  const key = "idem-" + "k".repeat(20);
  const replay = await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers: {}, confirmed: true, idempotency_key: key });
  assert.equal(replay.status, 200); assert.equal(replay.body.replay, true); assert.equal(replay.body.submission.id, sub1); // network retry = same record
  const again = await S(S1, "POST", `/exams/${exam}/submit`, { series_id: se1, answers: { 1: "A" }, confirmed: true, idempotency_key: "other-" + "j".repeat(20) });
  assert.equal(again.status, 409);
  assert.equal((await S(S1, "PUT", `/exams/${exam}/draft`, { answers: { 1: "B" } })).status, 409); // locked
  assert.equal((await S(S1, "POST", `/exams/${exam}/confirm-paper`, { confirmed: true, shift_id: sh1, series_id: se1 })).status, 409);
  assert.equal((await S(S1, "GET", `/exams/${exam}/sheet`)).status, 409);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_submissions WHERE exam_id=?").get(exam).c, 1);
  // rapid double-click: many simultaneous requests -> exactly one submission
  const k2 = "idem-" + "q".repeat(20);
  const rs = await Promise.all(Array.from({ length: 6 }, () => S(S2, "POST", `/exams/${exam}/submit`, { series_id: se2, answers: { 1: "D" }, confirmed: true, idempotency_key: k2 })));
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_submissions WHERE user_id='s2'").get().c, 1);
  assert.ok(rs.every((x) => [200, 201].includes(x.status)));
  assert.equal(new Set(rs.map((x) => x.body.submission.id)).size, 1);
});

test("database constraints enforce uniqueness independent of the API", () => {
  const s = db.raw.prepare("SELECT * FROM omr_submissions WHERE id=?").get(sub1);
  const ins = (over) => { const r = { ...s, ...over }; const cols = Object.keys(r); db.raw.prepare(`INSERT INTO omr_submissions(${cols.join(",")}) VALUES(${cols.map(() => "?").join(",")})`).run(...cols.map((c) => r[c])); };
  assert.throws(() => ins({ id: "DUP1", idempotency_key: "new1" }), /UNIQUE/); // same user + exam
  assert.throws(() => ins({ id: "DUP2", user_id: "s3", idempotency_key: "new2", verification_id: ver.s3 }), /UNIQUE/); // same application hash
  db.raw.prepare("INSERT INTO omr_verifications(exam_id,user_id,app_hash,app_last4,dob_hash,roll_hash,name,status) VALUES(?,?,?,?,?,?,?,?)").run(exam, "s3", "h-new", "0000", "d", s.roll_hash ? "other-roll" : null, "n", "rejected");
  assert.throws(() => db.raw.prepare("INSERT INTO omr_verifications(exam_id,user_id,app_hash,app_last4,dob_hash,roll_hash,name,status) VALUES(?,?,?,?,?,?,?,'pending')").run(exam, "s9", s.app_hash, "1234", "d", null, "n"), /FOREIGN|UNIQUE/);
});

test("results: breakdown, subjects, comparison, no key before submission", async () => {
  assert.equal((await S(S3, "GET", `/exams/${exam}/result`)).status, 404);
  assert.equal((await S(S3, "GET", `/exams/${exam}/result/answers`)).status, 404);
  const r = (await S(S1, "GET", `/exams/${exam}/result`)).body;
  assert.equal(r.predicted, true); assert.equal(r.summary.raw_score, 3.3333); assert.equal(r.shift, "Shift 1 - Morning"); assert.equal(r.series.symbol, "⭐"); assert.equal(r.student_name, "Ravi Kumar");
  const gk = r.subjects.find((x) => x.name === "Rajasthan GK"); assert.deepEqual([gk.total, gk.attempted, gk.correct, gk.wrong, gk.blank, gk.e_count], [5, 3, 2, 1, 1, 1]);
  assert.equal(gk.accuracy, 66.67); assert.ok(!JSON.stringify(r).includes("app_hash"));
  const a = (await S(S1, "GET", `/exams/${exam}/result/answers`)).body.answers;
  assert.deepEqual(a.map((x) => x.qno), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]); assert.deepEqual(a.slice(0, 4).map((x) => x.result), ["correct", "wrong", "option_e", "unattempted"]); assert.equal(a[1].correct, "B");
});

test("shift/overall rank, leaderboard masking, hidden visibility", async () => {
  // S1 raw 3.33 vs S2 raw 2.0 (one correct on a different shift/series)
  const lb = (await S(S1, "GET", `/exams/${exam}/leaderboard`)).body;
  assert.equal(lb.participants, 2); assert.deepEqual(lb.rows.map((x) => [x.rank, x.name]), [[1, "Ravi K."], [2, "Sita D."]]); assert.ok(lb.rows[0].you);
  assert.ok(!JSON.stringify(lb).includes("1234")); assert.match(lb.label, /unofficial/);
  const r = (await S(S1, "GET", `/exams/${exam}/result`)).body.ranks;
  assert.equal(r.overall.rank, 1); assert.equal(r.shift.rank, 1); assert.equal(r.overall.participants, 2); assert.equal(r.shift.participants, 1); assert.match(r.label, /unofficial/);
  assert.equal((await S(S3, "GET", `/exams/${exam}/leaderboard`)).status, 403); // must have submitted
  await A("PUT", `/exams/${exam}`, { result_visibility: "hidden" });
  assert.equal((await S(S1, "GET", `/exams/${exam}/result`)).body.visible, false);
  assert.equal((await S(S1, "GET", `/exams/${exam}/result/answers`)).status, 403);
  await A("PUT", `/exams/${exam}`, { result_visibility: "summary" });
  assert.equal((await S(S1, "GET", `/exams/${exam}/result/answers`)).status, 403);
  await A("PUT", `/exams/${exam}`, { result_visibility: "full" });
});

test("normalization: preview, apply with audit, raw preserved, revert", async () => {
  const body = { exam_id: exam, shift_id: sh1, multiplier: 1, adjustment: 5 };
  const pv = (await A("POST", "/normalization/preview", body)).body.preview; assert.equal(pv.n, 1); assert.equal(pv.avg_new, 8.333);
  assert.equal(db.raw.prepare("SELECT final_score f FROM omr_submissions WHERE id=?").get(sub1).f, 3.3333); // preview changed nothing
  assert.equal((await A("POST", "/normalization/apply", body)).status, 400); // source required
  assert.equal((await A("POST", "/normalization/apply", { ...body, source: "RSSB notice 12/2026", reason: "official" })).status, 200);
  const row = db.raw.prepare("SELECT * FROM omr_submissions WHERE id=?").get(sub1);
  assert.equal(row.raw_score, 3.3333); assert.equal(row.normalized_score, 8.3333); assert.equal(row.final_score, 8.3333); assert.equal(row.norm_adjustment, 5); assert.equal(row.percentage, 41.6665); assert.equal(row.qualified, 1);
  const r = (await S(S1, "GET", `/exams/${exam}/result`)).body.summary; assert.equal(r.raw_score, 3.3333); assert.equal(r.normalized_score, 8.3333); assert.equal(r.normalization_applied, true);
  assert.equal((await A("GET", `/exams/${exam}/normalization`)).body.history[0].source, "RSSB notice 12/2026");
  assert.ok(db.raw.prepare("SELECT 1 FROM omr_audit_logs WHERE action='normalization.apply'").get());
  assert.equal((await A("POST", "/normalization/revert", { exam_id: exam, shift_id: sh1 })).status, 200);
  assert.equal(db.raw.prepare("SELECT normalized_score n,final_score f FROM omr_submissions WHERE id=?").get(sub1).n, null);
  await A("POST", "/normalization/apply", { ...body, source: "RSSB notice 12/2026" });
});

test("key correction + rescore updates marks, keeps normalization, writes version + audit", async () => {
  const qid = db.raw.prepare("SELECT id FROM omr_questions WHERE series_id=? AND qno=2").get(se1).id;
  const r = await A("PUT", `/questions/${qid}`, { correct: "A" }); assert.equal(r.body.needs_rescore, true);
  const rs = await A("POST", "/rescore", { exam_id: exam, series_id: se1 }); assert.equal(rs.body.processed, 1); assert.equal(rs.body.done, true);
  const row = db.raw.prepare("SELECT * FROM omr_submissions WHERE id=?").get(sub1);
  assert.equal(row.correct_count, 3); assert.equal(row.wrong_count, 1); assert.equal(row.raw_score, 6 - 0.3333); assert.equal(row.final_score, 10.6667); assert.equal(row.key_version_used, 2);
  assert.ok(db.raw.prepare("SELECT 1 FROM omr_audit_logs WHERE action='question.update'").get());
  assert.equal((await A("GET", `/series/${se1}/questions`)).body.versions.length, 2);
  assert.equal((await A("PUT", `/questions/${qid}`, { correct: "Z" })).status, 400);
});

test("marking scheme edits are applied by rescore; structural edits blocked after submissions", async () => {
  assert.equal((await A("PUT", `/exams/${exam}`, { total_questions: 11 })).status, 409);
  const r = await A("PUT", `/exams/${exam}`, { negative: "0.5" }); assert.equal(r.body.needs_rescore, true);
  await A("POST", "/rescore", { exam_id: exam });
  assert.equal(db.raw.prepare("SELECT negative_marks n FROM omr_submissions WHERE id=?").get(sub1).n, 0.5);
  await A("PUT", `/exams/${exam}`, { negative: "1/3" }); await A("POST", "/rescore", { exam_id: exam });
});

test("admin: submissions list/export/analysis/invalidate; exam with data cannot be deleted", async () => {
  const l = (await A("GET", `/submissions?exam_id=${exam}&q=Ravi`)).body; assert.equal(l.total, 1); assert.equal(l.submissions[0].app_last4, "1234");
  assert.ok(!JSON.stringify(l).includes("hash"));
  const ex = (await A("GET", `/submissions/export?exam_id=${exam}`)).body; assert.match(ex.header, /submission_id/); assert.equal(ex.csv.trim().split("\n").length, 2);
  const an = (await A("GET", `/exams/${exam}/analysis`)).body; assert.equal(an.overall.n, 2); assert.equal(an.shifts.length, 2); assert.ok(an.subjects.length >= 2);
  assert.equal((await A("POST", `/submissions/${sub1}/invalidate`, {})).status, 400);
  assert.equal((await A("POST", `/submissions/${sub1}/invalidate`, { reason: "fake" })).status, 200);
  assert.equal((await S(S2, "GET", `/exams/${exam}/leaderboard`)).body.participants, 1);
  assert.equal((await S(S1, "GET", `/exams/${exam}/result`)).body.ranks, null);
  await A("POST", `/submissions/${sub1}/restore`, {});
  assert.equal((await A("DELETE", `/exams/${exam}`)).status, 409);
  assert.equal((await A("DELETE", `/shifts/${sh1}`)).status, 409);
  const d = (await A("GET", `/duplicates?exam_id=${exam}`)).body; assert.ok(d.blocked_attempts.length >= 2);
  assert.ok((await A("GET", "/audit")).body.logs.length > 10);
});

test("closed exam blocks new submissions; existing result remains visible", async () => {
  await A("PUT", `/exams/${exam}/status`, { status: "closed" });
  assert.equal((await S(S3, "PUT", `/exams/${exam}/draft`, { answers: { 1: "A" } })).status, 409);
  assert.equal((await S(S3, "POST", `/exams/${exam}/submit`, { series_id: se1, answers: {}, confirmed: true, idempotency_key: "z".repeat(20) })).status, 409);
  assert.equal((await S(S1, "GET", `/exams/${exam}/result`)).body.visible, true);
});

test("rate limiting on public verification (per application number)", async () => {
  TEST_IP = "8.8.8.8";
  const e2 = (await A("POST", "/exams", { name: "RL", total_questions: 1, max_marks: 1 })).body.id;
  db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(e2);
  let last; for (let i = 0; i < 14; i++) last = await call("POST", `/api/omr/exams/${e2}/verify`, { application_no: "RATE-LIMIT-1", dob: "1999-03-04", name: "Rate Test" });
  assert.equal(last.status, 429);
});

test("R2 not enabled: Google Drive / https links work for preview, paper and admit card", async () => {
  const saved = env.FILES; env.FILES = undefined;
  try {
    const d = (await A("GET", `/exams/${exam}`)).body; assert.equal(d.files_enabled, false);
    assert.equal((await A("PUT", "/links", { target: "series", id: se2, preview_url: "http://insecure.example/x.png" })).status, 400);
    assert.equal((await A("PUT", "/links", { target: "series", id: se2, preview_url: "javascript:alert(1)" })).status, 400);
    const r = await A("PUT", "/links", { target: "series", id: se2, paper_url: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing", preview_url: "https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp" });
    assert.equal(r.status, 200);
    const l = (await S(S1, "GET", `/exams/${exam}/shifts/${sh2}/series`)).body.series[0];
    assert.equal(l.preview_url, "https://drive.google.com/thumbnail?id=1AbCdEfGhIjKlMnOp&sz=w1600");
    assert.equal(l.paper_url, "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view"); assert.equal(l.has_preview, true);
    assert.ok(!("preview_key" in l));
    assert.equal((await A("PUT", "/links", { target: "series", id: se2, preview_url: "" })).status, 200); // clear
    assert.equal((await S(S1, "GET", `/exams/${exam}/shifts/${sh2}/series`)).body.series[0].preview_url, null);
    // admit card as link
    const v = db.raw.prepare("SELECT id FROM omr_verifications WHERE user_id='s4' AND status='pending'").get().id;
    assert.equal((await call("POST", `/api/omr/verifications/${v}/proof-link`, { url: "ftp://x" }, S4)).status, 400);
    assert.equal((await call("POST", `/api/omr/verifications/${v}/proof-link`, { url: "https://drive.google.com/file/d/1ZzYyXxWwVvUuTtSs/view" }, S4)).status, 200);
    assert.equal((await call("POST", `/api/omr/verifications/${v}/proof-link`, { url: "https://drive.google.com/file/d/1ZzYyXxWwVvUuTtSs/view" }, S1)).status, 404); // not own
    const list = (await A("GET", `/verifications?exam_id=${exam}&status=pending`)).body.verifications.find((x) => x.id === v);
    assert.equal(list.proof_url, "https://drive.google.com/file/d/1ZzYyXxWwVvUuTtSs/view");
    assert.equal((await call("GET", `/api/admin/omr/verifications/${v}/proof`, undefined, ADM)).body.url, list.proof_url);
    assert.equal((await call("GET", `/api/admin/omr/verifications/${v}/proof`, undefined, S4)).status, 401);
    assert.equal((await S(S4, "GET", `/exams/${exam}`)).body.files_enabled, false);
  } finally { env.FILES = saved; }
});

// ======================= phase 2: delete/reset, archive, home option, verification methods, remember-me =======================
const S5 = user("s5", "student", "Anil Sharma"), S6 = user("s6", "student", "Babita Jat"), S7 = user("s7", "student", "Chetan Meena");
let ex2, sa, sb, sea, seb;
const vbody = (n, o = {}) => ({ application_no: "APP-" + n, dob: "1999-03-04", name: "Student " + n, ...o });
const answersOf = (k) => Object.fromEntries(k.map((x, i) => [i + 1, x]));
async function submitAs(tok, examId, shiftId, seriesId, ans, key) {
  await S(tok, "POST", `/exams/${examId}/confirm-paper`, { confirmed: true, shift_id: shiftId, series_id: seriesId });
  return S(tok, "POST", `/exams/${examId}/submit`, { series_id: seriesId, answers: ans, confirmed: true, idempotency_key: key });
}

test("phase2 setup: exam with auto verification, 2 shifts, home-page option", async () => {
  ex2 = (await A("POST", "/exams", { name: "Phase2 Exam", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", has_option_e: true, verification_mode: "auto", max_submissions: 1, settings: { show_on_home: true, home_title: "RSSB OMR मिलान" } })).body.id;
  sa = (await A("POST", `/exams/${ex2}/shifts`, { name: "A" })).body.id; sb = (await A("POST", `/exams/${ex2}/shifts`, { name: "B" })).body.id;
  sea = (await A("POST", `/shifts/${sa}/series`, { code: "A1", symbol: "●" })).body.id; seb = (await A("POST", `/shifts/${sb}/series`, { code: "B1", symbol: "▲" })).body.id;
  assert.equal((await A("POST", `/series/${sea}/import`, { format: "csv", data: csv("A1", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).status, 200);
  assert.equal((await A("POST", `/series/${seb}/import`, { format: "csv", data: csv("B1", KEY2, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).status, 200);
  assert.equal((await A("PUT", `/exams/${ex2}/status`, { status: "open" })).status, 200);
  const g = (await A("GET", `/exams/${ex2}`)).body; assert.equal(g.exam.verification_mode, "auto"); assert.equal(g.settings.show_on_home, 1);
});

test("home-page option: public endpoint shows only exams the admin enabled", async () => {
  const pub = async () => (await call("GET", "/api/omr/public")).body;
  let p = await pub(); assert.equal(p.visible, true); assert.deepEqual(p.exams.map((x) => [x.id, x.title]), [[ex2, "RSSB OMR मिलान"]]); // exam 1 has no setting
  assert.ok(!JSON.stringify(p).includes("hash"));
  await A("PUT", `/exams/${ex2}`, { settings: { show_on_home: false } });
  p = await pub(); assert.equal(p.visible, false);
  await A("PUT", `/exams/${ex2}`, { settings: { show_on_home: true } });
  assert.equal((await pub()).visible, true);
  await A("PUT", `/exams/${ex2}/status`, { status: "draft" }); // draft exams are never shown
  assert.equal((await pub()).visible, false);
  await A("PUT", `/exams/${ex2}/status`, { status: "open" });
});

test("admin can delete a submission: student can submit again (reset) or must re-verify (purge)", async () => {
  assert.equal((await S(S5, "POST", `/exams/${ex2}/verify`, vbody(5))).body.verification.status, "approved");
  const s1 = await submitAs(S5, ex2, sa, sea, answersOf(KEY1), "first-" + "a".repeat(20)); assert.equal(s1.status, 201);
  assert.equal((await submitAs(S5, ex2, sa, sea, {}, "second-" + "b".repeat(20))).status, 409); // normally locked
  assert.equal((await A("POST", `/submissions/${s1.body.submission.id}/delete`, {})).status, 400); // reason required
  assert.equal((await A("POST", `/submissions/${s1.body.submission.id}/delete`, { reason: "wrong series by mistake" })).status, 200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_answers WHERE submission_id=?").get(s1.body.submission.id).c, 0);
  assert.equal((await S(S5, "GET", `/exams/${ex2}/result`)).status, 404);
  const s2 = await submitAs(S5, ex2, sb, seb, answersOf(KEY2), "third-" + "c".repeat(20)); assert.equal(s2.status, 201); // resubmits (even other shift)
  assert.equal((await S(S5, "GET", `/exams/${ex2}/result`)).body.summary.correct, 10);
  assert.ok(db.raw.prepare("SELECT 1 FROM omr_audit_logs WHERE action='submission.delete'").get());
  // purge: verification removed too
  assert.equal((await A("POST", `/submissions/${s2.body.submission.id}/delete`, { reason: "retest", purge: true })).body.purged, true);
  assert.equal((await S(S5, "GET", `/exams/${ex2}`)).body.verification, null);
  assert.equal((await submitAs(S5, ex2, sa, sea, {}, "fourth-" + "d".repeat(20))).status, 403);
  assert.equal((await S(S5, "POST", `/exams/${ex2}/verify`, vbody(5))).status, 201); // same application number can register again
});

test("shift/series: archive and delete even after students submitted", async () => {
  assert.equal((await S(S6, "POST", `/exams/${ex2}/verify`, vbody(6))).status, 201);
  const sub = await submitAs(S6, ex2, sb, seb, answersOf(KEY2), "six-" + "e".repeat(20)); assert.equal(sub.status, 201);
  const del = await A("DELETE", `/shifts/${sb}`); assert.equal(del.status, 409); assert.equal(del.body.submissions, 1);
  // archive: hidden from new students, existing result stays
  assert.equal((await A("PUT", `/shifts/${sb}`, { name: "B", is_active: false })).status, 200);
  assert.deepEqual((await S(S5, "GET", `/exams/${ex2}`)).body.shifts.map((x) => x.name), ["A"]);
  assert.equal((await S(S6, "GET", `/exams/${ex2}/result`)).body.summary.correct, 10);
  assert.equal((await S(S5, "POST", `/exams/${ex2}/confirm-paper`, { confirmed: true, shift_id: sb, series_id: seb })).status, 400);
  await A("PUT", `/shifts/${sb}`, { name: "B", is_active: true });
  // force delete removes the shift + its submissions
  const f = await call("DELETE", `/api/admin/omr/shifts/${sb}?force=1`, undefined, ADM); assert.equal(f.body.submissions_deleted, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_submissions WHERE shift_id=?").get(sb).c, 0);
  assert.equal((await S(S6, "GET", `/exams/${ex2}/result`)).status, 404);
  assert.equal((await submitAs(S6, ex2, sa, sea, answersOf(KEY1), "six2-" + "f".repeat(20))).status, 201); // can submit in the remaining shift
  // series: same rules
  const sd = await A("DELETE", `/series/${sea}`); assert.equal(sd.status, 409);
  assert.equal((await call("DELETE", `/api/admin/omr/series/${sea}?force=1`, undefined, ADM)).body.submissions_deleted, 1);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_submissions WHERE exam_id=?").get(ex2).c, 0);
});

test("verification method: official API (authorized endpoint, server-side call)", async () => {
  const bad = (u) => A("POST", "/exams", { name: "X", total_questions: 1, max_marks: 1, verification_mode: "official", settings: { verify_api_url: u } });
  assert.equal((await bad("http://api.example/v")).status, 400); assert.equal((await bad("https://localhost/v")).status, 400); assert.equal((await bad("https://192.168.1.5/v")).status, 400);
  assert.equal((await A("POST", "/exams", { name: "X", total_questions: 1, max_marks: 1, verification_mode: "official" })).status, 400); // needs a source
  const id = (await A("POST", "/exams", { name: "Official API exam", total_questions: 1, max_marks: 1, verification_mode: "official", settings: { official_url: "https://example.org/admit-card", verify_api_url: "https://verify.example/check", verify_success_field: "data.valid", verify_name_field: "data.name" } })).body.id;
  db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(id);
  env.OMR_VERIFY_API_KEY = "k123"; const calls = [], realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => { const b = JSON.parse(init.body); calls.push({ url: String(url), init, b }); if (b.application_no === "DOWN1234") throw new Error("net"); return new Response(JSON.stringify({ data: { valid: b.application_no === "VALID1234", name: "RAM LAL" } }), { status: 200 }); };
  try {
    assert.equal((await S(S7, "GET", `/exams/${id}`)).body.verify.api, true);
    assert.equal((await S(S7, "POST", `/exams/${id}/verify`, vbody(0, { application_no: "BAD12345" }))).status, 422);
    assert.equal((await S(S7, "POST", `/exams/${id}/verify`, vbody(0, { application_no: "DOWN1234" }))).status, 502);
    assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_verifications WHERE exam_id=?").get(id).c, 0);
    const ok = await S(S7, "POST", `/exams/${id}/verify`, vbody(0, { application_no: "valid1234" })); assert.equal(ok.status, 201); assert.equal(ok.body.verification.status, "approved");
    const row = db.raw.prepare("SELECT * FROM omr_verifications WHERE exam_id=?").get(id);
    assert.equal(row.method, "official_api"); assert.equal(row.name, "RAM LAL"); assert.ok(!JSON.stringify(row).includes("VALID1234"));
    const last = calls[calls.length - 1]; assert.equal(last.url, "https://verify.example/check"); assert.equal(last.init.headers.Authorization, "Bearer k123"); assert.equal(last.b.application_no, "VALID1234");
  } finally { globalThis.fetch = realFetch; delete env.OMR_VERIFY_API_KEY; }
});

test("verification method: official admit-card proof (no API) requires proof before approval", async () => {
  const id = (await A("POST", "/exams", { name: "Official proof exam", total_questions: 1, max_marks: 1, verification_mode: "official", settings: { official_url: "https://example.org/admit-card" } })).body.id;
  db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(id);
  const d = (await S(S6, "GET", `/exams/${id}`)).body; assert.deepEqual([d.verify.mode, d.verify.official_url, d.verify.proof_required], ["official", "https://example.org/admit-card", true]);
  const saved = env.FILES; env.FILES = undefined;
  try { assert.equal((await S(S6, "POST", `/exams/${id}/verify`, vbody(6, { application_no: "PROOF-6" }))).status, 400); } finally { env.FILES = saved; } // no R2 and no link => refused
  assert.equal((await S(S6, "POST", `/exams/${id}/verify`, vbody(6, { application_no: "PROOF-6", proof_url: "http://x.y/z" }))).status, 400);
  const v = (await S(S6, "POST", `/exams/${id}/verify`, vbody(6, { application_no: "PROOF-6" }))).body.verification.id; // R2 enabled: file can follow
  const appr = { application_no: "PROOF-6", dob: "1999-03-04" };
  assert.equal((await A("POST", `/verifications/${v}/approve`, appr)).status, 422); // proof missing
  assert.equal((await call("POST", `/api/omr/verifications/${v}/proof-link`, { url: "https://drive.google.com/file/d/1AAAAAAAAAAAAAAAA/view" }, S6)).status, 200);
  assert.equal((await A("POST", `/verifications/${v}/approve`, appr)).status, 200);
  assert.equal(db.raw.prepare("SELECT method FROM omr_verifications WHERE id=?").get(v).method, "official_proof");
});

test("remember me: 90 days when ticked, 1 day when not, 7 days for old clients; same token used by OMR", async () => {
  const reg = await call("POST", "/api/student/register", { name: "Remember Me", email: "rm@t.in", password: "password123" }); assert.ok([200, 201].includes(reg.status), JSON.stringify(reg.body));
  const days = async (extra) => { const r = await call("POST", "/api/student/login", { email: "rm@t.in", password: "password123", ...extra }); assert.equal(r.status, 200);
    const row = db.raw.prepare("SELECT expires_at e FROM admin_sessions WHERE token_hash=?").get(sha(r.body.token)); return { d: Math.round((new Date(row.e) - Date.now()) / 864e5), token: r.body.token }; };
  assert.equal((await days({ remember: true })).d, 90); assert.equal((await days({ remember: false })).d, 1); const old = await days({}); assert.equal(old.d, 7);
  assert.equal((await call("GET", "/api/omr/exams", undefined, old.token)).status, 200); // the website's login token works on the OMR API
});

// ======================= phase 3: same code + different symbols, 3 submissions, no-login sessions, portal verification =======================
async function openExam(name, extra = {}, settings) {
  const id = (await A("POST", "/exams", { name, total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", has_option_e: true, verification_mode: "auto", ...extra, ...(settings ? { settings } : {}) })).body.id;
  const sh = (await A("POST", `/exams/${id}/shifts`, { name: "S1" })).body.id, se = (await A("POST", `/shifts/${sh}/series`, { code: "Q1", symbol: "●" })).body.id;
  assert.equal((await A("POST", `/series/${se}/import`, { format: "csv", data: csv("Q1", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).status, 200);
  assert.equal((await A("PUT", `/exams/${id}/status`, { status: "open" })).status, 200);
  return { id, sh, se };
}
const pub = (m, p, b, t) => call(m, "/api/omr" + p, b, t);

test("same series code with different symbols (text, pasted, SVG image) are separate papers", async () => {
  const e3 = (await A("POST", "/exams", { name: "Symbols", total_questions: 1, max_marks: 2, correct_marks: 2, negative: "0" })).body.id;
  const sh = (await A("POST", `/exams/${e3}/shifts`, { name: "S" })).body.id;
  const a1 = await A("POST", `/shifts/${sh}/series`, { code: "601p", symbol: "◁" }); assert.equal(a1.status, 201);
  const a2 = await A("POST", `/shifts/${sh}/series`, { code: "601P", symbol: "▶" }); assert.equal(a2.status, 201);
  assert.equal((await A("POST", `/shifts/${sh}/series`, { code: "601P", symbol: "▶" })).status, 409); // same code AND same symbol
  const svg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="8"/></svg>').toString("base64");
  const a3 = await A("POST", `/shifts/${sh}/series`, { code: "601P", symbol_img: svg }); assert.equal(a3.status, 201);
  assert.equal((await A("POST", `/shifts/${sh}/series`, { code: "601P", symbol_img: svg })).status, 409);
  const evil = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64");
  assert.equal((await A("POST", `/shifts/${sh}/series`, { code: "X1", symbol_img: evil })).status, 400);
  assert.equal((await A("POST", `/shifts/${sh}/series`, { code: "X1", symbol_img: "data:text/html;base64,PGI+" })).status, 400);
  assert.equal((await A("POST", `/shifts/${sh}/series`, { code: "X1", symbol_img: "data:image/png;base64," + "A".repeat(80000) })).status, 400);
  const d = (await A("GET", `/exams/${e3}`)).body.shifts[0].series;
  assert.deepEqual(d.map((x) => x.code), ["601P", "601P", "601P"]); assert.deepEqual(d.map((x) => x.symbol), ["◁", "▶", null]); assert.ok(d[2].symbol_img.startsWith("data:image/svg+xml"));
  assert.equal(new Set(db.raw.prepare("SELECT code FROM omr_series WHERE shift_id=?").all(sh).map((x) => x.code)).size, 3); // internal keys stay unique
  // edits
  assert.equal((await A("PUT", `/series/${a2.body.id}`, { code: "601P", symbol: "▷" })).status, 200);
  assert.equal((await A("PUT", `/series/${a1.body.id}`, { code: "601P", symbol: "▷" })).status, 409);
  assert.equal((await A("PUT", `/series/${a3.body.id}`, { code: "601P", symbol: "☆" })).status, 200); // text added next to image
  // the key file for any of them uses the shared code
  assert.equal((await A("POST", `/series/${a2.body.id}/import`, { format: "csv", data: "qno,series_code,correct,subject\n1,601P,A,GK", commit: false })).status, 200);
});

let ex4, se4, T4, T4b;
test("no login needed: public exam list, application number + DOB gives a session, returning students sign back in", async () => {
  ({ id: ex4, se: se4 } = await openExam("Public flow", { max_submissions: 3 }));
  assert.ok((await pub("GET", "/exams")).body.exams.some((x) => x.id === ex4));
  assert.equal((await pub("GET", `/exams/${ex4}`)).body.signed_in, false);
  assert.equal((await pub("POST", `/exams/${ex4}/verify`, { application_no: "ab", dob: "2000-01-01", name: "X" })).status, 400);
  const r = await pub("POST", `/exams/${ex4}/verify`, vbody(9001, { name: "Anon Student" })); assert.equal(r.status, 201); T4 = r.body.token; assert.ok(T4 && T4.length >= 32);
  const u = db.raw.prepare("SELECT * FROM users WHERE name='Anon Student'").get(); assert.ok(u.id.startsWith("omr_")); assert.equal(u.email, null); assert.equal(u.role, "student");
  const d = (await pub("GET", `/exams/${ex4}`, undefined, T4)).body; assert.equal(d.signed_in, true); assert.equal(d.verification.status, "approved");
  // returning: same application number + DOB => new session; wrong DOB refused; no duplicate user/verification
  const back = await pub("POST", `/exams/${ex4}/verify`, vbody(9001)); assert.equal(back.body.returning, true); T4b = back.body.token; assert.notEqual(T4b, T4);
  assert.equal((await pub("POST", `/exams/${ex4}/verify`, vbody(9001, { dob: "1999-12-31" }))).status, 403);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_verifications WHERE exam_id=?").get(ex4).c, 1);
  assert.equal((await pub("GET", `/exams/${ex4}/sheet`, undefined, T4b)).body.set_known, false); // session works; generic bubble sheet
});

test("students get N submissions (default 3): edit, re-score, lock after the last, safe retries", async () => {
  const conf = () => pub("POST", `/exams/${ex4}/confirm-paper`, { confirmed: true, shift_id: db.raw.prepare("SELECT shift_id s FROM omr_series WHERE id=?").get(se4).s, series_id: se4 }, T4);
  const submit = (ans, key) => pub("POST", `/exams/${ex4}/submit`, { series_id: se4, answers: ans, confirmed: true, idempotency_key: key }, T4);
  assert.equal((await conf()).status, 200);
  const s1 = await submit({ 1: "A" }, "try1-" + "a".repeat(20)); assert.equal(s1.status, 201); assert.deepEqual([s1.body.submission.attempts_used, s1.body.submission.max_submissions, s1.body.submission.can_edit], [1, 3, true]);
  const id = s1.body.submission.id; assert.equal((await pub("GET", `/exams/${ex4}/result`, undefined, T4)).body.summary.raw_score, 2);
  assert.equal((await pub("GET", `/exams/${ex4}/result`, undefined, T4)).body.attempts.can_edit, true);
  // edit #2
  assert.equal((await pub("GET", `/exams/${ex4}/sheet`, undefined, T4)).status, 409); // locked until "Change answers"
  assert.equal((await pub("POST", `/exams/${ex4}/edit-start`, {}, T4)).body.next_attempt, 2);
  const sh = (await pub("GET", `/exams/${ex4}/sheet`, undefined, T4)).body; assert.deepEqual(sh.answers, { 1: "A" }); assert.equal(sh.attempt.next, 2);
  const s2 = await submit({ ...answersOf(KEY1) }, "try2-" + "b".repeat(20)); assert.equal(s2.status, 200); assert.equal(s2.body.submission.id, id); assert.equal(s2.body.submission.attempts_used, 2);
  assert.equal((await submit({ ...answersOf(KEY1) }, "try2-" + "b".repeat(20))).body.replay, true); // retry/double-click of attempt 2: no extra attempt
  const row = db.raw.prepare("SELECT * FROM omr_submissions WHERE id=?").get(id); assert.equal(row.attempts_used, 2); assert.equal(row.raw_score, 20); assert.equal(row.correct_count, 10);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_answers WHERE submission_id=? AND selected IS NOT NULL").get(id).c, 10);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_attempts WHERE submission_id=?").get(id).c, 2);
  // parallel double-click on attempt 3 -> exactly one attempt consumed
  await pub("POST", `/exams/${ex4}/edit-start`, {}, T4);
  const k3 = "try3-" + "c".repeat(20), rs = await Promise.all(Array.from({ length: 5 }, () => submit({ 1: "B" }, k3)));
  assert.ok(rs.every((x) => [200, 201].includes(x.status))); assert.equal(db.raw.prepare("SELECT attempts_used a FROM omr_submissions WHERE id=?").get(id).a, 3);
  assert.equal((await pub("GET", `/exams/${ex4}/result`, undefined, T4)).body.summary.raw_score, -0.3333); // latest attempt counts
  // locked now
  assert.equal((await pub("GET", `/exams/${ex4}/result`, undefined, T4)).body.attempts.can_edit, false);
  assert.equal((await pub("POST", `/exams/${ex4}/edit-start`, {}, T4)).status, 409);
  assert.equal((await pub("PUT", `/exams/${ex4}/draft`, { answers: { 1: "A" } }, T4)).status, 409);
  assert.equal((await submit({ 1: "A" }, "try4-" + "d".repeat(20))).status, 409);
  assert.equal((await submit({ 1: "B" }, k3)).body.replay, true); // an old retry is still answered safely
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_submissions WHERE exam_id=?").get(ex4).c, 1);
  // admin delete resets everything incl. attempt history, student starts over
  assert.equal((await A("POST", `/submissions/${id}/delete`, { reason: "test" })).status, 200);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_attempts WHERE submission_id=?").get(id).c, 0);
  assert.equal((await conf()).status, 200); assert.equal((await submit({ 1: "A" }, "again-" + "e".repeat(20))).status, 201);
});

test("max_submissions = 1 keeps the strict one-time rule; admin can change the number", async () => {
  const { id, se } = await openExam("Strict", { max_submissions: 1 });
  const tok = (await pub("POST", `/exams/${id}/verify`, vbody(9100))).body.token;
  const sid = db.raw.prepare("SELECT shift_id s FROM omr_series WHERE id=?").get(se).s;
  await pub("POST", `/exams/${id}/confirm-paper`, { confirmed: true, shift_id: sid, series_id: se }, tok);
  assert.equal((await pub("POST", `/exams/${id}/submit`, { series_id: se, answers: {}, confirmed: true, idempotency_key: "one-" + "a".repeat(20) }, tok)).status, 201);
  assert.equal((await pub("POST", `/exams/${id}/edit-start`, {}, tok)).status, 409);
  assert.equal((await A("PUT", `/exams/${id}`, { max_submissions: 2 })).status, 200); // admin grants one more
  assert.equal((await pub("POST", `/exams/${id}/edit-start`, {}, tok)).status, 200);
  assert.equal((await A("PUT", `/exams/${id}`, { max_submissions: 11 })).status, 400);
});

test("verification method 4: official portal captcha relay (student solves the captcha; server relays)", async () => {
  TEST_IP = "9.9.9.9";
  const cfg = { portal_form_url: "https://portal.example/form", portal_captcha_url: "https://portal.example/captcha?{rand}", portal_submit_url: "https://portal.example/admit", portal_app_field: "txtApp", portal_dob_field: "txtDob", portal_captcha_field: "txtCap", portal_dob_format: "DD/MM/YYYY", portal_success_text: "Admit Card", portal_fail_text: "Invalid", portal_extra_fields: '{"exam":"CET26"}', portal_parse: JSON.stringify({ name: "Name:\\s*<b>([^<]+)</b>", father_name: "Father:\\s*<b>([^<]+)</b>", roll_no: "Roll No:\\s*<b>(\\d+)</b>", gender: "Gender:\\s*<b>([^<]+)</b>", category: "Category:\\s*<b>([^<]+)</b>", exam_title: "Exam:\\s*<b>([^<]+)</b>" }) };
  const mkExam = (settings) => A("POST", "/exams", { name: "Portal exam", total_questions: 1, max_marks: 2, correct_marks: 2, negative: "0", verification_mode: "portal", settings });
  assert.equal((await mkExam({ portal_submit_url: "https://portal.example/admit" })).status, 400); // fields missing
  assert.equal((await mkExam({ ...cfg, portal_submit_url: "http://portal.example/admit" })).status, 400); // http
  assert.equal((await mkExam({ ...cfg, portal_parse: '{"name":"("}' })).status, 400); // bad regex
  assert.equal((await mkExam({ ...cfg, portal_extra_fields: "[1]" })).status, 400);
  const id = (await mkExam(cfg)).body.id; db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(id);
  const seen = []; const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url); if (!u.startsWith("https://portal.example")) return realFetch(url, init);
    const cookie = (init.headers && init.headers.Cookie) || ""; seen.push({ u, cookie, body: init.body });
    if (u.endsWith("/form")) return new Response('<form><input type="hidden" name="__VIEWSTATE" value="VS&amp;1"><input value="x" name="__EV" type="hidden"></form>', { headers: [["content-type", "text/html"], ["set-cookie", "sid=abc; Path=/; HttpOnly"]] });
    if (u.includes("/captcha")) return new Response(Buffer.from("89504e470d0a1a0a00", "hex"), { headers: { "content-type": "image/png" } });
    const f = new URLSearchParams(init.body);
    if (cookie.includes("sid=abc") && f.get("__VIEWSTATE") === "VS&1" && f.get("exam") === "CET26" && f.get("txtApp") === "202653208551" && f.get("txtDob") === "19/01/2002" && f.get("txtCap") === "ab12c")
      return new Response("<html><h1>Admit Card</h1> Name: <b>RAM PRAKASH</b> Father: <b>OM PRAKASH</b> Roll No: <b>1368024</b> Gender: <b>MALE</b> Category: <b>OBC</b> Exam: <b>CET Senior Secondary 2026</b></html>", { headers: { "content-type": "text/html" } });
    return new Response("<html>Invalid captcha</html>", { headers: { "content-type": "text/html" } });
  };
  try {
    const d = (await pub("GET", `/exams/${id}`)).body; assert.deepEqual([d.verify.mode, d.verify.captcha], ["portal", true]);
    const cap = async () => (await pub("POST", `/exams/${id}/captcha`, {})).body;
    const c1 = await cap(); assert.ok(c1.image.startsWith("data:image/png;base64,")); assert.ok(seen.some((x) => x.u.includes("/captcha") && x.cookie.includes("sid=abc"))); // cookie from the form page is carried
    const body = (o) => ({ application_no: "202653208551", dob: "2002-01-19", consent: true, ...o });
    assert.equal((await pub("POST", `/exams/${id}/verify`, body({ captcha_id: c1.captcha_id, captcha_text: "ab12c", consent: false }))).status, 400); // consent required
    const c2 = await cap();
    assert.equal((await pub("POST", `/exams/${id}/verify`, body({ captcha_id: c2.captcha_id, captcha_text: "wrong" }))).status, 422); // portal refuses
    assert.equal((await pub("POST", `/exams/${id}/verify`, body({ captcha_id: c2.captcha_id, captcha_text: "ab12c" }))).status, 400); // captcha is single-use
    assert.equal((await pub("POST", `/exams/${id}/verify`, body({ captcha_text: "ab12c" }))).status, 400); // missing captcha
    const c3 = await cap();
    const ok = await pub("POST", `/exams/${id}/verify`, body({ captcha_id: c3.captcha_id, captcha_text: "ab12c" })); assert.equal(ok.status, 201);
    assert.equal(ok.body.verification.status, "approved"); assert.equal(ok.body.card.name, "RAM PRAKASH"); assert.equal(ok.body.card.father_name, "OM PRAKASH"); assert.equal(ok.body.card.roll_no, "1368024"); assert.ok(ok.body.token);
    const row = db.raw.prepare("SELECT * FROM omr_verifications WHERE exam_id=?").get(id);
    assert.deepEqual([row.method, row.name, row.father_name, row.gender, row.category, row.exam_title, row.roll_last4, row.app_last4], ["portal", "RAM PRAKASH", "OM PRAKASH", "MALE", "OBC", "CET Senior Secondary 2026", "8024", "8551"]);
    assert.ok(!JSON.stringify(row).includes("202653208551") && !JSON.stringify(row).includes("1368024") && !JSON.stringify(row).includes("2002")); // nothing raw stored
    assert.equal((await pub("GET", `/exams/${id}`, undefined, ok.body.token)).body.verification.father_name, "OM PRAKASH");
    // returning student needs no captcha
    assert.equal((await pub("POST", `/exams/${id}/verify`, body({}))).body.returning, true);
    // admin can test the portal connection (shows the captcha it received)
    assert.ok((await A("POST", `/exams/${id}/portal-test`, {})).body.image.startsWith("data:image/png"));
    // portal down => friendly 502, nothing stored
    globalThis.fetch = async (url, init) => { if (String(url).startsWith("https://portal.example")) throw new Error("down"); return realFetch(url, init); };
    assert.equal((await pub("POST", `/exams/${id}/captcha`, {})).status, 502);
  } finally { globalThis.fetch = realFetch; }
});

// ======================= phase 4: auto-detect set, set changes, master->sets keys, live data, ranks, portal trial =======================
async function threeSets(name, extra = {}) {
  const id = (await A("POST", "/exams", { name, total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", has_option_e: true, verification_mode: "auto", max_submissions: 3, max_set_changes: 2, result_visibility: "full", ...extra })).body.id;
  const sh = (await A("POST", `/exams/${id}/shifts`, { name: "Shift A" })).body.id, sh2 = (await A("POST", `/exams/${id}/shifts`, { name: "Shift B" })).body.id;
  const keys = [KEY1, KEY2, ["A", "A", "A", "A", "A", "A", "A", "A", "A", "A"]], ses = [];
  for (let i = 0; i < 3; i++) {
    const se = (await A("POST", `/shifts/${i < 2 ? sh : sh2}/series`, { code: "Z" + (i + 1), symbol: ["●", "▲", "■"][i], set_label: "Set 0" + (i + 1) })).body.id; ses.push(se);
    assert.equal((await A("POST", `/series/${se}/import`, { format: "csv", data: csv("Z" + (i + 1), keys[i], [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).status, 200);
  }
  assert.equal((await A("PUT", `/exams/${id}/status`, { status: "open" })).status, 200);
  return { id, sh, sh2, ses };
}

test("automatic set detection: the best-matching shift+series is chosen from the answers alone", async () => {
  TEST_IP = "7.7.7.1";
  const { id, ses, sh } = await threeSets("Detect");
  assert.ok(JSON.parse(db.raw.prepare("SELECT key_string k FROM omr_series WHERE id=?").get(ses[1]).k)[0] === "D"); // key cache filled on import
  const tok = (await pub("POST", `/exams/${id}/verify`, vbody(9300))).body.token;
  const save = (ans, key) => pub("POST", `/exams/${id}/submit`, { answers: ans, confirmed: true, idempotency_key: key }, tok); // NO series chosen
  const r = await save(answersOf(KEY2), "det1-" + "a".repeat(20)); assert.equal(r.status, 201);
  assert.equal(r.body.detection.confident, true); assert.equal(r.body.submission.set_source, "auto"); assert.equal(r.body.submission.series_id, ses[1]);
  const res = (await pub("GET", `/exams/${id}/result`, undefined, tok)).body;
  assert.equal(res.series.code, "Z2"); assert.equal(res.series.set_label, "Set 02"); assert.equal(res.summary.correct, 10); assert.equal(res.set.changes_left, 2);
  assert.deepEqual([res.shift_info.no, res.shift_info.of], [1, 2]); assert.equal(res.breakdown.correct_each, 2); assert.equal(res.breakdown.qualify_marks, 8);
  assert.deepEqual(res.saves.map((x) => [x.attempt_no, x.answered, x.changed]), [[1, 10, 10]]);
  // re-save with other answers: auto mode re-detects (Z1 now matches best)
  await pub("POST", `/exams/${id}/edit-start`, {}, tok);
  const r2 = await save(answersOf(KEY1), "det2-" + "b".repeat(20)); assert.equal(r2.body.submission.series_id, ses[0]); assert.equal(r2.body.detection.confident, true);
  assert.deepEqual((await pub("GET", `/exams/${id}/result`, undefined, tok)).body.saves.map((x) => [x.attempt_no, x.answered, x.changed]), [[1, 10, 10], [2, 10, 10]]);
  // too few answers => not confident, but still returns a best guess the student can change
  const tok2 = (await pub("POST", `/exams/${id}/verify`, vbody(9301))).body.token;
  const r3 = await pub("POST", `/exams/${id}/submit`, { answers: { 1: "A" }, confirmed: true, idempotency_key: "det3-" + "c".repeat(20) }, tok2); assert.equal(r3.body.detection.confident, false);
});

test("'Not your set? Choose your own': re-score on another shift/series, limited by max_set_changes", async () => {
  TEST_IP = "7.7.7.2";
  const { id, ses, sh2 } = await threeSets("SetChange");
  const tok = (await pub("POST", `/exams/${id}/verify`, vbody(9310))).body.token;
  const r = await pub("POST", `/exams/${id}/submit`, { answers: answersOf(KEY2), confirmed: true, idempotency_key: "sc1-" + "a".repeat(20) }, tok); assert.equal(r.body.submission.series_id, ses[1]);
  const sid = r.body.submission.id, ch = (series_id) => pub("POST", `/exams/${id}/change-set`, { series_id }, tok);
  assert.equal((await ch(ses[1])).status, 400); // already current
  const c1 = await ch(ses[2]); assert.equal(c1.status, 200); assert.equal(c1.body.set_changes_left, 1);
  const row = db.raw.prepare("SELECT * FROM omr_submissions WHERE id=?").get(sid); assert.deepEqual([row.series_id, row.shift_id, row.set_source, row.set_changes], [ses[2], sh2, "manual", 1]);
  assert.equal(row.correct_count, 2); // KEY2 vs all-A key: positions 4 and 8 match
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_answers WHERE submission_id=?").get(sid).c, 10);
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_answers WHERE submission_id=? AND result='correct'").get(sid).c, 2);
  assert.equal((await ch(ses[0])).status, 200); assert.equal((await ch(ses[1])).status, 409); // limit of 2 reached
  assert.equal((await pub("POST", `/exams/${id}/edit-start`, {}, tok)).status, 200);
  const r2 = await pub("POST", `/exams/${id}/submit`, { answers: answersOf(KEY1), confirmed: true, idempotency_key: "sc2-" + "b".repeat(20) }, tok); assert.equal(r2.body.submission.series_id, ses[0]); // manual choice is kept on re-save
  assert.equal(r2.body.submission.set_source, "manual");
});

test("master key -> other sets: keyless import of the other papers, then set-keys; publish gate follows", async () => {
  const id = (await A("POST", "/exams", { name: "Master", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", verification_mode: "auto" })).body.id;
  const sh = (await A("POST", `/exams/${id}/shifts`, { name: "S" })).body.id;
  const m1 = (await A("POST", `/shifts/${sh}/series`, { code: "M1", symbol: "★" })).body.id, m2 = (await A("POST", `/shifts/${sh}/series`, { code: "M2", symbol: "☆" })).body.id;
  assert.equal((await A("POST", `/series/${m1}/import`, { format: "csv", data: csv("M1", KEY1, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).status, 200);
  const paper2 = "qno,series_code,question,option_a,option_b,option_c,option_d\n" + [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((q, i) => `${i + 1},M2,"Q${q} text of M1",d${q},c${q},b${q},a${q}`).join("\n"); // same questions, reversed options, other order
  assert.equal((await A("POST", `/series/${m2}/import`, { format: "csv", data: paper2, commit: true })).status, 422); // normal import still demands keys + subjects
  const ok = await A("POST", `/series/${m2}/import`, { format: "csv", data: paper2, commit: true, keyless: true }); assert.equal(ok.status, 200);
  assert.ok((await A("GET", `/exams/${id}/validate`)).body.errors.some((x) => /answer key missing/.test(x)));
  const items = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1].map((q, i) => ({ qno: i + 1, correct: ({ A: "D", B: "C", C: "B", D: "A" })[KEY1[q - 1]] })); // option order reversed => letter flips
  const subj = db.raw.prepare("SELECT id FROM omr_subjects WHERE exam_id=? AND name='Rajasthan GK'").get(id).id, rs = db.raw.prepare("SELECT id FROM omr_subjects WHERE exam_id=? AND name='Reasoning'").get(id).id;
  assert.equal((await A("POST", `/series/${m2}/set-keys`, { items: [{ qno: 1, correct: "Z" }] })).status, 400);
  assert.equal((await A("POST", `/series/${m2}/set-keys`, { items: [{ qno: 1, correct: "A", subject_id: 99999 }] })).status, 400);
  const sk = await A("POST", `/series/${m2}/set-keys`, { items: items.map((x, i) => ({ ...x, subject_id: [10, 9, 8, 7, 6, 5, 4, 3, 2, 1][i] <= 5 ? subj : rs })), source: "master M1" });
  assert.equal(sk.status, 200); assert.equal(sk.body.updated, 10);
  const v = (await A("GET", `/exams/${id}/validate`)).body; assert.deepEqual(v.errors, []);
  assert.equal(JSON.parse(db.raw.prepare("SELECT key_string k FROM omr_series WHERE id=?").get(m2).k).length, 10);
  assert.equal((await A("GET", `/series/${m2}/questions`)).body.versions[0].source, "master M1");
});

test("live data + category/gender ranks", async () => {
  TEST_IP = "7.7.7.3";
  const { id, ses } = await threeSets("Live");
  const mk = async (n, cat, gen, ans) => { const tok = (await pub("POST", `/exams/${id}/verify`, vbody(n))).body.token; db.raw.prepare("UPDATE omr_verifications SET category=?,gender=?,father_name='F' WHERE exam_id=? AND app_last4=?").run(cat, gen, id, String(n).slice(-4)); await pub("POST", `/exams/${id}/submit`, { answers: ans, confirmed: true, idempotency_key: "lv" + n + "x".repeat(20) }, tok); return tok; };
  const t1 = await mk(9401, "OBC", "MALE", answersOf(KEY2)), t2 = await mk(9402, "OBC", "FEMALE", { ...answersOf(KEY2), 1: "A" }), t3 = await mk(9403, "SC", "MALE", { 1: "D" });
  const live = (await pub("GET", `/exams/${id}/live`)).body; assert.equal(live.sheets, 3); assert.equal(live.signed_in, 3); assert.equal(live.gender.male, 2); assert.equal(live.gender.female, 1);
  assert.deepEqual(live.categories.map((x) => [x.name, x.n]), [["OBC", 2], ["SC", 1]]); assert.equal(live.shifts.length, 2); assert.equal(live.shifts[0].n + live.shifts[1].n, 3);
  assert.ok(!JSON.stringify(live).includes("hash"));
  const r2 = (await pub("GET", `/exams/${id}/result`, undefined, t2)).body.ranks;
  assert.deepEqual([r2.overall.rank, r2.category.rank, r2.category.participants, r2.gender.rank, r2.gender.participants, r2.category_gender.rank, r2.category_gender.participants], [2, 2, 2, 1, 1, 1, 1]);
  const r3 = (await pub("GET", `/exams/${id}/result`, undefined, t3)).body.ranks; assert.deepEqual([r3.overall.rank, r3.category.rank, r3.gender.rank], [3, 1, 2]);
});

test("portal: DD-Mon-YYYY date format, trial shows the raw reply, 'HTTP 200' alone never verifies", async () => {
  TEST_IP = "7.7.7.4";
  const cfg = { portal_form_url: "https://portal.example/form", portal_captcha_url: "https://portal.example/captchaservlet", portal_submit_url: "https://portal.example/postdetailgetadmitcardservlet", portal_app_field: "applicationNo", portal_dob_field: "userDOB", portal_captcha_field: "txtCaptcha", portal_dob_format: "DD-Mon-YYYY", portal_extra_fields: '{"admitCardFor":"P","rect_id":"4537","candiFirstName":""}' };
  assert.equal((await A("POST", "/exams", { name: "Fmt", total_questions: 1, max_marks: 2, correct_marks: 2, negative: "0", verification_mode: "portal", settings: { ...cfg, portal_dob_format: "DD/XX/YYYY" } })).status, 400);
  const id = (await A("POST", "/exams", { name: "Rssb preset", total_questions: 1, max_marks: 2, correct_marks: 2, negative: "0", verification_mode: "portal", settings: cfg })).body.id; db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(id);
  const real = globalThis.fetch; let body = "";
  globalThis.fetch = async (url, init = {}) => { const u = String(url); if (!u.startsWith("https://portal.example")) return real(url, init);
    if (u.endsWith("/form")) return new Response("<html></html>", { headers: [["content-type", "text/html"], ["set-cookie", "BSSMSR=1; Path=/"]] });
    if (u.endsWith("/captchaservlet")) return new Response(Buffer.from("89504e470d0a1a0a00", "hex"), { headers: { "content-type": "image/png" } });
    body = String(init.body); return new Response("<html><div class=err>Invalid Captcha</div> hello</html>", { headers: { "content-type": "text/html" } }); };
  try {
    const cap = (await pub("POST", `/exams/${id}/captcha`, {})).body;
    // no success text and no readable name => refused even though the portal answered 200
    assert.equal((await pub("POST", `/exams/${id}/verify`, { application_no: "202653208551", dob: "2002-01-19", consent: true, captcha_id: cap.captcha_id, captcha_text: "665366" })).status, 422);
    assert.match(body, /userDOB=19-Jan-2002/); assert.match(body, /applicationNo=202653208551/); assert.match(body, /txtCaptcha=665366/); assert.match(body, /rect_id=4537/);
    const cap2 = (await pub("POST", `/exams/${id}/captcha`, {})).body;
    const trial = await A("POST", `/exams/${id}/portal-trial`, { application_no: "202653208551", dob: "2002-01-19", captcha_id: cap2.captcha_id, captcha_text: "1" });
    assert.equal(trial.status, 200); assert.equal(trial.body.accepted, false); assert.match(trial.body.text_preview, /Invalid Captcha hello/); assert.equal(trial.body.status, 200);
    assert.equal((await call("POST", `/api/admin/omr/exams/${id}/portal-trial`, { application_no: "x", dob: "2002-01-19" }, S1)).status, 401);
  } finally { globalThis.fetch = real; }
});

// ======================= phase 5: real RSSB reply parsing, shift from admit card, shift-first, sets pack, roll rule =======================
import { RSSB_PRESET } from "../worker/omr-presets.js";
const ADMIT_HTML = `<html><body><h3>Admit card</h3><table><tr><td>प्रोविजनल ई-प्रवेश पत्र &nbsp; राजस्थान कर्मचारी चयन बोर्ड, जयपुर</td></tr><tr><td>रोल नंबर:&nbsp; &nbsp; <b>1368024</b></td><td>आवेदन आई.डी :&nbsp; &nbsp;&nbsp; 202653208551</td></tr>
<tr><td>लिंग &nbsp;<b>MALE</b></td><td>जन्मतिथि &nbsp;19-Jan-2002</td></tr><tr><td>परीक्षा का नाम : समान पात्रता परीक्षा (सीनियर सैकण्डरी स्तर)-2026</td></tr>
<tr><td>परीक्षार्थी का नाम &nbsp;<b>RAM PRAKASH</b>&nbsp;</td><td>पिता/पति का नाम <b>OM PRAKASH</b></td></tr><tr><td>श्रेणी&nbsp;एवं क्षैतिज&nbsp;श्रेणी&nbsp; &nbsp; OBC</td><td>स्थायी पता &nbsp;SIYAGO KA BASS BUDKIYA District-JODHPUR</td></tr>
<tr><td>परीक्षा कार्यक्रम और परीक्षा केन्द्र</td></tr><tr><td>दिनांक 01-12-2026</td><td>समय 10:00 AM</td></tr></table></body></html>`;

test("the RSSB preset reads name, father, roll, gender, category, exam, date and time from the real admit-card text", async () => {
  TEST_IP = "6.6.6.1";
  assert.equal((await A("GET", "/preset/rssb")).body.preset.settings.portal_dob_format, "DD-Mon-YYYY");
  const id = (await A("POST", "/exams", { name: "Preset exam", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", ...RSSB_PRESET, settings: { ...RSSB_PRESET.settings, roll_sets: 12, roll_base: 1368016 } })).body.id; db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(id);
  const mo = (await A("POST", `/exams/${id}/shifts`, { name: "Evening", shift_date: "2026-12-01", start_time: "15:00" })).body.id, mm = (await A("POST", `/exams/${id}/shifts`, { name: "Morning", shift_date: "2026-12-01", start_time: "10:00" })).body.id;
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => { const u = String(url); if (!u.startsWith("https://recruitment.rajasthan.gov.in")) return real(url, init);
    if (u.endsWith("/captchaservlet")) return new Response(Buffer.from("89504e470d0a1a0a00", "hex"), { headers: { "content-type": "image/png" } });
    if (init.method === "GET") return new Response("<html><input type=hidden name=csrf value=z>Get Admit Card Invalid Captcha</html>", { headers: [["content-type", "text/html"], ["set-cookie", "AlteonP=1; Path=/"]] });
    const f = new URLSearchParams(init.body); const good = f.get("txtCaptcha") === "665366" && f.get("userDOB") === "19-Jan-2002" && f.get("applicationNo") === "202653208551" && f.get("rect_id") === "4537";
    return new Response(good ? ADMIT_HTML : "<html>Get Admit Card <span>Invalid Captcha</span></html>", { headers: { "content-type": "text/html; charset=UTF-8" } }); };
  try {
    const cap = (await pub("POST", `/exams/${id}/captcha`, {})).body;
    const bad = await pub("POST", `/exams/${id}/verify`, { application_no: "202653208551", dob: "2002-01-19", consent: true, captcha_id: cap.captcha_id, captcha_text: "000000" }); assert.equal(bad.status, 422); // the form page again => refused
    const cap2 = (await pub("POST", `/exams/${id}/captcha`, {})).body;
    const ok = await pub("POST", `/exams/${id}/verify`, { application_no: "202653208551", dob: "2002-01-19", consent: true, captcha_id: cap2.captcha_id, captcha_text: "665366" }); assert.equal(ok.status, 201);
    assert.deepEqual([ok.body.card.name, ok.body.card.father_name, ok.body.card.gender, ok.body.card.category, ok.body.card.roll_no], ["RAM PRAKASH", "OM PRAKASH", "MALE", "OBC", "1368024"]);
    const row = db.raw.prepare("SELECT * FROM omr_verifications WHERE exam_id=?").get(id);
    assert.equal(row.exam_title, "समान पात्रता परीक्षा (सीनियर सैकण्डरी स्तर)-2026"); assert.deepEqual([row.admit_date, row.admit_time, row.roll_set_hint, row.shift_confirmed], ["2026-12-01", "10:00", 9, 0]);
    assert.equal(row.shift_id, mm); // 01-12-2026 10:00 => the morning shift, not the evening one
    const d = (await pub("GET", `/exams/${id}`, undefined, ok.body.token)).body;
    assert.deepEqual(d.shifts.map((x) => x.name), ["Morning", "Evening"]); // ordered by date + time, not by creation
    assert.deepEqual([d.verification.shift_id, d.verification.shift_confirmed, d.verification.from_admit_card, d.verification.roll_hint], [mm, false, true, 9]);
    const dtrial = (await A("GET", `/exams/${id}`)).body.shifts.map((x) => x.name); assert.deepEqual(dtrial, ["Morning", "Evening"]);
    // trial text preview is clean plain text
    const cap3 = (await pub("POST", `/exams/${id}/captcha`, {})).body;
    const tr = await A("POST", `/exams/${id}/portal-trial`, { application_no: "202653208551", dob: "2002-01-19", captcha_id: cap3.captcha_id, captcha_text: "665366" });
    assert.equal(tr.body.accepted, true); assert.ok(!tr.body.text_preview.includes("&nbsp;")); assert.match(tr.body.text_preview, /परीक्षार्थी का नाम RAM PRAKASH पिता\/पति का नाम OM PRAKASH/); assert.equal(tr.body.details.exam_date, "2026-12-01");
  } finally { globalThis.fetch = real; }
});

test("shift first: confirmed shift limits set detection; codes endpoint; sets ordered by number", async () => {
  TEST_IP = "6.6.6.2";
  const id = (await A("POST", "/exams", { name: "ShiftFirst", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", has_option_e: true, verification_mode: "auto", max_set_changes: 2 })).body.id;
  const shB = (await A("POST", `/exams/${id}/shifts`, { name: "Second", shift_date: "2026-12-01", start_time: "15:00" })).body.id, shA = (await A("POST", `/exams/${id}/shifts`, { name: "First", shift_date: "2026-12-01", start_time: "10:00" })).body.id;
  assert.equal((await A("POST", `/exams/${id}/shifts`, { name: "Bad", start_time: "25:99" })).status, 400);
  const mkSet = async (sh, code, label, keys) => { const se = (await A("POST", `/shifts/${sh}/series`, { code, symbol: label, set_label: label })).body.id; assert.equal((await A("POST", `/series/${se}/import`, { format: "csv", data: csv(code, keys, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), commit: true })).status, 200); return se; };
  const sA = await mkSet(shA, "D347", "Set 2", KEY1), sA1 = await mkSet(shA, "D347", "Set 10", KEY2), sB = await mkSet(shB, "601P", "Set 1", KEY1); // shift B holds the SAME key as shift A's first set
  assert.equal((await A("PUT", `/exams/${id}/status`, { status: "open" })).status, 200);
  const tok = (await pub("POST", `/exams/${id}/verify`, vbody(9500))).body.token;
  assert.equal((await pub("POST", `/exams/${id}/confirm-shift`, { shift_id: 99999 }, tok)).status, 404);
  assert.equal((await pub("POST", `/exams/${id}/confirm-shift`, { shift_id: shB }, tok)).status, 200); // student says: second shift
  const cs = (await pub("GET", `/exams/${id}/codes`, undefined, tok)).body.codes; assert.deepEqual(cs.map((x) => x.code).sort(), ["601P", "D347"]);
  const r = await pub("POST", `/exams/${id}/submit`, { answers: answersOf(KEY1), confirmed: true, idempotency_key: "sf1-" + "a".repeat(20) }, tok);
  assert.equal(r.body.submission.series_id, sB); // would have been shift A's set otherwise (identical key, earlier id)
  const sl = (await pub("GET", `/exams/${id}/shifts/${shA}/series`, undefined, tok)).body.series; assert.deepEqual(sl.map((x) => x.set_label), ["Set 2", "Set 10"]); // numeric, not alphabetical
  // changing the shift later is still possible through the set chooser
  assert.equal((await pub("POST", `/exams/${id}/change-set`, { series_id: sA }, tok)).status, 200);
});

test("sets pack: one shift per call, idempotent, validated; roll-number rule hint + stats", async () => {
  TEST_IP = "6.6.6.3";
  const id = (await A("POST", "/exams", { name: "Pack", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", verification_mode: "auto", settings: { roll_sets: 12, roll_base: 1368016 } })).body.id;
  const svg = "data:image/svg+xml;base64," + Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>').toString("base64");
  const shift = { name: "Shift 1", date: "2026-12-01", start_time: "10:00", code: "D347", sets: Array.from({ length: 12 }, (_, i) => ({ set: i + 1, symbol: i % 2 ? "▲" : "", symbol_img: i % 2 ? null : svg })) };
  const r1 = await A("POST", `/exams/${id}/import-pack`, { shift }); assert.equal(r1.status, 200); assert.deepEqual([r1.body.new_shift, r1.body.created, r1.body.skipped], [true, 12, 0]);
  const r2 = await A("POST", `/exams/${id}/import-pack`, { shift }); assert.deepEqual([r2.body.new_shift, r2.body.created, r2.body.skipped], [false, 0, 12]); // idempotent
  assert.equal((await A("POST", `/exams/${id}/import-pack`, { shift: { ...shift, code: "bad code" } })).status, 400);
  assert.equal((await A("POST", `/exams/${id}/import-pack`, { shift: { ...shift, name: "S2", sets: [{ set: 1, symbol_img: "data:text/html;base64,AAA" }] } })).status, 400);
  const sets = (await A("GET", `/exams/${id}`)).body.shifts[0].series; assert.equal(sets.length, 12); assert.ok(sets.every((x) => x.code === "D347")); assert.equal(sets[0].start_time === undefined, true);
  assert.equal((await A("GET", `/exams/${id}`)).body.shifts[0].start_time, "10:00");
  // roll rule: roll 1368024 with base 1368016 => set 9; check settings round-trip + stats endpoint
  assert.equal((await A("GET", `/exams/${id}`)).body.settings.roll_base, 1368016);
  assert.equal((await A("PUT", `/exams/${id}`, { settings: { roll_sets: 1 } })).status, 400);
  const st = (await A("GET", `/exams/${id}/roll-rule-stats`)).body; assert.deepEqual([st.compared, st.agree, st.percent], [0, 0, null]);
});

test("'Already a user' sign-in never creates an account and never needs a captcha", async () => {
  TEST_IP = "6.6.6.4";
  const { id } = await openExam("ReturnOnly", { max_submissions: 3 });
  assert.equal((await pub("POST", `/exams/${id}/verify`, { application_no: "RET-0001", dob: "1999-03-04", returning: true })).status, 404); // unknown student
  assert.equal(db.raw.prepare("SELECT COUNT(*) c FROM omr_verifications WHERE exam_id=?").get(id).c, 0);
  assert.equal((await pub("POST", `/exams/${id}/verify`, vbody(9600, { application_no: "RET-0001", name: "Returning One" }))).status, 201);
  const back = await pub("POST", `/exams/${id}/verify`, { application_no: "RET-0001", dob: "1999-03-04", returning: true }); assert.equal(back.status, 200); assert.equal(back.body.returning, true); assert.ok(back.body.token);
  assert.equal((await pub("POST", `/exams/${id}/verify`, { application_no: "RET-0001", dob: "1999-03-05", returning: true })).status, 403); // wrong DOB
});
