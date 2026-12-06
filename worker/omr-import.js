// Answer-key / question import (CSV or JSON) + validation. Pure functions.
export const COLUMNS = ["qno", "seq", "series_code", "question", "option_a", "option_b", "option_c", "option_d", "option_e", "correct", "subject", "topic", "status", "marks", "neg_marks"];

export function parseCSV(text) {
  const rows = []; let row = [], f = "", q = false, i = 0; const s = String(text).replace(/^\uFEFF/, "");
  while (i < s.length) {
    const c = s[i];
    if (q) { if (c === '"') { if (s[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(f); f = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && s[i + 1] === "\n") i++; row.push(f); f = ""; if (row.some((x) => x.trim() !== "")) rows.push(row); row = []; }
    else f += c;
    i++;
  }
  row.push(f); if (row.some((x) => x.trim() !== "")) rows.push(row);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase().replace(/\s+/g, "_"));
  return rows.slice(1).map((r) => { const o = {}; head.forEach((h, k) => { o[h] = (r[k] ?? "").trim(); }); return o; });
}

const ALIASES = { question_no: "qno", q_no: "qno", number: "qno", answer: "correct", correct_answer: "correct", key: "correct", correct_option: "correct", a: "option_a", b: "option_b", c: "option_c", d: "option_d", e: "option_e", series: "series_code", sequence: "seq", question_text: "question", negative: "neg_marks", negative_marks: "neg_marks" };
const norm = (o) => { const r = {}; for (const k in o) r[ALIASES[k.toLowerCase()] || k.toLowerCase()] = o[k]; return r; };

export function parseKeyFile(format, data) {
  if (format === "json") {
    let j; try { j = typeof data === "string" ? JSON.parse(data) : data; } catch { return { error: "Invalid JSON file" }; }
    const arr = Array.isArray(j) ? j : Array.isArray(j?.questions) ? j.questions : null;
    if (!arr) return { error: "JSON must be an array or { \"questions\": [...] }" };
    return { rows: arr.map((x) => norm(x || {})) };
  }
  if (format === "csv") return { rows: parseCSV(data).map(norm) };
  return { error: "format must be csv or json" };
}

/**
 * Validates parsed rows against exam + series. Returns { errors, warnings, questions } - nothing is saved here.
 * ctx: { total_questions, series_code, subjects:Set(lowercased names), create_subjects }
 */
export function validateRows(rows, ctx) {
  const errors = [], warnings = [], out = [], seenQ = new Map(), seenSeq = new Map();
  const add = (line, msg) => errors.push(line ? `Row ${line}: ${msg}` : msg);
  if (rows.length > 500) return { errors: ["Too many rows (max 500)"], warnings, questions: [] };
  rows.forEach((r, idx) => {
    const line = idx + 2;
    const qno = Number(r.qno);
    if (!Number.isInteger(qno) || qno < 1) { add(line, `invalid question number "${r.qno ?? ""}"`); return; }
    if (seenQ.has(qno)) add(line, `duplicate question number ${qno} (first at row ${seenQ.get(qno)})`); else seenQ.set(qno, line);
    if (r.series_code && String(r.series_code).trim().toUpperCase() !== String(ctx.series_code).toUpperCase()) add(line, `series_code "${r.series_code}" does not match the selected series "${ctx.series_code}" (wrong series mapping)`);
    const status = String(r.status || "active").trim().toLowerCase();
    if (!["active", "bonus", "cancelled"].includes(status)) add(line, `invalid status "${r.status}"`);
    let correct = String(r.correct || "").toUpperCase().replace(/\s+/g, "");
    if (status === "active" && ctx.keyless && !correct) { /* paper without key: filled later from the master key */ }
    else if (status === "active") {
      if (!correct) add(line, `Q${qno}: missing correct answer`);
      else if (!correct.split(",").every((x) => ["A", "B", "C", "D"].includes(x))) add(line, `Q${qno}: invalid answer "${r.correct}" (use A, B, C, D or A,B for multiple accepted)`);
    } else if (correct && !correct.split(",").every((x) => ["A", "B", "C", "D"].includes(x))) add(line, `Q${qno}: invalid answer "${r.correct}"`);
    const seq = r.seq === undefined || r.seq === "" ? qno : Number(r.seq);
    if (!Number.isInteger(seq) || seq < 1) add(line, `invalid sequence "${r.seq}"`);
    else if (seenSeq.has(seq)) add(line, `duplicate sequence ${seq} (first at row ${seenSeq.get(seq)})`); else seenSeq.set(seq, line);
    const subject = String(r.subject || "").trim();
    if (!subject) { if (!ctx.keyless) add(line, `Q${qno}: subject missing`); }
    else if (!ctx.create_subjects && !ctx.subjects.has(subject.toLowerCase())) add(line, `Q${qno}: unknown subject "${subject}"`);
    const num = (v, label) => { if (v === undefined || v === "" || v === null) return null; const n = Number(v); if (!Number.isFinite(n) || n < 0) { add(line, `${label} must be a non-negative number`); return null; } return n; };
    const marks = num(r.marks, "marks"), neg = num(r.neg_marks, "neg_marks");
    out.push({ qno, seq, question_text: r.question || null, opt_a: r.option_a || null, opt_b: r.option_b || null, opt_c: r.option_c || null, opt_d: r.option_d || null, opt_e: r.option_e || null, correct: correct || null, subject, topic: String(r.topic || "").trim() || null, status, marks, neg_marks: neg });
  });
  const missing = [];
  for (let n = 1; n <= ctx.total_questions; n++) if (!seenQ.has(n)) missing.push(n);
  if (missing.length) errors.push(`Missing question numbers (${missing.length}): ${missing.slice(0, 30).join(", ")}${missing.length > 30 ? " ..." : ""}`);
  const extra = [...seenQ.keys()].filter((n) => n > ctx.total_questions);
  if (extra.length) errors.push(`Question numbers beyond total_questions (${ctx.total_questions}): ${extra.slice(0, 20).join(", ")}`);
  if (!out.some((q) => q.question_text)) warnings.push("No question text in file - students will see an OMR-style answer grid only (this is fine).");
  return { errors, warnings, questions: out };
}

export function templateCSV() {
  return COLUMNS.join(",") + "\n" +
    '1,1,D347,"Sample question text (optional)",Option A,Option B,Option C,Option D,,B,Rajasthan GK,History,active,,\n' +
    "2,2,D347,,,,,,,C,Indian Polity,,active,,\n" +
    "3,3,D347,,,,,,,A,General Science,,bonus,,\n";
}
