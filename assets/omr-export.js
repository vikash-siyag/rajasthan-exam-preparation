/* Real PDF + JPG result export for OMR results. No libraries: canvas draws the branded card (Hindi/English safe),
   a tiny PDF writer embeds the JPEG page images. Works offline in the browser; buildPDF() is also unit-tested in Node. */
(function (root) {
  "use strict";
  var SITE = "Rajasthan Exam Preparation", URLTXT = "https://rajasthan-exam-preparation.pages.dev";

  function enc(s) { var o = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 255; return o; }
  function concat(parts) { var n = 0, i; for (i = 0; i < parts.length; i++) n += parts[i].length; var out = new Uint8Array(n), p = 0; for (i = 0; i < parts.length; i++) { out.set(parts[i], p); p += parts[i].length; } return out; }

  // pages: [{ jpeg: Uint8Array, w: px, h: px }]  -> Uint8Array(PDF). Page width 595.28pt (A4), height scales with the image.
  function buildPDF(pages, title) {
    var W = 595.28, objs = [], N = pages.length;
    var kids = []; for (var i = 0; i < N; i++) kids.push((3 + i * 3) + " 0 R");
    objs[1] = enc("<< /Type /Catalog /Pages 2 0 R >>");
    objs[2] = enc("<< /Type /Pages /Kids [" + kids.join(" ") + "] /Count " + N + " >>");
    for (var k = 0; k < N; k++) {
      var pg = pages[k], H = Math.round(W * pg.h / pg.w * 100) / 100, base = 3 + k * 3;
      objs[base] = enc("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + W + " " + H + "] /Resources << /XObject << /Im" + k + " " + (base + 2) + " 0 R >> >> /Contents " + (base + 1) + " 0 R >>");
      var c = "q " + W + " 0 0 " + H + " 0 0 cm /Im" + k + " Do Q";
      objs[base + 1] = enc("<< /Length " + c.length + " >>\nstream\n" + c + "\nendstream");
      objs[base + 2] = concat([enc("<< /Type /XObject /Subtype /Image /Width " + pg.w + " /Height " + pg.h + " /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length " + pg.jpeg.length + " >>\nstream\n"), pg.jpeg, enc("\nendstream")]);
    }
    var infoId = objs.length;
    objs[infoId] = enc("<< /Title (" + String(title || SITE).replace(/[^\x20-\x7e]/g, "").replace(/[()\\]/g, "") + ") /Producer (" + SITE + ") >>");
    var out = [enc("%PDF-1.4\n%\xE2\xE3\xCF\xD3\n")], offs = [], pos = out[0].length;
    for (var j = 1; j < objs.length; j++) { offs[j] = pos; var head = enc(j + " 0 obj\n"), tail = enc("\nendobj\n"); out.push(head, objs[j], tail); pos += head.length + objs[j].length + tail.length; }
    var x = "xref\n0 " + objs.length + "\n0000000000 65535 f \n";
    for (var m = 1; m < objs.length; m++) x += ("0000000000" + offs[m]).slice(-10) + " 00000 n \n";
    x += "trailer\n<< /Size " + objs.length + " /Root 1 0 R /Info " + infoId + " 0 R >>\nstartxref\n" + pos + "\n%%EOF";
    out.push(enc(x));
    return concat(out);
  }

  function dataURLtoBytes(u) { var b = atob(u.split(",")[1]), a = new Uint8Array(b.length); for (var i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; }
  function fmt(n, d) { return n === null || n === undefined ? "-" : (Math.round(n * Math.pow(10, d == null ? 2 : d)) / Math.pow(10, d == null ? 2 : d)).toString(); }

  // data: the /api/omr/exams/:id/result payload.
  async function renderCard(data) {
    if (root.document && root.document.fonts) { try { await Promise.all([root.document.fonts.load("600 30px Hind"), root.document.fonts.load("700 30px Rajdhani")]); } catch (e) {} }
    var S = data.summary, E = data.exam, W = 1080, pad = 48, y = 0;
    var cv = document.createElement("canvas"); cv.width = W; cv.height = 4200; var g = cv.getContext("2d");
    var INK = "#1C2541", MAR = "#8E2A3B", GOLD = "#C89B3C", SOFT = "#4A5378", LINE = "#D9CBA6", GOOD = "#3E7A4F", BAD = "#B4402B";
    g.fillStyle = "#FBF8F0"; g.fillRect(0, 0, W, cv.height);
    var F = function (w, s, f) { g.font = w + " " + s + "px " + (f || "Hind, 'Noto Sans Devanagari', system-ui, sans-serif"); };
    var T = function (t, x, yy, col, al) { g.fillStyle = col || INK; g.textAlign = al || "left"; g.fillText(String(t), x, yy); };
    function wrap(t, x, w, lh, col) { var words = String(t || "").split(/\s+/), line = ""; for (var i = 0; i < words.length; i++) { var test = line ? line + " " + words[i] : words[i]; if (g.measureText(test).width > w && line) { T(line, x, y, col); y += lh; line = words[i]; } else line = test; } if (line) { T(line, x, y, col); y += lh; } }
    function rule() { g.strokeStyle = LINE; g.lineWidth = 2; g.beginPath(); g.moveTo(pad, y); g.lineTo(W - pad, y); g.stroke(); y += 28; }
    function h2(t) { y += 14; F("700", 34, "Rajdhani, Hind, sans-serif"); T(t, pad, y, MAR); y += 14; rule(); }

    // header band
    g.fillStyle = MAR; g.fillRect(0, 0, W, 150); g.fillStyle = GOLD; g.fillRect(0, 150, W, 10);
    F("700", 44, "Rajdhani, Hind, sans-serif"); T(SITE, pad, 72, "#fff");
    F("400", 24); T(URLTXT.replace("https://", ""), pad, 112, "#E8DCC4");
    F("700", 24, "Rajdhani, Hind, sans-serif"); T("PREDICTED RESULT (UNOFFICIAL)", W - pad, 112, GOLD, "right");
    y = 215;
    F("700", 40, "Rajdhani, Hind, sans-serif"); wrap(E.name, pad, W - 2 * pad, 50, INK);
    F("400", 26);
    var rows = [["Shift", data.shift], ["Paper series", (data.series ? data.series.code : "-") + (data.series && data.series.symbol ? "  " + data.series.symbol : "")], ["Exam date", E.exam_date || "-"], ["Submission ID", data.submission_id], ["Submitted", String(data.submitted_at || "").replace("T", " ").slice(0, 16) + " UTC"]];
    if (data.student_name) rows.unshift(["Student", data.student_name]);
    var symImg = null;
    if (data.series && data.series.symbol_img) symImg = await new Promise(function (res) { var im = new Image(); im.onload = function () { res(im); }; im.onerror = function () { res(null); }; im.src = data.series.symbol_img; });
    y += 6;
    rows.forEach(function (r) { F("400", 25); T(r[0], pad, y, SOFT); F("600", 27); T(r[1], pad + 250, y, INK); if (r[0] === "Paper series" && symImg) g.drawImage(symImg, pad + 250 + g.measureText(r[1]).width + 14, y - 26, 30, 30); y += 42; });
    y += 8;

    // score highlight
    g.fillStyle = "#F6F1E4"; g.strokeStyle = LINE; g.lineWidth = 2; g.fillRect(pad, y, W - 2 * pad, 200); g.strokeRect(pad, y, W - 2 * pad, 200);
    F("400", 24); T("Final score", pad + 30, y + 46, SOFT);
    F("700", 92, "Rajdhani, Hind, sans-serif"); var sw = g.measureText(fmt(S.final_score)).width; T(fmt(S.final_score), pad + 30, y + 150, MAR);
    F("600", 32); T("/ " + fmt(S.max_marks), pad + 30 + sw + 14, y + 148, SOFT);
    F("400", 24); T("Percentage", W / 2 + 30, y + 46, SOFT); F("700", 56, "Rajdhani, Hind, sans-serif"); T(fmt(S.percentage) + "%", W / 2 + 30, y + 112, INK);
    var q = S.qualified; F("700", 30, "Rajdhani, Hind, sans-serif"); T(q ? "QUALIFIED (predicted)" : "NOT QUALIFIED (predicted)", W / 2 + 30, y + 152, q ? GOOD : BAD); F("400", 21); T("Cut-off " + S.qualify_percent + "% on " + S.qualify_basis + " score", W / 2 + 30, y + 182, SOFT);
    y += 240;

    h2("Score summary");
    var cells = [["Total questions", S.total_questions], ["Correct", S.correct], ["Incorrect", S.wrong], ["Unattempted", S.unattempted], ["Option E", S.option_e], ["Positive marks", fmt(S.positive_marks)], ["Negative marks", "-" + fmt(S.negative_marks)], ["Raw score", fmt(S.raw_score)], ["Normalization", S.normalization_applied ? (S.normalization_marks > 0 ? "+" : "") + fmt(S.normalization_marks) : "Not applied"], ["Normalized score", S.normalized_score === null ? "-" : fmt(S.normalized_score)]];
    var cw = (W - 2 * pad) / 2;
    for (var i = 0; i < cells.length; i += 2) { for (var c = 0; c < 2; c++) { var cell = cells[i + c]; if (!cell) continue; F("400", 24); T(cell[0], pad + c * cw, y, SOFT); F("700", 30, "Rajdhani, Hind, sans-serif"); T(cell[1], pad + c * cw + cw - 40, y, INK, "right"); } y += 46; }

    if (data.ranks) {
      h2("Predicted rank (unofficial)");
      F("600", 28); T("Shift rank: " + data.ranks.shift.rank + " of " + data.ranks.shift.participants, pad, y, INK); y += 44;
      T("Overall rank: " + data.ranks.overall.rank + " of " + data.ranks.overall.participants, pad, y, INK); y += 44;
    }
    if (data.subjects && data.subjects.length) {
      h2("Subject-wise performance");
      var cols = [pad, 470, 560, 650, 740, 830, W - pad], hd = ["Subject", "Qs", "Right", "Wrong", "Skip", "Marks"];
      F("700", 22, "Rajdhani, Hind, sans-serif"); hd.forEach(function (t, k) { T(t, k === 0 ? cols[0] : k === 5 ? W - pad : cols[k] + 60, y, SOFT, k === 0 ? "left" : "right"); }); y += 12; rule(); y -= 6;
      data.subjects.forEach(function (s) {
        F("600", 25); var nm = s.name; while (g.measureText(nm).width > 400 && nm.length > 4) nm = nm.slice(0, -2); if (nm !== s.name) nm += "…";
        T(nm, cols[0], y, INK); F("400", 25);
        [s.total, s.correct, s.wrong, s.blank + s.e_count].forEach(function (v, k) { T(v, cols[k + 1] + 60, y, INK, "right"); });
        T(fmt(s.marks) + "/" + fmt(s.max_marks), W - pad, y, INK, "right"); y += 30;
        F("400", 20); T("Accuracy " + s.accuracy + "%  ·  Correctness " + s.correctness_pct + "%", cols[0], y, SOFT); y += 40;
      });
    }
    y += 10; rule();
    F("400", 22); g.fillStyle = SOFT;
    wrap("This is a predicted/unofficial result calculated from the answers entered by the student. It is not an official RSSB result. Official marks and normalization are decided only by the Rajasthan Staff Selection Board.", pad, W - 2 * pad, 32, SOFT);
    if (data.export && data.export.footer) wrap(data.export.footer, pad, W - 2 * pad, 32, SOFT);
    y += 6; F("600", 22); T("Generated on " + new Date().toLocaleString("en-IN") + "  ·  " + URLTXT, pad, y, SOFT); y += 40;

    var out = document.createElement("canvas"); out.width = W; out.height = Math.ceil(y); var og = out.getContext("2d"); og.drawImage(cv, 0, 0, W, out.height, 0, 0, W, out.height);
    return out;
  }

  // OMR-sheet style analysis picture: student's bubbles + answer key (green right / red wrong / blue E or blank).
  async function renderAnalysis(data, answers) {
    if (root.document && root.document.fonts) { try { await Promise.all([root.document.fonts.load("600 24px Hind"), root.document.fonts.load("700 24px Rajdhani")]); } catch (e) {} }
    var A = answers.slice().sort(function (a, b) { return a.qno - b.qno; }), n = A.length, cols = 4, per = Math.ceil(n / cols), W = 1400, pad = 36, gap = 14, colW = (W - 2 * pad - (cols - 1) * gap) / cols, rowH = 40, top = 300;
    var opts = data.exam && data.exam.marking && data.exam.marking.has_option_e ? ["A", "B", "C", "D", "E"] : ["A", "B", "C", "D"];
    var cv = document.createElement("canvas"); cv.width = W; cv.height = top + per * rowH + 150; var g = cv.getContext("2d");
    var INK = "#1C2541", MAR = "#8E2A3B", GOLD = "#C89B3C", SOFT = "#4A5378", BL = "#1e3a8a", OKC = "#059669", BADC = "#dc2626", BLU = "#2563eb";
    g.fillStyle = "#FBF8F0"; g.fillRect(0, 0, W, cv.height);
    g.fillStyle = MAR; g.fillRect(0, 0, W, 120); g.fillStyle = GOLD; g.fillRect(0, 120, W, 8);
    g.textBaseline = "alphabetic"; g.fillStyle = "#fff"; g.font = "700 40px Rajdhani, Hind, sans-serif"; g.textAlign = "left"; g.fillText(SITE, pad, 60);
    g.font = "400 22px Hind, sans-serif"; g.fillStyle = "#E8DCC4"; g.fillText(URLTXT.replace("https://", ""), pad, 98);
    g.textAlign = "right"; g.fillStyle = GOLD; g.font = "700 24px Rajdhani, Hind, sans-serif"; g.fillText("OMR ANSWER ANALYSIS · PREDICTED (UNOFFICIAL)", W - pad, 98);
    var S = data.summary, sc = data.series || {}, y = 180;
    g.textAlign = "left"; g.fillStyle = INK; g.font = "700 34px Rajdhani, Hind, sans-serif"; g.fillText(String(data.exam.name).slice(0, 70), pad, y);
    g.font = "400 24px Hind, sans-serif"; g.fillStyle = SOFT; y += 40;
    g.fillText([data.student_name, data.shift, (sc.set_label ? sc.set_label + " · " : "") + "Series " + (sc.code || "") + (sc.symbol ? " " + sc.symbol : ""), "ID " + data.submission_id].filter(Boolean).join("   ·   "), pad, y);
    y += 44; g.font = "700 28px Rajdhani, Hind, sans-serif"; g.fillStyle = MAR;
    g.fillText("Raw marks " + (Math.round(S.raw_score * 10000) / 10000) + " / " + S.max_marks + "   ·   Correct " + S.correct + "   Wrong " + S.wrong + "   E " + S.option_e + "   Blank " + S.unattempted, pad, y);
    function dot(x, yy, r, fill, stroke, letter, tc) { g.beginPath(); g.arc(x, yy, r, 0, Math.PI * 2); if (fill) { g.fillStyle = fill; g.fill(); } if (stroke) { g.strokeStyle = stroke; g.lineWidth = 1.5; g.stroke(); } g.fillStyle = tc; g.font = "700 " + Math.round(r * 1.05) + "px Rajdhani, Hind, sans-serif"; g.textAlign = "center"; g.fillText(letter, x, yy + r * 0.38); }
    for (var c = 0; c < cols; c++) {
      var x0 = pad + c * (colW + gap), ty = top - 36;
      g.fillStyle = "#dbeafe"; g.fillRect(x0, ty, colW, 30); g.strokeStyle = "#93c5fd"; g.lineWidth = 1.5; g.strokeRect(x0, ty, colW, per * rowH + 30);
      g.fillStyle = BL; g.font = "700 15px Rajdhani, Hind, sans-serif"; g.textAlign = "left"; g.fillText("Q.No.", x0 + 8, ty + 21); g.textAlign = "center"; g.fillText("ANSWER", x0 + 150, ty + 21); g.textAlign = "right"; g.fillText("KEY", x0 + colW - 12, ty + 21);
      A.slice(c * per, (c + 1) * per).forEach(function (a, i) {
        var yy = top + i * rowH; if (i % 2) { g.fillStyle = "#eff6ff"; g.fillRect(x0 + 1, yy - 1, colW - 2, rowH); }
        g.fillStyle = INK; g.font = "700 20px Rajdhani, Hind, sans-serif"; g.textAlign = "right"; g.fillText(String(a.qno), x0 + 42, yy + 25);
        opts.forEach(function (o, k) { var on = a.selected === o; dot(x0 + 68 + k * 30, yy + 19, 11, on ? "#0f172a" : null, BL, o, on ? "#fff" : BL); });
        var col2 = a.result === "correct" ? OKC : a.result === "wrong" ? BADC : BLU; dot(x0 + colW - 24, yy + 19, 14, col2, null, a.correct || "–", "#fff");
      });
    }
    var fy = top + per * rowH + 50; g.textAlign = "left"; g.font = "600 20px Hind, sans-serif";
    g.fillStyle = OKC; g.fillText("● right", pad, fy); g.fillStyle = BADC; g.fillText("● wrong", pad + 120, fy); g.fillStyle = BLU; g.fillText("● E / blank", pad + 250, fy);
    g.fillStyle = SOFT; g.font = "400 20px Hind, sans-serif"; g.fillText("Predicted / unofficial analysis from the answers you entered. Not an official RSSB result.   Generated " + new Date().toLocaleString("en-IN"), pad, fy + 40);
    return cv;
  }

  function toJPEG(canvas) { return new Promise(function (res, rej) { canvas.toBlob(function (b) { b ? res(b) : rej(new Error("JPG export failed")); }, "image/jpeg", 0.92); }); }
  function toPDF(canvas, title) {
    var W = canvas.width, pageH = Math.floor(W * 1.4142), pages = [];
    for (var top = 0; top < canvas.height; top += pageH) {
      var h = Math.min(pageH, canvas.height - top), pc = document.createElement("canvas"); pc.width = W; pc.height = h;
      var pg = pc.getContext("2d"); pg.fillStyle = "#FBF8F0"; pg.fillRect(0, 0, W, h); pg.drawImage(canvas, 0, top, W, h, 0, 0, W, h);
      pages.push({ jpeg: dataURLtoBytes(pc.toDataURL("image/jpeg", 0.92)), w: W, h: h });
    }
    return new Blob([buildPDF(pages, title)], { type: "application/pdf" });
  }
  function save(blob, name) { var a = document.createElement("a"), u = URL.createObjectURL(blob); a.href = u; a.download = name; document.body.appendChild(a); a.click(); setTimeout(function () { URL.revokeObjectURL(u); a.remove(); }, 1500); }

  var api = { buildPDF: buildPDF, renderCard: renderCard, renderAnalysis: renderAnalysis, toJPEG: toJPEG, toPDF: toPDF, save: save };
  root.REPExport = api; if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof window !== "undefined" ? window : globalThis);
