import test from "node:test"; import assert from "node:assert/strict"; import { createRequire } from "node:module";
const { buildPDF } = createRequire(import.meta.url)("../assets/omr-export.js");
// 1x1 white JPEG
const JPG = Buffer.from("/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=", "base64");
test("PDF builder: valid structure, page count, xref offsets", () => {
  const pdf = Buffer.from(buildPDF([{ jpeg: JPG, w: 1, h: 1 }, { jpeg: JPG, w: 1, h: 2 }], "Result"));
  const t = pdf.toString("latin1");
  assert.ok(t.startsWith("%PDF-1.4")); assert.ok(t.trimEnd().endsWith("%%EOF")); assert.match(t, /\/Count 2/);
  const xr = Number(t.match(/startxref\n(\d+)/)[1]); assert.ok(t.slice(xr).startsWith("xref"));
  const offs = [...t.slice(xr).matchAll(/(\d{10}) 00000 n/g)].map((m) => Number(m[1]));
  offs.forEach((o, i) => assert.ok(t.slice(o).startsWith(`${i + 1} 0 obj`), "xref offset " + (i + 1)));
  assert.equal((t.match(/\/DCTDecode/g) || []).length, 2);
});
