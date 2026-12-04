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

async function call(method, path, body, token, raw) {
  const init = { method, headers: { Origin: SITE, ...(token ? { Authorization: "Bearer " + token } : {}) } };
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
  assert.equal((await call("GET", "/api/omr/exams")).status, 401);
  assert.equal((await call("GET", "/api/omr/exams", undefined, GUEST)).status, 403);
  assert.equal((await call("GET", "/api/health")).body.ok, true); // existing routes untouched
  assert.equal((await call("GET", "/api/omr/exams", undefined, S1, undefined)).status, 200);
});

test("exam creation validates and stores configurable marking rules", async () => {
  assert.equal((await A("POST", "/exams", { name: "" })).status, 400);
  assert.equal((await A("POST", "/exams", { name: "X", negative: "1/0" })).status, 400);
  assert.equal((await A("POST", "/exams", { name: "X", qualify_percent: 120 })).status, 400);
  const r = await A("POST", "/exams", { name: "RSSB Test 2026", exam_date: "2026-12-01", total_questions: 10, max_marks: 20, correct_marks: 2, negative: "1/3", unattempted_marks: 0, has_option_e: true, e_marks: 0, qualify_percent: 40, duration_minutes: 180, result_visibility: "full" });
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
  assert.equal((await A("POST", `/shifts/${sh1}/series`, { code: "D347" })).status, 409);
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
  assert.equal((await S(S1, "GET", `/exams/${exam}/sheet`)).status, 409); // not confirmed yet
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

test("rate limiting on verification attempts", async () => {
  const e2 = (await A("POST", "/exams", { name: "RL", total_questions: 1, max_marks: 1 })).body.id;
  db.raw.prepare("UPDATE omr_exams SET status='open' WHERE id=?").run(e2);
  let last; for (let i = 0; i < 8; i++) last = await S(S3, "POST", `/exams/${e2}/verify`, { application_no: "bad", dob: "x", name: "a" });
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
