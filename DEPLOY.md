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
