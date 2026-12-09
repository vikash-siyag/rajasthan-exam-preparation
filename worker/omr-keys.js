// Key cache + automatic set detection.
// key_string = JSON array (index = qno-1) of accepted answers ("A", "A,B"), "*" = bonus (everyone), "#" = cancelled.
export async function refreshKeyString(DB, seriesId) {
  await DB.prepare("UPDATE omr_series SET key_string=(SELECT json_group_array(k) FROM (SELECT CASE status WHEN 'bonus' THEN '*' WHEN 'cancelled' THEN '#' ELSE COALESCE(correct,'') END AS k FROM omr_questions WHERE series_id=? ORDER BY qno)) WHERE id=?").bind(seriesId, seriesId).run();
}

// Which paper (shift + series) does this OMR answer list belong to? Every set of the same paper has the same questions in a different
// order, so only the student's own set gives a high number of correct answers. Returns candidates sorted best-first.
export const setNoOf = (label) => { const m = String(label || "").match(/\d+/); return m ? Number(m[0]) : null; };
export async function detectSets(DB, examId, answers, total, shiftId = null, hintSet = null) {
  const rows = (await DB.prepare("SELECT s.id,s.shift_id,COALESCE(s.display_code,s.code) AS code,s.symbol,s.symbol_img,s.set_label,s.key_string,h.name shift_name FROM omr_series s JOIN omr_shifts h ON h.id=s.shift_id WHERE s.exam_id=? AND s.is_active=1 AND h.is_active=1 AND s.key_string IS NOT NULL" + (shiftId ? " AND s.shift_id=?" : "")).bind(...(shiftId ? [examId, shiftId] : [examId])).all()).results;
  const out = [];
  for (const r of rows) {
    let key; try { key = JSON.parse(r.key_string); } catch { continue; }
    if (!Array.isArray(key) || key.length !== total || key.some((k) => k === "")) continue; // incomplete key: not a candidate
    let match = 0, wrong = 0;
    for (const q in answers) {
      const k = key[Number(q) - 1]; if (k === undefined || k === "#" || k === "*") continue;
      if (answers[q] === "E") continue;
      if (k.split(",").includes(answers[q])) match++; else wrong++;
    }
    out.push({ series_id: r.id, shift_id: r.shift_id, shift_name: r.shift_name, code: r.code, symbol: r.symbol, symbol_img: r.symbol_img, set_label: r.set_label, matches: match, wrong });
  }
  out.sort((a, b) => b.matches - a.matches || a.wrong - b.wrong);
  // roll-number hint only breaks near-ties (never overrides clear evidence)
  if (hintSet && out.length > 1 && setNoOf(out[0].set_label) !== hintSet) {
    const i = out.findIndex((c) => setNoOf(c.set_label) === hintSet && c.matches >= out[0].matches - 2);
    if (i > 0) out.unshift(out.splice(i, 1)[0]);
  }
  return out;
}
// Confident only when the best set clearly beats the runner-up and a believable share of answers match.
export function pickBest(c, answered) {
  if (!c.length) return null;
  const best = c[0], second = c[1] ? c[1].matches : 0;
  return { best, margin: best.matches - second, confident: answered >= 10 && best.matches >= Math.ceil(answered * 0.35) && best.matches - second >= Math.max(5, Math.ceil(answered * 0.1)) };
}
