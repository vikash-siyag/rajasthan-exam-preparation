# Deploy steps (Hindi/English)
1. Upload everything in this zip to GitHub repo `vikash-siyag/rajasthan-exam-preparation` (replace existing files). Pages auto-deploys the website + `functions/`.
2. Deploy the Worker (API) from the repo root:  `npx wrangler deploy`  (uses wrangler.toml; D1 binding already set).
3. Database: migration `database/migrations/001_platform.sql` is ALREADY applied to rajasthan-exam-db. Do not run it again.
4. Payments (optional, later): `npx wrangler secret put RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`. In Razorpay dashboard set webhook URL `https://rajasthan-exam-preparation-api.vsiyag2.workers.dev/api/payments/webhook`, event `payment.captured`.
5. Admin: login at /admin/ then open "Quiz Manager" (/admin/quiz.html).
6. Backup: `npx wrangler d1 export rajasthan-exam-db --remote --output backup.sql` (weekly).
## Not built yet
R2 file uploads (enable R2 in dashboard first; materials use https links for now), rich-text editor/scheduling, SEO manager UI, certificates, referrals, Hindi/English toggle, dark mode, payment checkout UI.

## Update 2 (new design + Testbook-style quiz)
- DB: `database/migrations/002_bookmarks.sql` is ALREADY applied. Do not run again.
- You MUST redeploy the Worker again (`npx wrangler deploy`) - new endpoints: categories, library, bookmarks, quiz picker.
- Old `assets/styles.css` / `assets/app.js` are no longer used by the home page (kept for /posts/ and /post/).

## Update 3 (course tree + exam-app style test engine)
- DB: `database/migrations/003_courses.sql` is ALREADY applied. Do not run again.
- Redeploy Worker: `npx wrangler deploy` (new endpoints: /api/public/tree, /api/public/quizzes/:id, /api/student/library, /api/admin/nodes, quiz settings).
- Admin -> /admin/quiz.html -> "Courses" tab: build Group > Exam > Course > Subject > Chapter, set thumbnail, description, price, validity.
- Put Tests (Quizzes tab -> Settings -> Folder), PDFs (Materials tab -> Folder) and Posts (post editor category) inside folders.

## Update 5 (profile, chapter reader, posts manager, coupons, file-based tests)
- DB: `database/migrations/004_post_order.sql` is ALREADY applied. Do not run again.
- Redeploy Worker: `npx wrangler deploy` (new: /api/student/profile, /api/student/password, /api/payments/coupon-check, /api/admin/quizzes/:id/import, /api/admin/coupons list/toggle/delete, posts/:id/meta).
- Admin: /admin/posts.html (Posts Manager), /admin/quiz.html -> Quizzes (file se test), Coupons tab.
- Image upload buttons need R2 enabled + FILES binding (see earlier notes). Without R2 they show an error; paste an https image URL instead.

## Update 6 (Quiz vs Test format, question editing)
- DB: `database/migrations/005_quiz_mode.sql` is ALREADY applied. Do not run again.
- Redeploy Worker: `npx wrangler deploy` (new: /api/quiz/check, /api/admin/sections, mode setting).
- Admin -> Quizzes -> Settings -> Format: "Test" (result baad me) or "Quiz" (option chunte hi sahi/galat + explanation).
- Admin -> Questions: Section filter + Edit; Edit also available (✏️) inside "Questions चुनें".

## Update 7 (paid/free tests & series, lock/unlock content, per-question timer, time-based ranking, question stats, HTML post import, students manager)
- DB: `database/migrations/006_lock_timer_rank.sql` is ALREADY applied. Do not run again.
- Redeploy Worker: `npx wrangler deploy`. Pages deploys from GitHub automatically.
- Admin -> Quizzes -> Settings: Price (0 = free), per-question seconds. Admin -> Courses: kind "series" = Test Series; "Content" button = lock/unlock each test, PDF, post.
- Admin -> Students: add / edit / deactivate / delete students, reset password, give or remove course/test access.
- Admin -> Posts Manager: "HTML file import", "Clean structure", Free/Locked chapter checkbox.

## Update 8 (guest play, sections manager, monthly subscription, EN/HI toggle, new admin dashboard)
- DB: `database/migrations/007_guest_sections_subscription.sql` is ALREADY applied. Do not run again.
- Redeploy Worker: `npx wrangler deploy`. Upload all files to GitHub (Pages auto-deploys).
- Subscription: Razorpay Dashboard -> enable Subscriptions. Admin -> Quiz Manager -> Subscription: set price (creates a monthly plan). In Razorpay Webhooks also select: subscription.activated, subscription.charged, subscription.cancelled, subscription.halted, subscription.completed.
- Admin home (/admin/) is now a dashboard. Old post screen is kept as /admin/legacy-posts.html (backup, can be deleted).

## Update 9 - OMR Answer Matching & Result Prediction (review first, then deploy)

**New files:** `database/migrations/008_omr_system.sql`, `database/rollback/008_omr_system_down.sql`, `worker/omr.js`, `worker/omr-student.js`, `worker/omr-admin.js`, `worker/omr-score.js`, `worker/omr-import.js`, `admin/omr.html`, `omr/index.html`, `assets/omr-export.js`, `assets/omr-key-template.csv|json`, `tests/*`.
**Edited (small):** `worker/index.js` (mounts the OMR router *before* the old router; every other route is untouched), `admin/index.html` (one hub tile), `wrangler.toml`/`.env.example` (comments only).
Existing tables/migrations are NOT modified; the OMR system only adds `omr_*` tables.

### 0. Back up first
```
npx wrangler d1 export rajasthan-exam-db --remote --output=backup-before-omr.sql
```
### 1. Migration (run ONCE - never re-run 001-007)
```
npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/008_omr_system.sql
```
Rollback (deletes only OMR data): `npx wrangler d1 execute rajasthan-exam-db --remote --file=database/rollback/008_omr_system_down.sql`
### 2. Secret (mandatory)
```
npx wrangler secret put OMR_HASH_SECRET      # 16+ random characters; keep it safe, never change it later
```
### 3. Files: Google Drive links (no R2 needed) or R2
**Without R2:** on each series click **File links** and paste the Google Drive share link of the question-paper PDF and of an IMAGE of page 1 (Drive > Share > *Anyone with the link* > Viewer). Links are converted automatically; only https links are accepted. Students can also paste a link to their admit card. 
**With R2 (optional):** create the bucket and bind it as `FILES` (see `wrangler.toml`); upload buttons then appear and admit cards are stored privately.
### 4. Deploy
Worker: `npx wrangler deploy`   -   Pages: push to GitHub (auto-deploys). 
### 5. Admin setup (no code editing)
1. `/admin/omr.html` > **New exam** (questions, marks, negative e.g. `1/3`, Option E rules, qualification %, visibility ...).
2. Add **Shifts**, then **Series** (code + symbol) inside each shift.
3. Per series: **Upload PDF** (page 1 is auto-extracted as the preview) or **Preview image**; **Import key** (CSV/JSON, template links inside) - validate, then import.
4. **Validate** shows problems; **Publish (open)** is refused until every series has a complete, mapped key.
5. Approve students in **Verification Queue**; after the official result use **Normalization**; use **Rescore all** after any key/scheme change.
Student page: `https://rajasthan-exam-preparation.pages.dev/omr/`
### 6. Tests (Node 22+)
```
node --test tests/omr-score.test.mjs tests/omr-api.test.mjs tests/omr-export.test.mjs
```
### Notes
* Identity: self-declared details + admin review against the admit card. No RSSB site/CAPTCHA is touched. Raw application number/DOB are never stored (HMAC hashes + last 4 digits only).
* One submission per student is enforced by DB UNIQUE constraints (user, application hash, roll hash, idempotency key) + atomic batch.
* All ranks/qualification are labelled *predicted / unofficial*.

### Update 9b - extra options (migration 009)
Run once after 008 (already applied on your production D1 by the assistant): `npx wrangler d1 execute rajasthan-exam-db --remote --file=database/migrations/009_omr_options.sql` (rollback: `database/rollback/009_omr_options_down.sql`).
Optional secret (only for method 3 with an authorized API): `npx wrangler secret put OMR_VERIFY_API_KEY` (sent as `Authorization: Bearer ...`).
* **Delete submission** (Submissions tab > Delete): student can submit again; or "+ remove verification" so they must verify again. Reason required, audit logged.
* **Shift / series**: Archive/Restore (hidden from new students, existing results stay) or Delete (if submissions exist you are asked to confirm deleting them too).
* **Home page**: Edit exam > "Show this exam on the website home page" (+ optional title).
* **Login**: the website login token (`rep_student`) is reused by /omr/. "Remember me" = 90-day session, not ticked = 1 day, old clients = 7 days.
* **Verification method** (Edit exam): 1 Admin reviews (admit card optional) - 2 Auto-approve (self-declared) - 3 Official admit-card check: students are sent to your official admit-card link; with an *authorized* verification API URL the server checks automatically (request: JSON `{application_no, dob, roll_no}`; success = HTTP 200 and, if set, a JSON field equal to a value); without API the student must attach the downloaded admit card and you approve. The RSSB site itself (CAPTCHA) is never scraped.

### Update 9c - no-login student flow, 3 submissions, symbols, portal verification (migration 010)
Run once after 009 (already applied on your production D1 by the assistant): `database/migrations/010_omr_symbols_attempts_portal.sql` (rollback: `database/rollback/010_omr_symbols_attempts_portal_down.sql`).
* **No login page:** `/omr/` asks only Application No. + Date of birth (+ captcha in method 4). A session token is created for the student (stored on their phone). Returning students enter the same details again. Anyone who knows a student's application number + DOB can open that student's OMR page - same trust level as other OMR-check sites.
* **Submissions per student:** Edit exam > "Submissions allowed per student" (default 3; 1 = old single final submission). Students tap "Change answers"; each save re-scores; the last one locks. Retries/double-clicks never consume an extra attempt. History is in `omr_attempts`.
* **Answer entry:** students can switch between *Bubbles* (OMR style, 5 questions per screen) and *Questions* (question text + options; shown only when your key file has question text).
* **Same series code, different symbols:** allowed (e.g. 601P ◁ and 601P ▶). Symbol = typed/pasted text and/or an uploaded or pasted image (SVG/PNG/JPG up to ~45 KB, stored in the database, scripts in SVG are rejected).
* **Verification method 4 - Official portal captcha relay:** Edit exam > method 4 and fill the portal URLs/field names (copy them from your browser: F12 > Network). The student types the portal's captcha in your page; the server forwards their own details and reads the admit card (name, father, roll, gender, category, exam). It never solves captchas. Use **Test portal captcha** after saving. You are responsible for the portal's terms of use; this connector has been tested only against a mock portal - test it live before announcing.

### Update 9d - automatic set detection, master key -> all sets, live data, RSSB portal preset (migration 011)
Run once after 010 (already applied on your production D1 by the assistant): `database/migrations/011_omr_autodetect_live.sql` (rollback: `database/rollback/011_omr_autodetect_live_down.sql`).
* **Students no longer pick shift/set first.** They verify, enter bubbles, press Save; the server compares their answers with every set's key and picks the best match (shift + series). The result shows "Your set - Set 09 + code/symbol image" and **Not your set? Choose your own (3 of 3 left)** (admin setting "re-choose limit"). Tabs *Answers / My set / Result* work at any time. Detection is only as good as your keys: every series must have a complete key.
* **Master key -> other sets (admin, per shift):** 1) import the master set with question text + options + answers; 2) import each other set with question text + options only, ticking *"This paper has NO answers yet"*; 3) on each other set press **Fill key from master** (or *Fill ALL other sets of this shift*). Questions are matched by question text + option text (order may differ), the correct option TEXT decides the new letter, subject/topic are copied. Review the yellow (low-confidence) rows. The matching runs in your browser.
* **Live data** (OMR sheets checked, students signed in, by shift / category / male-female) is public and cached 5 minutes. Ranks (overall, category, gender, category+gender, shift) are live.
* **Set label** ("Set 09") per series is shown to students next to the code image/symbol (use the symbol image upload for the printed paper-code picture).
* **RSSB admit-card portal (method 4):** Edit exam > method 4 > **Fill RSSB admit-card preset** (URL `recruitment.rajasthan.gov.in/postdetailgetadmitcardservlet`, fields applicationNo / userDOB / txtCaptcha, date format DD-Mon-YYYY, captcha `/captchaservlet`) - change `rect_id` to your exam's number, Save, then run **Trial: real lookup with my own details**. The Trial shows exactly what the portal returned; use it to set **Success text** (a phrase only a real admit card contains) and the patterns that read name / father / roll / gender / category / exam. Without a success text a lookup is accepted only when a name could be read. IMPORTANT: government portals often block foreign/cloud IP addresses - if the Trial cannot reach the portal, that is the likely reason.

### Update 9e - shift first, admit-card shift, symbols pack, roll hint (migration 012)
Run once after 011 (already applied on your production D1 by the assistant): `database/migrations/012_omr_shift_first.sql` (rollback: `database/rollback/012_omr_shift_first_down.sql`).
* **RSSB preset (tested on your real reply):** Edit exam > method 4 > *Fill RSSB admit-card preset*. It now includes the success text (`परीक्षार्थी का नाम`) and patterns that read roll no., name, father's name, gender, category, exam name and the exam date/time. The portal's `&nbsp;` and tags are removed before matching. `rect_id` 4537 = CET Senior Secondary 2026 - change it for another recruitment. Run the Trial once: if `exam_date` / `exam_time` stay empty, the patterns for those two fields need adjusting to your admit card's wording (the rest is already confirmed).
* **Shift is confirmed BEFORE the answers.** The shift is taken from the admit-card date + time (shift *start time* must be filled in each shift), the student confirms it ("Yes, this is my shift") or picks another one, and the set is then searched only inside that shift. Shifts are always listed in date + time order (Shift 1, 2, 3 ...), not in creation order.
* **Paper code + symbol:** students can type the paper code printed on the booklet (e.g. 601P) and tap the matching symbol; sets are shown in set-number order with the symbol pictures.
* **Sets pack:** `assets/rssb-cet-2026-sets-pack.json` has the 36 symbol pictures (Shift 1 D347, Shift 2 601P, Shift 3 56Z) cut from the official lists you uploaded, with date and start time. Admin > exam > *Import sets pack (JSON)*. Shifts are matched by NAME ("Shift 1", "Shift 2", "Shift 3"); existing sets with the same code + set number are skipped. If you already typed these sets by hand, archive/delete those first, otherwise duplicates appear. Shifts 4-6: make a pack the same way (same JSON format) or add them by hand.
* **Roll-number hint (optional):** Edit exam > *Roll-number rule*: enter sets per shift (12) and calibrate with one known student (roll 1368024 = Set 9). The site then SUGGESTS a set from the roll number (also used only to break near-ties in detection). *Check rule accuracy* compares the rule with real results; room offsets can differ between centres, so trust it only if the accuracy is high.
* **New here / Already a user:** returning students sign in with application number + date of birth only (no captcha, no portal call).
