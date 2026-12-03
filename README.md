# Rajasthan Exam Preparation

Hindi-first preparation portal for Rajasthan competitive examinations.

## Included in this starter
- Responsive public homepage
- Exam navigation: RPSC, RSSB, REET, CET, Patwar, LDC, Police and teaching exams
- SEO metadata, canonical URL and WebSite structured data
- Cloudflare Worker API health endpoint
- Cloudflare D1 starter schema
- Wrangler configuration template

## Preview
Open `index.html` in a browser.

## Deploy the website
1. Upload the contents of this folder to the GitHub repository `vikash-siyag/rajasthan-exam-preparation`.
2. In Cloudflare, create a Pages project connected to that repository.
3. Framework preset: None. Build command: leave empty. Build output directory: `/`.
4. Add your custom domain only after the Pages deployment succeeds.

## Backend setup (separate next step)
1. Create a Cloudflare D1 database.
2. Run `database/schema.sql` against it.
3. Add the D1 binding in `wrangler.toml`.
4. Deploy `worker/index.js` as a Worker.

## Security
This is a foundation, not a production-ready paid course platform. Authentication, admin authorization, secure file access, payment verification, rate limits, backups and privacy/legal pages must be implemented and tested before accepting users or payments. Never put API keys or tokens in frontend files or commit them to Git.

## Update 30 Nov 2026
Added: student register/login, server-scored quiz engine (/quiz/), admin Quiz Manager (/admin/quiz.html) with CSV/XLSX import, leaderboard, products/coupons/Razorpay webhook API, security headers, robots.txt, PWA, legal pages. See DEPLOY.md.

## Update 9 - OMR Answer Matching & Result Prediction
Admin: `/admin/omr.html` - Student: `/omr/`. Exams, shifts, paper series (code + symbol + first-page preview), CSV/JSON answer keys, configurable marking (incl. fractional negative, Option E, blank rules), server-side scoring, one-time locked submission, subject analysis, ranks, normalization, PDF/JPG export, audit log. See DEPLOY.md > Update 9.
