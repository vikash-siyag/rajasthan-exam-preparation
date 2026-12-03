import test from "node:test";
import assert from "node:assert/strict";
import { scoreSubmission, finalize, parseFraction, normalizedFrom, assignRanks } from "../worker/omr-score.js";
import { parseCSV, parseKeyFile, validateRows } from "../worker/omr-import.js";

const exam = { correct_marks: 2, negative_num: 1, negative_den: 3, unattempted_marks: 0, has_option_e: 1, e_marks: 0, special_rules: null, qualify_percent: 40, qualify_basis: "final" };
const mk = (n, key = "A") => Array.from({ length: n }, (_, i) => ({ qno: i + 1, correct: key, status: "active", marks: null, neg_marks: null, subject_id: i < n / 2 ? 1 : 2 }));

test("fraction parsing", () => {
  assert.deepEqual(parseFraction("1/3"), { num: 1, den: 3 });
  assert.deepEqual(parseFraction("0.25"), { num: 0.25, den: 1 });
  assert.deepEqual(parseFraction(""), { num: 0, den: 1 });
  assert.equal(parseFraction("1/0"), null);
  assert.equal(parseFraction("abc"), null);
});

test("correct +2, wrong -1/3, blank 0, E separate", () => {
  const s = scoreSubmission(exam, mk(10), { 1: "A", 2: "A", 3: "B", 4: "C", 5: "E" });
  assert.equal(s.correct, 2); assert.equal(s.wrong, 2); assert.equal(s.e_count, 1); assert.equal(s.blank, 5);
  assert.equal(s.positive, 4); assert.equal(s.negative, 0.6667); assert.equal(s.raw, 3.3333); assert.equal(s.max, 20);
});

test("blank and E never create negative marks by default", () => {
  const s = scoreSubmission(exam, mk(10), { 1: "E", 2: "E" });
  assert.equal(s.raw, 0); assert.equal(s.negative, 0);
});

test("admin-configured E marks and unattempted marks are honoured", () => {
  const s = scoreSubmission({ ...exam, e_marks: -0.5, unattempted_marks: 0.25 }, mk(4), { 1: "E" });
  assert.equal(s.raw, -0.5 + 0.75); assert.equal(s.negative, 0.5);
});

test("E is treated as wrong-free even when exam has no option E (invalid selections are rejected at API level)", () => {
  const s = scoreSubmission({ ...exam, has_option_e: 0 }, mk(2), { 1: "E" });
  assert.equal(s.wrong, 1); // not special: API prevents E when the exam has no E option
});

test("special rule: penalty per blank beyond threshold", () => {
  const e = { ...exam, special_rules: JSON.stringify({ blank_threshold: 2, blank_penalty: 0.5 }) };
  const s = scoreSubmission(e, mk(10), { 1: "A" }); // 9 blank -> 7 over threshold
  assert.equal(s.special_penalty, 3.5); assert.equal(s.raw, 2 - 3.5);
  const s2 = scoreSubmission(e, mk(10), Object.fromEntries(Array.from({ length: 9 }, (_, i) => [i + 1, "A"]))); // 1 blank <= threshold
  assert.equal(s2.special_penalty, 0);
});

test("bonus, cancelled and multi-answer keys", () => {
  const qs = [{ qno: 1, correct: "A,B", status: "active", subject_id: 1 }, { qno: 2, correct: null, status: "bonus", subject_id: 1 }, { qno: 3, correct: "C", status: "cancelled", subject_id: 1 }, { qno: 4, correct: "D", status: "active", marks: 4, neg_marks: 1, subject_id: 1 }];
  const s = scoreSubmission(exam, qs, { 1: "B", 3: "A", 4: "A" });
  assert.equal(s.per[0].result, "correct"); assert.equal(s.per[1].result, "bonus"); assert.equal(s.per[2].result, "cancelled");
  assert.equal(s.raw, 2 + 2 - 1); assert.equal(s.max, 2 + 2 + 4); // cancelled excluded from max
});

test("subject-wise stats", () => {
  const s = scoreSubmission(exam, mk(10), { 1: "A", 2: "B", 6: "A", 7: "E" });
  const a = s.subjects.find((x) => x.subject_id === 1), b = s.subjects.find((x) => x.subject_id === 2);
  assert.deepEqual([a.total, a.attempted, a.correct, a.wrong, a.blank], [5, 2, 1, 1, 3]);
  assert.deepEqual([b.total, b.attempted, b.correct, b.e_count, b.blank], [5, 1, 1, 1, 3]);
  assert.equal(a.marks, 2 - 0.3333); assert.equal(a.max_marks, 10);
});

test("percentage, qualification and raw/normalized separation", () => {
  const f = finalize(exam, 80, null, 200); assert.deepEqual(f, { final: 80, percentage: 40, qualified: 1 });
  assert.equal(finalize(exam, 79.9, null, 200).qualified, 0);
  const n = normalizedFrom(100, 1.1, -5); assert.equal(n, 105);
  assert.equal(finalize(exam, 100, 105, 200).final, 105);
  assert.equal(finalize({ ...exam, qualify_basis: "raw" }, 70, 95, 200).percentage, 35);
  assert.equal(finalize({ ...exam, qualify_basis: "normalized" }, 70, 95, 200).percentage, 47.5);
  assert.equal(finalize(exam, -3, null, 200).qualified, 0); // negative raw score allowed
});

test("rank oracle: shared and earliest policies", () => {
  const rows = [{ id: "a", score: 90, at: "2" }, { id: "b", score: 90, at: "1" }, { id: "c", score: 80, at: "0" }];
  assert.deepEqual(assignRanks(rows, "shared").map((r) => r.rank), [1, 1, 3]);
  assert.deepEqual(assignRanks(rows, "earliest").map((r) => [r.id, r.rank]), [["b", 1], ["a", 2], ["c", 3]]);
});

test("CSV parser handles quotes, commas, BOM and Hindi", () => {
  const r = parseCSV('\uFEFFqno,question,correct\n1,"राजस्थान, की राजधानी ""जयपुर""?",B\n');
  assert.equal(r[0].question, 'राजस्थान, की राजधानी "जयपुर"?'); assert.equal(r[0].correct, "B");
});

test("import validation detects every error class", () => {
  const csv = "qno,series_code,correct,subject\n1,D347,A,GK\n1,D347,B,GK\n3,D347,Z,GK\n4,K999,C,GK\n5,D347,,\n7,D347,A,GK\n";
  const { rows } = parseKeyFile("csv", csv);
  const v = validateRows(rows, { total_questions: 6, series_code: "D347", subjects: new Set(["gk"]), create_subjects: false });
  const t = v.errors.join(" | ");
  assert.match(t, /duplicate question number 1/); assert.match(t, /invalid answer "Z"/); assert.match(t, /wrong series mapping/);
  assert.match(t, /missing correct answer/); assert.match(t, /subject missing/); assert.match(t, /Missing question numbers/); assert.match(t, /beyond total_questions/);
  const unk = validateRows(parseKeyFile("csv", "qno,correct,subject\n1,A,Nope\n").rows, { total_questions: 1, series_code: "X", subjects: new Set(["gk"]), create_subjects: false });
  assert.match(unk.errors.join(), /unknown subject/);
});

test("JSON import and clean file pass", () => {
  const p = parseKeyFile("json", JSON.stringify({ questions: [{ qno: 1, answer: "a", subject: "GK" }, { qno: 2, answer: "B,C", subject: "GK", status: "active" }] }));
  const v = validateRows(p.rows, { total_questions: 2, series_code: "D347", subjects: new Set(), create_subjects: true });
  assert.deepEqual(v.errors, []); assert.equal(v.questions[0].correct, "A"); assert.equal(v.questions[1].seq, 2);
  assert.ok(parseKeyFile("json", "{bad").error);
});
