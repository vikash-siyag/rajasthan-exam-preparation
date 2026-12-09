# OMR Answer Matching & Result Prediction - Delivery & Test Report (review before production)

Nothing was deployed. Review, then follow DEPLOY.md > "Update 9".

## Changed files
Edited: `worker/index.js` (mount OMR router first; all old routes untouched), `admin/index.html` (1 hub tile), `wrangler.toml`, `.env.example`, `DEPLOY.md`, `README.md` (comments/docs only).
New: `database/migrations/008_omr_system.sql`, `database/rollback/008_omr_system_down.sql`, `worker/omr.js`, `worker/omr-student.js`, `worker/omr-admin.js`, `worker/omr-score.js`, `worker/omr-import.js`, `admin/omr.html`, `omr/index.html`, `assets/omr-export.js`, `assets/omr-key-template.csv`, `assets/omr-key-template.json`, `tests/*`.
Existing migrations/tables untouched. Existing `exams`/`audit_logs` tables are NOT reused (name clash) - all new tables are `omr_*`.

## Implemented (working, tested)
Exam CRUD with every marking rule configurable (total Q, max marks, +marks, negative as fraction like 1/3, unattempted marks, Option E marks, "penalty per blank beyond N" rule, qualification % and basis raw/normalized/final, visibility, tie policy, export options) - Shifts - Series (code + symbol) - CSV/JSON key import with dry-run validation (missing/duplicate qno, invalid answers, missing key, wrong series_code, missing/unknown subject, extra numbers) - key version history + audit - publish blocked until every series is complete - per-series question order/numbering (never shared) - bonus/cancelled/multi-answer questions - server-side scoring (E vs blank vs wrong distinct) - subject stats - one-time submission (DB UNIQUE on user, application hash, roll hash, idempotency key; atomic batch; retry/double-click safe) - draft autosave, paper confirmation gate - answer key never sent to students before/at entry - verification queue (hashed identifiers, admin re-types details, server compares hashes) - private proof upload - shift/series/overall leaderboards + ranks (shared or earliest-wins), masked names - normalization preview/apply/revert (raw preserved, audit) - chunked rescore - admin analysis, submissions search/export CSV, duplicate report, invalidate/restore, audit log - student result dashboard, answer comparison, real PDF + JPG download (no sensitive data) - mobile-first student UI.

## Tests run
* `node --test tests/omr-score.test.mjs tests/omr-api.test.mjs tests/omr-export.test.mjs` -> 38/38 pass (scoring rules, import validation, auth/roles, publish gate, upload magic-bytes, verification & duplicate blocking, series->key mapping, exact question order, no key leakage, idempotent submit incl. 6 parallel requests, DB constraints, ranks, normalization, rescore, visibility, closed exam, rate limit, PDF structure).
* Real Chromium (Playwright, 390x844 mobile) end-to-end against the real worker code: verify -> admin approve -> shift -> series -> preview image -> confirm -> answer entry -> review -> confirmation modal (button disabled until tick) -> double-click submit (exactly 1 record) -> result -> PDF + JPG downloads (PDF validated with poppler, JPG visually checked) -> comparison -> leaderboard; admin pages load, edit form, import validation errors, all tabs. No page errors.

## NOT verified / limitations (be aware)
* Tests ran on node:sqlite + a D1 shim and a fake R2, **not on real Cloudflare D1/R2/Workers**. Run the migration and a smoke test on a staging/preview database first.
* Only 10-question exams were exercised; the 150-question path uses the same code (json_each batch inserts) but was not run.
* Admin first-page extraction needs pdf.js from cdnjs in the admin's browser (fallback: upload preview image). Not exercised here (no internet in the test box).
* R2 is optional: without it use the **File links** button (Google Drive/https links) for paper, preview and admit card. Drive links must be shared as 'Anyone with the link'; admit-card links are visible to the admin only, but the link target's privacy is controlled by the student's Drive sharing.
* Identity verification is manual (no official RSSB API is used). Auto-approve mode exists but is unverified self-declaration.
* Admins can now delete a submission (student may resubmit) - this deliberately relaxes the one-submission rule, but only by explicit admin action with an audit-logged reason.
* Official verification method 3 is NOT an RSSB-site integration (CAPTCHA/terms). It works with an authorized API if one exists, else via admit-card proof + admin approval. The API call path is tested only with a mocked server.
* Admin page is desktop-first; wide tables scroll horizontally on phones. Rescore is chunked (10/request) for D1 per-request limits - the UI loops automatically.
* Not tested on real Android devices, under load, or with Hindi PDF fonts beyond the Hind web font.
* `wrangler deploy` replaces dashboard-only bindings: see the R2 warning in wrangler.toml.

## Update 9c additions
Same series code with different symbols + symbol image upload/paste - N submissions per student (default 3) with "Change answers" - Bubble/Question answer modes - no login page (application no. + DOB sessions, returning sign-in) - verification method 4 (portal captcha relay, configurable) with admin "Test portal captcha".
Tests: 51 automated (incl. mock portal, 3-attempt locking, parallel double-click, public sessions) + Chromium E2E of the whole no-login flow.
**Not verified:** method 4 against the real RSSB portal (no internet access here, endpoints unknown to me). The sessions-by-application-number design means DOB+application number are the only secret.

## Update 9d additions
Automatic set detection (best match over all sets), "Not your set? Choose your own" with limit, tabs to go back anytime, master key -> other sets (text matching in the browser, keyless import, set-keys API), live data modal, category/gender/overall/shift live ranks, result page redesigned (set card, marks breakdown, ranks, saves history), OMR-sheet style analysis + PDF/JPG, Share, RSSB preset + real-lookup Trial tool, name no longer blocks verification.
Tests: 58 automated (new: detection, set change, master mapping + matcher with shuffled Hindi papers, live data, ranks, portal trial) + Chromium E2E (no-login flow, auto set, set change, analysis downloads, admin matcher and RSSB preset).
**Not verified:** the real RSSB portal reply (the exact HTML/PDF of the admit card is unknown to me) - the Trial tool exists to configure success text and patterns; Cloudflare egress IPs may be blocked by the portal. Ranks are live, not batched every 4 hours; tie-break by date of birth is not possible because DOB is stored only as a hash.

## Update 9e additions
Real RSSB admit-card reply parsed (tested with your Trial text incl. &nbsp;) - shift read from admit-card date + time and confirmed before the answers - set search limited to the confirmed shift - systematic shift order (date, start time) - paper-code lookup + symbol grid sorted by set number - 36-symbol sets pack cut from your 3 official PDFs - one-call-per-shift pack import - optional roll-number set hint with accuracy check - New here / Already a user.
Tests: 62 automated + Chromium E2E (shift step, auto set, set change, analysis, sign-back-in, admin pack import + RSSB preset).
**Not verified:** exam date/time patterns on the real admit card (only the first half of the reply was visible to me); the roll-number rule beyond the one example you gave (centres may start rooms at different roll numbers); Cloudflare-to-portal reachability is intermittent (one of your trials failed to load the captcha, so a retry was added).
