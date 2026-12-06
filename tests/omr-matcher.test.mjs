import test from "node:test"; import assert from "node:assert/strict"; import fs from "node:fs";
// The master->sets matcher lives in the admin page (runs in the browser). Extract and test the real code.
const html = fs.readFileSync(new URL("../admin/omr.html", import.meta.url), "utf8");
const src = html.slice(html.indexOf("const nz="), html.indexOf("async function loadQs"));
const { matchSets } = new Function(src + "; return { matchSets };")();
const words = ["राजस्थान", "जयपुर", "अजमेर", "नदी", "चंबल", "किला", "भारत", "संविधान", "अनुच्छेद", "राष्ट्रपति", "विज्ञान", "जल", "वायु", "तापमान", "गणित", "त्रिभुज"];
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const pick = (n) => Array.from({ length: n }, () => words[Math.floor(rnd() * words.length)]).join(" ");
test("matcher derives the right answer letter for shuffled questions AND shuffled options (Hindi text)", () => {
  const N = 120, master = Array.from({ length: N }, (_, i) => { const o = [0, 1, 2, 3].map((k) => `${pick(3)} ${i}-${k}`); return { qno: i + 1, question_text: `${i + 1}. ${pick(6)} प्रश्न-${i}?`, opt_a: o[0], opt_b: o[1], opt_c: o[2], opt_d: o[3], correct: "ABCD"[i % 4], subject_id: i % 3 }; });
  const order = master.map((_, i) => i).sort(() => rnd() - 0.5), target = []; const expect = {};
  order.forEach((mi, pos) => { const m = master[mi], opts = [m.opt_a, m.opt_b, m.opt_c, m.opt_d], perm = [0, 1, 2, 3].sort(() => rnd() - 0.5); const shown = perm.map((k) => opts[k]); // shown[j] = master option perm[j]
    target.push({ qno: pos + 1, question_text: `${pos + 1}. ` + m.question_text.replace(/^\d+\.\s*/, "") + " ", opt_a: shown[0], opt_b: shown[1], opt_c: shown[2], opt_d: shown[3] });
    expect[pos + 1] = "ABCD"[perm.indexOf("ABCD".indexOf(m.correct))]; });
  const res = matchSets(master, target);
  assert.equal(res.filter((r) => r.status === "ok").length, N);
  for (const r of res) assert.equal(r.correct, expect[r.tq.qno], "Q" + r.tq.qno);
  assert.ok(res.every((r) => r.mq.subject_id === master[order[r.tq.qno - 1]].subject_id)); // subject mapping follows the match
});
test("matcher flags a question that does not exist in the master", () => {
  const master = [{ qno: 1, question_text: "भारत की राजधानी क्या है", opt_a: "दिल्ली", opt_b: "मुंबई", opt_c: "जयपुर", opt_d: "पटना", correct: "A" }];
  const res = matchSets(master, [{ qno: 1, question_text: "बिल्कुल अलग सवाल xyz", opt_a: "1", opt_b: "2", opt_c: "3", opt_d: "4" }]);
  assert.notEqual(res[0].status, "ok");
});
