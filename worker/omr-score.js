// Pure scoring engine for OMR exams. No I/O. Every rule comes from the exam row configured in the Admin Panel.
const r4 = (x) => Math.round((x + Number.EPSILON) * 1e4) / 1e4;
export const round4 = r4;

// "1/3" | "0.25" | "-" -> { num, den }
export function parseFraction(input) {
  const s = String(input ?? "").trim();
  if (s === "") return { num: 0, den: 1 };
  const m = s.match(/^(\d+(?:\.\d+)?)\s*(?:\/\s*(\d+(?:\.\d+)?))?$/);
  if (!m) return null;
  const num = Number(m[1]), den = m[2] === undefined ? 1 : Number(m[2]);
  if (!(den > 0) || !Number.isFinite(num)) return null;
  return { num, den };
}

export function parseSpecialRules(raw) {
  if (!raw) return { blank_threshold: null, blank_penalty: 0, count_e_as_blank: false };
  let o = raw;
  if (typeof raw === "string") { try { o = JSON.parse(raw); } catch { o = {}; } }
  const t = Number(o.blank_threshold);
  return {
    blank_threshold: Number.isFinite(t) && o.blank_threshold !== null && o.blank_threshold !== "" ? Math.max(0, Math.floor(t)) : null,
    blank_penalty: Math.max(0, Number(o.blank_penalty) || 0),
    count_e_as_blank: !!o.count_e_as_blank,
  };
}

export function validAnswer(a, hasE) {
  if (a === null || a === undefined || a === "") return true;
  return ["A", "B", "C", "D"].includes(a) || (hasE && a === "E");
}

/**
 * exam:      row of omr_exams
 * questions: [{ qno, correct, status, marks, neg_marks, subject_id }]
 * answers:   { [qno]: "A"|"B"|"C"|"D"|"E"|null }
 * Option E handling: E selected !== blank !== A-D.
 *  - blank: unattempted_marks (default 0, never negative unless admin sets it)
 *  - E:     e_marks (separate admin rule)
 *  - wrong: negative marking (per-question override or exam default)
 */
export function scoreSubmission(exam, questions, answers) {
  const negDefault = exam.negative_num / exam.negative_den;
  const rules = parseSpecialRules(exam.special_rules);
  const per = [];
  const subj = new Map();
  let correct = 0, wrong = 0, blank = 0, eCount = 0, pos = 0, neg = 0, max = 0;
  const bump = (sid, f) => { let s = subj.get(sid); if (!s) { s = { subject_id: sid, total: 0, attempted: 0, correct: 0, wrong: 0, blank: 0, e_count: 0, marks: 0, max_marks: 0 }; subj.set(sid, s); } f(s); };
  const add = (a) => { if (a > 0) pos += a; else if (a < 0) neg += -a; };

  for (const q of questions) {
    const qMarks = q.marks ?? exam.correct_marks;
    const qNeg = q.neg_marks ?? negDefault;
    const sel = answers[q.qno] || null;
    let result, m = 0;
    if (q.status === "cancelled") { result = "cancelled"; }
    else {
      max += qMarks;
      if (q.status === "bonus") { result = "bonus"; m = qMarks; }
      else if (!sel) { result = "blank"; m = exam.unattempted_marks; blank++; }
      else if (sel === "E" && exam.has_option_e) { result = "e"; m = exam.e_marks; eCount++; }
      else if (String(q.correct || "").split(",").map((x) => x.trim()).includes(sel)) { result = "correct"; m = qMarks; correct++; }
      else { result = "wrong"; m = -qNeg; wrong++; }
      add(m);
    }
    per.push({ qno: q.qno, selected: sel, result, marks: r4(m) });
    if (q.status !== "cancelled" && q.subject_id != null) {
      bump(q.subject_id, (s) => {
        s.total++; s.max_marks += qMarks; s.marks += m;
        if (result === "correct") { s.correct++; s.attempted++; }
        else if (result === "wrong") { s.wrong++; s.attempted++; }
        else if (result === "blank") s.blank++;
        else if (result === "e") s.e_count++;
        else if (result === "bonus") { s.correct++; s.attempted++; }
      });
    }
  }

  // Examination-specific rule: penalty for leaving more than N questions unattempted.
  let specialPenalty = 0;
  if (rules.blank_threshold !== null && rules.blank_penalty > 0) {
    const left = blank + (rules.count_e_as_blank ? eCount : 0);
    const over = Math.max(0, left - rules.blank_threshold);
    specialPenalty = over * rules.blank_penalty;
    neg += specialPenalty;
  }
  const raw = r4(pos - neg);
  return {
    total: questions.length, correct, wrong, blank, e_count: eCount,
    positive: r4(pos), negative: r4(neg), special_penalty: r4(specialPenalty), raw, max: r4(max),
    per, subjects: [...subj.values()].map((s) => ({ ...s, marks: r4(s.marks), max_marks: r4(s.max_marks) })),
  };
}

// Final score, percentage and qualification from raw/normalized. Raw and normalized are kept separate.
export function finalize(exam, raw, normalized, max) {
  const hasNorm = normalized !== null && normalized !== undefined;
  const final = hasNorm ? normalized : raw;
  const basis = exam.qualify_basis === "raw" ? raw : exam.qualify_basis === "normalized" ? (hasNorm ? normalized : raw) : final;
  const percentage = max > 0 ? r4((basis / max) * 100) : 0;
  return { final: r4(final), percentage, qualified: percentage >= exam.qualify_percent ? 1 : 0 };
}

export function normalizedFrom(raw, multiplier, adjustment) { return r4(raw * multiplier + adjustment); }

// Reference ranking (the server ranks in SQL; this is used by tests as an oracle).
export function assignRanks(rows, policy = "shared") {
  const s = [...rows].sort((a, b) => b.score - a.score || (policy === "earliest" ? String(a.at).localeCompare(String(b.at)) : 0));
  return s.map((r, i) => ({ ...r, rank: policy === "earliest" ? i + 1 : 1 + s.filter((x) => x.score > r.score).length }));
}
