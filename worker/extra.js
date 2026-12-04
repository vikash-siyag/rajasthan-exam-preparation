// Extra API: students, quiz engine (server-side scoring), admin quiz/import/stats, products & Razorpay.
const OWNED = /^\/api\/(files|admin\/(subscription|students|items|sections|posts\/\d+\/meta|post-meta|upload|nodes|questions|quizzes|import|exams|materials|stats|settings|audit|products|coupons|doubts)|public\/(subscription|posts\/[^\/]+|post-meta|tree|quizzes|categories|library|exams|leaderboard|materials|settings|products)|student|quiz|payments)(\/|$)/;
const SEC = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "strict-origin-when-cross-origin", "X-Frame-Options": "DENY" };
const OPTS = ["A", "B", "C", "D"];
const now = () => new Date().toISOString();
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

export async function handle(request, env, core, h) {
  const { response, readBody, getAdmin, hashPassword, verifyPassword, sha256, randomHex } = h;
  const url = new URL(request.url);
  const path = url.pathname, m = request.method;
  const ip = request.headers.get("CF-Connecting-IP") || "x";
  const secure = (res) => { const r = new Response(res.body, res); for (const k in SEC) r.headers.set(k, SEC[k]); return r; };
  const throttled = async (key) => (await env.DB.prepare("SELECT COUNT(*) c FROM login_attempts WHERE key=? AND created_at>?").bind(key, new Date(Date.now() - 15 * 60000).toISOString()).first()).c >= 5;
  const fail = (key) => env.DB.prepare("INSERT INTO login_attempts(key,created_at) VALUES(?,?)").bind(key, now()).run();

  // Rate-limit existing admin login, record failures
  if (path === "/api/admin/login" && m === "POST") {
    if (await throttled("a:" + ip)) return secure(response({ ok: false, error: "Too many attempts. Try again in 15 minutes." }, 429));
    const res = await core.fetch(request, env);
    if (res.status === 401) await fail("a:" + ip);
    return secure(res);
  }
  const owned = OWNED.test(path) || (path === "/api/admin/categories" && m === "POST");
  if (!owned) return secure(await core.fetch(request, env));
  if (request.headers.get("Origin") && request.headers.get("Origin") !== "https://rajasthan-exam-preparation.pages.dev") return secure(response({ ok: false, error: "Origin not allowed" }, 403));
  if (m === "OPTIONS") return secure(new Response(null, { status: 204, headers: response({}).headers }));

  const bearer = () => { const x = request.headers.get("Authorization") || ""; return x.startsWith("Bearer ") ? x.slice(7) : ""; };
  const getUser = async () => { const t = bearer(); if (!t || t.length > 200) return null; return env.DB.prepare("SELECT users.id,users.name,users.email,users.phone,users.role,users.is_guest FROM admin_sessions JOIN users ON users.id=admin_sessions.user_id WHERE admin_sessions.token_hash=? AND admin_sessions.expires_at>? AND users.is_active=1").bind(await sha256(t), now()).first(); };
  const audit = (a, action, entity, id) => env.DB.prepare("INSERT INTO audit_logs(actor_id,action,entity,entity_id) VALUES(?,?,?,?)").bind(a.id, action, entity, String(id ?? "")).run();
  const nowS = () => now().replace("T", " ").slice(0, 19);
  const paidOf = async (catId) => { let cur = catId, g = 0; while (cur && g++ < 8) { const c = await env.DB.prepare("SELECT id,name,parent_id,price_paise,validity_days FROM categories WHERE id=?").bind(cur).first(); if (!c) return null; if (c.price_paise > 0) return { id: c.id, name: c.name, price_paise: c.price_paise, validity_days: c.validity_days, product_id: (await env.DB.prepare("SELECT id FROM products WHERE category_id=? AND is_active=1").bind(c.id).first())?.id || null }; cur = c.parent_id; } return null; };
  const isSub = async (uid) => !!(uid && await env.DB.prepare("SELECT 1 x FROM subscriptions WHERE user_id=? AND status IN ('active','authenticated','pending','cancelled') AND current_end>?").bind(uid, nowS()).first());
  const entitledTo = async (uid, productId) => !!(uid && ((await isSub(uid)) || (productId && await env.DB.prepare("SELECT 1 x FROM entitlements WHERE user_id=? AND product_id=? AND (expires_at IS NULL OR expires_at>?)").bind(uid, productId, nowS()).first())));
  const courseLocked = async (catId, u) => { const p = await paidOf(catId); return p ? { ...p, locked: !(await entitledTo(u && u.id, p.product_id)) } : null; };
  const bad = (e, s = 400) => secure(response({ ok: false, error: e }, s));
  const ok = (d = {}, s = 200) => secure(response({ ok: true, ...d }, s));

  try {
    // ---------- PUBLIC ----------
    if (m === "GET" && path === "/api/public/exams") return ok({ exams: (await env.DB.prepare("SELECT id,name,slug FROM exams WHERE is_active=1 ORDER BY sort_order").all()).results });
    if (m === "GET" && path === "/api/public/post-meta") { const r = await env.DB.prepare("SELECT pm.featured_image,pm.canonical_url,pm.noindex FROM post_meta pm JOIN posts p ON p.id=pm.post_id WHERE p.slug=? AND p.status='published'").bind(String(url.searchParams.get("slug") || "")).first(); return ok({ meta: r || {} }); }
    const fm = path.match(/^\/api\/files\/((?:img|pdf)\/[a-f0-9]{16,64}\.(?:pdf|png|jpg|webp))$/);
    if (m === "GET" && fm) {
      if (!env.FILES) return bad("File storage not enabled", 503);
      const o = await env.FILES.get(fm[1]); if (!o) return bad("Not found", 404);
      const h2 = new Headers({ "Content-Type": o.httpMetadata?.contentType || "application/octet-stream", "Cache-Control": "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Access-Control-Allow-Origin": "*", "Cross-Origin-Resource-Policy": "cross-origin" });
      if (fm[1].startsWith("pdf/")) h2.set("Content-Disposition", "inline");
      return new Response(o.body, { headers: h2 });
    }
    if (m === "GET" && path === "/api/public/tree") {
      const sp = url.searchParams, kind = sp.get("kind"), pid = sp.get("parent") ? num(sp.get("parent")) : null, u = await getUser().catch(() => null), nowS = now().replace("T", " ").slice(0, 19);
      const seed = kind ? "kind=?" : "parent_id IS ?", bv = kind || pid;
      const kids = (await env.DB.prepare(`SELECT c.id,c.name,c.slug,c.kind,c.image_url,c.description,c.price_paise,c.validity_days,(SELECT id FROM products WHERE category_id=c.id AND is_active=1 LIMIT 1) product_id FROM categories c WHERE c.${seed} AND c.is_active=1 ORDER BY c.sort_order,c.name`).bind(bv).all()).results;
      const cnt = (await env.DB.prepare(`WITH RECURSIVE d(root,id) AS (SELECT id,id FROM categories WHERE ${seed} AND is_active=1 UNION ALL SELECT d.root,c.id FROM categories c JOIN d ON c.parent_id=d.id WHERE c.is_active=1) SELECT root,SUM((SELECT COUNT(*) FROM quizzes z WHERE z.category_id=d.id AND z.status='published')) tests,SUM((SELECT COUNT(*) FROM study_materials s WHERE s.category_id=d.id AND s.status='published')) materials,SUM((SELECT COUNT(*) FROM posts p WHERE p.category_id=d.id AND p.status='published')) notes FROM d GROUP BY root`).bind(bv).all()).results;
      let node = null, paidInfo = null, crumbs = [], locked = false, quizzes = [], materials = [], posts = [];
      if (pid && !kind) {
        node = await env.DB.prepare("SELECT id,name,slug,kind,image_url,description,price_paise,validity_days,parent_id,(SELECT id FROM products WHERE category_id=categories.id AND is_active=1 LIMIT 1) product_id FROM categories WHERE id=? AND is_active=1").bind(pid).first();
        if (!node) return bad("Not found", 404);
        const chain = [node]; let cur = node.parent_id, g = 0;
        while (cur && g++ < 8) { const p = await env.DB.prepare("SELECT id,name,parent_id,price_paise,validity_days FROM categories WHERE id=?").bind(cur).first(); if (!p) break; chain.push(p); cur = p.parent_id; }
        crumbs = chain.slice(1).reverse().map((x) => ({ id: x.id, name: x.name }));
        const paid = chain.find((x) => x.price_paise > 0); if (paid) paidInfo = { id: paid.id, name: paid.name, price_paise: paid.price_paise, validity_days: paid.validity_days, product_id: (await env.DB.prepare("SELECT id FROM products WHERE category_id=? AND is_active=1").bind(paid.id).first())?.id || null };
        if (paid) locked = !(u && ((await isSub(u.id)) || await env.DB.prepare("SELECT 1 x FROM entitlements e JOIN products p ON p.id=e.product_id WHERE e.user_id=? AND p.category_id=? AND (e.expires_at IS NULL OR e.expires_at>?)").bind(u.id, paid.id, nowS).first()));
        quizzes = (await env.DB.prepare("SELECT q.id,q.title,q.mode,q.duration_minutes,q.total_marks,q.negative_marks,q.is_free,(SELECT COUNT(*) FROM quiz_questions x WHERE x.quiz_id=q.id) question_count FROM quizzes q WHERE q.category_id=? AND q.status='published' ORDER BY q.id").bind(pid).all()).results.map((q) => ({ ...q, locked: locked && !q.is_free }));
        materials = (await env.DB.prepare("SELECT id,title,kind,is_free,file_url FROM study_materials WHERE category_id=? AND status='published' ORDER BY id").bind(pid).all()).results.map((x) => ({ ...x, locked: locked && !x.is_free, file_url: locked && !x.is_free ? null : x.file_url }));
        posts = (await env.DB.prepare("SELECT title,slug,excerpt,published_at,is_free FROM posts WHERE category_id=? AND status='published' ORDER BY sort_order,id LIMIT 300").bind(pid).all()).results.map((x) => ({ ...x, locked: locked && !x.is_free }));
      }
      return ok({ node, paid: paidInfo, crumbs, locked, children: kids.map((k) => ({ ...k, ...(cnt.find((c) => c.root === k.id) || { tests: 0, materials: 0, notes: 0 }) })), quizzes, materials, posts });
    }
    if (m === "GET" && path === "/api/public/subscription") { const kv = Object.fromEntries((await env.DB.prepare("SELECT key,value FROM site_settings WHERE key LIKE 'sub_%'").all()).results.map((r) => [r.key, r.value])); return ok({ enabled: kv.sub_enabled === "1" && !!kv.sub_plan_id, price_paise: num(kv.sub_price_paise), name: kv.sub_name || "Premium" }); }
    const ps = path.match(/^\/api\/public\/posts\/([^\/]+)$/);
    if (m === "GET" && ps) {
      const p = await env.DB.prepare("SELECT title,slug,is_free,category_id FROM posts WHERE slug=? AND status='published'").bind(decodeURIComponent(ps[1])).first();
      if (p && !p.is_free && p.category_id) { const u0 = await getUser().catch(() => null); const c = await courseLocked(p.category_id, u0); if (c && c.locked) return ok({ post: { title: p.title, slug: p.slug, category_id: p.category_id, locked: true, body: "" } }); }
      return secure(await core.fetch(request, env));
    }
    const qi = path.match(/^\/api\/public\/quizzes\/(\d+)$/);
    if (m === "GET" && qi) {
      const q = await env.DB.prepare("SELECT id,title,mode,question_seconds,duration_minutes,total_marks,negative_marks,min_attempt_percent,has_skip_option,instructions,is_free,category_id FROM quizzes WHERE id=? AND status='published'").bind(num(qi[1])).first();
      if (!q) return bad("Quiz not found", 404);
      const u0 = await getUser().catch(() => null); const prod = await env.DB.prepare("SELECT id,price_paise FROM products WHERE quiz_id=? AND is_active=1 LIMIT 1").bind(q.id).first(); q.price_paise = prod ? prod.price_paise : 0; q.product_id = prod ? prod.id : null; q.entitled = prod ? await entitledTo(u0 && u0.id, prod.id) : true; const course = q.category_id ? await courseLocked(q.category_id, u0) : null;
      return ok({ quiz: q, course, sections: (await env.DB.prepare("SELECT COALESCE(x.section,q.subject) name,COUNT(*) total,SUM(x.marks) marks,MIN(x.marks) per FROM quiz_questions x JOIN questions q ON q.id=x.question_id WHERE x.quiz_id=? GROUP BY COALESCE(x.section,q.subject) ORDER BY MIN(x.question_order)").bind(q.id).all()).results });
    }
    if (m === "GET" && path === "/api/public/categories") return ok({ categories: (await env.DB.prepare("SELECT c.id,c.name,c.slug,c.parent_id,(SELECT COUNT(*) FROM posts p WHERE p.category_id=c.id AND p.status='published') posts,(SELECT COUNT(*) FROM quizzes z WHERE z.category_id=c.id AND z.status='published') quizzes FROM categories c ORDER BY c.sort_order,c.name").all()).results });
    if (m === "GET" && path === "/api/public/library") return ok({ posts: (await env.DB.prepare("SELECT p.title,p.slug,p.excerpt,p.published_at FROM posts p JOIN categories c ON c.id=p.category_id WHERE p.status='published' AND c.slug=? ORDER BY COALESCE(p.published_at,p.created_at) DESC LIMIT 100").bind(String(url.searchParams.get("category") || "")).all()).results });
    if (m === "GET" && path === "/api/public/quizzes") {
      const r = await env.DB.prepare("SELECT q.id,q.category_id,(SELECT price_paise FROM products p WHERE p.quiz_id=q.id AND p.is_active=1 LIMIT 1) price_paise,q.title,q.mode,q.slug,q.duration_minutes,q.total_marks,q.negative_marks,c.name category,(SELECT COUNT(*) FROM quiz_questions x WHERE x.quiz_id=q.id) question_count FROM quizzes q LEFT JOIN categories c ON c.id=q.category_id WHERE q.status='published' ORDER BY q.id DESC LIMIT 100").all();
      return ok({ quizzes: r.results });
    }
    if (m === "GET" && path === "/api/public/materials") return ok({ materials: (await env.DB.prepare("SELECT id,title,kind,description,is_free,CASE WHEN is_free=1 THEN file_url END file_url FROM study_materials WHERE status='published' ORDER BY id DESC LIMIT 100").all()).results });
    if (m === "GET" && path === "/api/public/settings") return ok({ settings: Object.fromEntries((await env.DB.prepare("SELECT key,value FROM site_settings").all()).results.map((r) => [r.key, r.value])) });
    if (m === "GET" && path === "/api/public/products") return ok({ products: (await env.DB.prepare("SELECT id,name,kind,price_paise FROM products WHERE is_active=1").all()).results });
    if (m === "GET" && path === "/api/public/leaderboard") {
      const days = { day: 1, week: 7, month: 30 }[url.searchParams.get("period")] || 0;
      const since = days ? new Date(Date.now() - days * 864e5).toISOString() : "1970-01-01";
      const quiz = num(url.searchParams.get("quiz_id"), 0);
      const r = await env.DB.prepare(`SELECT u.name, MAX(a.score) score, ROUND(100.0*a.correct_count/NULLIF(a.total_questions,0),1) accuracy FROM attempts a JOIN users u ON u.id=a.user_id WHERE a.status='submitted' AND a.qualified=1 AND u.is_guest=0 AND a.submitted_at>? AND (?=0 OR a.quiz_id=?) GROUP BY a.user_id ORDER BY score DESC LIMIT 20`).bind(since, quiz, quiz).all();
      return ok({ leaderboard: r.results.map((x) => ({ name: String(x.name).split(" ")[0], score: x.score, accuracy: x.accuracy })) });
    }

    // ---------- STUDENT AUTH ----------
    if (m === "POST" && path === "/api/student/register") {
      const b = await readBody(request); if (!b) return bad("Invalid JSON");
      const name = String(b.name || "").trim(), email = String(b.email || "").trim().toLowerCase(), pw = String(b.password || "");
      const phone = b.phone ? String(b.phone).trim() : null;
      if (name.length < 2 || name.length > 80) return bad("Name must be 2-80 characters");
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("Valid email required");
      if (phone && !/^[0-9+]{10,15}$/.test(phone)) return bad("Invalid mobile number");
      if (pw.length < 8 || pw.length > 128) return bad("Password must be 8-128 characters");
      if (await throttled("r:" + ip)) return bad("Too many attempts", 429);
      await fail("r:" + ip);
      try { await env.DB.prepare("INSERT INTO users(id,name,email,phone,password_hash,role) VALUES(?,?,?,?,?,'student')").bind(randomHex(16), name, email, phone, await hashPassword(pw)).run(); }
      catch { return bad("Email or mobile already registered", 409); }
      return ok({ message: "Registered" }, 201);
    }
    if (m === "POST" && path === "/api/student/guest") {
      const b = (await readBody(request)) || {}; const name = String(b.name || "").trim();
      if (name.length < 2 || name.length > 40) return bad("नाम 2-40 अक्षरों का डालें");
      if ((await env.DB.prepare("SELECT COUNT(*) c FROM login_attempts WHERE key=? AND created_at>?").bind("g:" + ip, new Date(Date.now() - 3600000).toISOString()).first()).c >= 20) return bad("बहुत ज़्यादा requests। थोड़ी देर बाद कोशिश करें।", 429);
      await fail("g:" + ip);
      const id = randomHex(16), token = randomHex(32);
      await env.DB.prepare("INSERT INTO users(id,name,email,phone,password_hash,role,is_guest) VALUES(?,?,NULL,NULL,?,'student',1)").bind(id, name, await hashPassword(randomHex(16))).run();
      await env.DB.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)").bind(randomHex(16), id, await sha256(token), new Date(Date.now() + 7 * 864e5).toISOString()).run();
      return ok({ token, student: { id, name, guest: true } });
    }
    if (m === "POST" && path === "/api/student/login") {
      const b = await readBody(request); if (!b) return bad("Invalid JSON");
      const email = String(b.email || "").trim().toLowerCase(), key = "s:" + email + ":" + ip;
      if (await throttled(key)) return bad("Too many attempts. Try again in 15 minutes.", 429);
      const u = await env.DB.prepare("SELECT id,name,email,password_hash FROM users WHERE email=? AND role='student' AND is_active=1").bind(email).first();
      if (!u || !(await verifyPassword(String(b.password || ""), u.password_hash))) { await fail(key); return bad("Invalid email or password", 401); }
      const token = randomHex(32), days = b.remember === true ? 90 : b.remember === false ? 1 : 7; // "Remember me": 90 days, not ticked: 1 day, old clients: 7 days
      await env.DB.prepare("INSERT INTO admin_sessions(id,user_id,token_hash,expires_at) VALUES(?,?,?,?)").bind(randomHex(16), u.id, await sha256(token), new Date(Date.now() + days * 864e5).toISOString()).run();
      return ok({ token, student: { id: u.id, name: u.name, email: u.email } });
    }
    if (m === "POST" && path === "/api/student/logout") { await env.DB.prepare("DELETE FROM admin_sessions WHERE token_hash=?").bind(await sha256(bearer())).run(); return ok(); }

    // ---------- STUDENT / QUIZ (login required) ----------
    if (/^\/api\/(student|quiz|payments\/(create-order|verify|coupon-check))/.test(path)) {
      const u = await getUser(); if (!u || u.role !== "student") return bad("Login required", 401);
      if (m === "GET" && path === "/api/student/me") return ok({ student: u });
      if (m === "GET" && path === "/api/student/history") {
        const r = await env.DB.prepare("SELECT a.id,a.quiz_id,q.title,a.score,a.correct_count,a.wrong_count,a.total_questions,a.submitted_at FROM attempts a JOIN quizzes q ON q.id=a.quiz_id WHERE a.user_id=? AND a.status='submitted' ORDER BY a.id DESC LIMIT 50").bind(u.id).all();
        const s = await env.DB.prepare("SELECT COUNT(*) tests, ROUND(AVG(score),2) avg_score, MAX(score) best, ROUND(AVG(100.0*correct_count/NULLIF(total_questions,0)),1) accuracy FROM attempts WHERE user_id=? AND status='submitted'").bind(u.id).first();
        const w = await env.DB.prepare("SELECT q.subject, ROUND(100.0*SUM(x.is_correct)/COUNT(*),1) pct FROM attempt_answers x JOIN questions q ON q.id=x.question_id JOIN attempts a ON a.id=x.attempt_id WHERE a.user_id=? AND x.selected_option IS NOT NULL GROUP BY q.subject ORDER BY pct ASC LIMIT 5").bind(u.id).all();
        return ok({ attempts: r.results, summary: s, weak_subjects: w.results });
      }
      if (m === "GET" && path === "/api/student/entitlements") return ok({ items: (await env.DB.prepare("SELECT p.id,p.name,p.kind,p.quiz_id,s.file_url FROM entitlements e JOIN products p ON p.id=e.product_id LEFT JOIN study_materials s ON s.id=p.material_id WHERE e.user_id=?").bind(u.id).all()).results });
      if (path === "/api/student/doubts") {
        if (m === "POST") { const b = await readBody(request); const t = String(b?.message || "").trim(); if (t.length < 5 || t.length > 2000) return bad("Message must be 5-2000 characters"); await env.DB.prepare("INSERT INTO doubts(user_id,message) VALUES(?,?)").bind(u.id, t).run(); return ok({}, 201); }
        return ok({ doubts: (await env.DB.prepare("SELECT id,message,reply,created_at FROM doubts WHERE user_id=? ORDER BY id DESC LIMIT 50").bind(u.id).all()).results });
      }
      if (m === "GET" && path === "/api/student/notifications") return ok({ notifications: (await env.DB.prepare("SELECT id,title,body,created_at FROM notifications WHERE user_id IS NULL OR user_id=? ORDER BY id DESC LIMIT 30").bind(u.id).all()).results });

      if (m === "PUT" && path === "/api/student/profile") {
        const b = (await readBody(request)) || {}; const name = String(b.name || "").trim(), phone = b.phone ? String(b.phone).trim() : null;
        if (name.length < 2 || name.length > 80) return bad("नाम 2-80 अक्षरों का होना चाहिए");
        if (phone && !/^[0-9+]{10,15}$/.test(phone)) return bad("मोबाइल नंबर सही नहीं है");
        try { await env.DB.prepare("UPDATE users SET name=?,phone=? WHERE id=?").bind(name, phone, u.id).run(); } catch { return bad("यह मोबाइल नंबर पहले से किसी खाते में है", 409); }
        return ok({ student: { ...u, name, phone } });
      }
      if (m === "POST" && path === "/api/student/password") {
        const b = (await readBody(request)) || {}; const np = String(b.new_password || "");
        if (np.length < 8 || np.length > 128) return bad("नया पासवर्ड 8-128 अक्षरों का होना चाहिए");
        const row = await env.DB.prepare("SELECT password_hash FROM users WHERE id=?").bind(u.id).first();
        if (!(await verifyPassword(String(b.current_password || ""), row.password_hash))) return bad("मौजूदा पासवर्ड गलत है", 403);
        await env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await hashPassword(np), u.id).run();
        await env.DB.prepare("DELETE FROM admin_sessions WHERE user_id=? AND token_hash<>?").bind(u.id, await sha256(bearer())).run();
        return ok({ message: "Password बदल गया" });
      }
      if (m === "POST" && path === "/api/payments/coupon-check") {
        const b = (await readBody(request)) || {};
        const p = await env.DB.prepare("SELECT price_paise FROM products WHERE id=? AND is_active=1").bind(num(b.product_id)).first(); if (!p) return bad("Product not found", 404);
        const c = await env.DB.prepare("SELECT percent_off FROM coupons WHERE code=? AND is_active=1 AND (max_uses IS NULL OR used_count<max_uses)").bind(String(b.code || "").trim().toUpperCase()).first();
        if (!c) return bad("यह coupon सही नहीं है या खत्म हो चुका है");
        return ok({ percent_off: c.percent_off, original_paise: p.price_paise, amount_paise: Math.round(p.price_paise * (100 - c.percent_off) / 100) });
      }
      if (m === "POST" && path === "/api/student/upgrade") {
        if (!u.is_guest) return bad("आपका Account पहले से बना हुआ है");
        const b = (await readBody(request)) || {}; const name = String(b.name || u.name).trim(), email = String(b.email || "").trim().toLowerCase(), pw = String(b.password || ""), phone = b.phone ? String(b.phone).trim() : null;
        if (name.length < 2 || name.length > 80) return bad("नाम 2-80 अक्षरों का हो"); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("सही Email डालें"); if (phone && !/^[0-9+]{10,15}$/.test(phone)) return bad("मोबाइल नंबर सही नहीं है"); if (pw.length < 8 || pw.length > 128) return bad("Password 8-128 अक्षरों का हो");
        try { await env.DB.prepare("UPDATE users SET name=?,email=?,phone=?,password_hash=?,is_guest=0 WHERE id=?").bind(name, email, phone, await hashPassword(pw), u.id).run(); } catch { return bad("यह Email या मोबाइल पहले से रजिस्टर है", 409); }
        return ok({ student: { id: u.id, name, email } });
      }
      if (m === "GET" && path === "/api/student/subscription") { const sb = await env.DB.prepare("SELECT status,current_end,cancel_requested FROM subscriptions WHERE user_id=? ORDER BY id DESC LIMIT 1").bind(u.id).first(); return ok({ subscription: sb || null, active: await isSub(u.id) }); }
      if (m === "POST" && path === "/api/student/subscription/start") {
        if (u.is_guest) return bad("Subscription के लिए पहले अपना Account बनाएँ", 403);
        if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return bad("Payments are not configured yet", 503);
        const kv = Object.fromEntries((await env.DB.prepare("SELECT key,value FROM site_settings WHERE key LIKE 'sub_%'").all()).results.map((r) => [r.key, r.value]));
        if (kv.sub_enabled !== "1" || !kv.sub_plan_id) return bad("Subscription अभी उपलब्ध नहीं है");
        if (await isSub(u.id)) return bad("आपका Subscription पहले से चालू है", 409);
        const r = await rzApi(env, "/subscriptions", "POST", { plan_id: kv.sub_plan_id, total_count: 120, quantity: 1, customer_notify: 1, notes: { user_id: u.id } });
        if (r.status === 401) return secure(response({ ok: false, error: "Payment gateway authentication failed", gateway: true }, 401));
        if (!r.ok) { const e = await r.json().catch(() => ({})); return bad("Razorpay: " + (e.error?.description || "Subscription नहीं बन पाया"), 500); }
        const sub = await r.json();
        await env.DB.prepare("INSERT INTO subscriptions(user_id,razorpay_subscription_id,plan_id,status) VALUES(?,?,?,?)").bind(u.id, sub.id, kv.sub_plan_id, sub.status || "created").run();
        return ok({ key_id: env.RAZORPAY_KEY_ID, subscription_id: sub.id });
      }
      if (m === "POST" && path === "/api/student/subscription/verify") {
        const b = (await readBody(request)) || {}; const pid = String(b.razorpay_payment_id || ""), sid = String(b.razorpay_subscription_id || ""), sig = String(b.razorpay_signature || "");
        if (!pid || !sid || !sig) return bad("Missing payment fields", 400);
        if (!safeEq(await hmacHex(env.RAZORPAY_KEY_SECRET || "", pid + "|" + sid), sig)) return bad("Payment signature mismatch", 400);
        const row = await env.DB.prepare("SELECT id FROM subscriptions WHERE razorpay_subscription_id=? AND user_id=?").bind(sid, u.id).first(); if (!row) return bad("Subscription not found", 404);
        const sv = await syncSub(env, sid);
        if (!sv) await env.DB.prepare("UPDATE subscriptions SET status='active',current_end=?,updated_at=? WHERE id=?").bind(dbTime(Math.floor(Date.now() / 1000) + 31 * 86400), now(), row.id).run();
        else if (!sv.current_end && ["active", "authenticated"].includes(sv.status)) await env.DB.prepare("UPDATE subscriptions SET current_end=? WHERE id=?").bind(dbTime(Math.floor(Date.now() / 1000) + 31 * 86400), row.id).run();
        return ok({ status: sv ? sv.status : "active" });
      }
      if (m === "POST" && path === "/api/student/subscription/cancel") {
        const row = await env.DB.prepare("SELECT id,razorpay_subscription_id sid FROM subscriptions WHERE user_id=? AND status IN ('active','authenticated','pending') ORDER BY id DESC LIMIT 1").bind(u.id).first(); if (!row) return bad("कोई चालू Subscription नहीं मिला", 404);
        const r = await rzApi(env, `/subscriptions/${row.sid}/cancel`, "POST", { cancel_at_cycle_end: 1 }); if (!r.ok) return bad("Cancel नहीं हो पाया। थोड़ी देर बाद कोशिश करें।", 500);
        await env.DB.prepare("UPDATE subscriptions SET cancel_requested=1,updated_at=? WHERE id=?").bind(now(), row.id).run(); await syncSub(env, row.sid); return ok();
      }
      if (m === "GET" && path === "/api/student/library") return ok({ items: (await env.DB.prepare("SELECT c.id,c.name,c.image_url,c.validity_days,e.created_at,e.expires_at FROM entitlements e JOIN products p ON p.id=e.product_id JOIN categories c ON c.id=p.category_id WHERE e.user_id=? ORDER BY e.id DESC").bind(u.id).all()).results });
      if (path === "/api/student/bookmarks") {
        if (m === "POST") { const b = await readBody(request); const qid = num(b?.question_id); const ex = await env.DB.prepare("SELECT id FROM student_bookmarks WHERE user_id=? AND question_id=?").bind(u.id, qid).first();
          if (ex) { await env.DB.prepare("DELETE FROM student_bookmarks WHERE id=?").bind(ex.id).run(); return ok({ saved: false }); }
          await env.DB.prepare("INSERT OR IGNORE INTO student_bookmarks(user_id,question_id) SELECT ?,id FROM questions WHERE id=?").bind(u.id, qid).run(); return ok({ saved: true }); }
        return ok({ questions: (await env.DB.prepare("SELECT q.id,q.subject,q.question,q.option_a,q.option_b,q.option_c,q.option_d,q.correct_option,q.explanation FROM student_bookmarks b JOIN questions q ON q.id=b.question_id WHERE b.user_id=? ORDER BY b.id DESC LIMIT 200").bind(u.id).all()).results });
      }
      if (m === "POST" && path === "/api/quiz/check") {
        const b = (await readBody(request)) || {}; const aid = num(b.attempt_id), qid = num(b.question_id), opt = String(b.option || "").toUpperCase();
        const at = await env.DB.prepare("SELECT a.id,a.quiz_id,a.status,q.mode,q.negative_marks,q.has_skip_option FROM attempts a JOIN quizzes q ON q.id=a.quiz_id WHERE a.id=? AND a.user_id=?").bind(aid, u.id).first();
        if (!at || at.status !== "in_progress" || at.mode !== "quiz") return bad("यह सुविधा सिर्फ़ Quiz में है", 400);
        const row = await env.DB.prepare("SELECT q.correct_option,q.explanation,x.marks FROM quiz_questions x JOIN questions q ON q.id=x.question_id WHERE x.quiz_id=? AND q.id=?").bind(at.quiz_id, qid).first();
        if (!row) return bad("Question not found", 404);
        const ex = await env.DB.prepare("SELECT selected_option FROM attempt_answers WHERE attempt_id=? AND question_id=?").bind(aid, qid).first();
        if (ex) return ok({ selected: ex.selected_option, correct_option: row.correct_option, explanation: row.explanation, locked: true });
        if (!(OPTS.includes(opt) || (opt === "E" && at.has_skip_option))) return bad("Invalid option");
        const isC = opt === row.correct_option ? 1 : 0, got = opt === "E" ? 0 : isC ? row.marks : -at.negative_marks;
        await env.DB.prepare("INSERT OR IGNORE INTO attempt_answers(attempt_id,question_id,selected_option,is_correct,marks_awarded,time_spent) VALUES(?,?,?,?,?,?)").bind(aid, qid, opt, isC, got, Math.min(Math.max(Math.round(num(b.time)), 0), 7200)).run();
        return ok({ selected: opt, correct_option: row.correct_option, explanation: row.explanation, is_correct: !!isC });
      }
      if (m === "POST" && path === "/api/quiz/start") {
        const b = await readBody(request); const qid = num(b?.quiz_id);
        const quiz = await env.DB.prepare("SELECT * FROM quizzes WHERE id=? AND status='published'").bind(qid).first();
        if (!quiz) return bad("Quiz not found", 404);
        const prod = await env.DB.prepare("SELECT id FROM products WHERE quiz_id=? AND is_active=1 AND price_paise>0").bind(qid).first();
        if (prod && !quiz.is_free && !(await isSub(u.id)) && !(await env.DB.prepare("SELECT 1 x FROM entitlements WHERE user_id=? AND product_id=?").bind(u.id, prod.id).first())) return bad("This is a paid test. Please purchase it first.", 402);
        if (!quiz.is_free) { let cur = quiz.category_id, g = 0; while (cur && g++ < 8) { const c = await env.DB.prepare("SELECT id,parent_id,price_paise FROM categories WHERE id=?").bind(cur).first(); if (!c) break; if (c.price_paise > 0) { if (!(await isSub(u.id)) && !(await env.DB.prepare("SELECT 1 x FROM entitlements e JOIN products p ON p.id=e.product_id WHERE e.user_id=? AND p.category_id=? AND (e.expires_at IS NULL OR e.expires_at>?)").bind(u.id, c.id, now().replace("T", " ").slice(0, 19)).first())) return bad("यह टेस्ट पेड कोर्स का हिस्सा है। कृपया कोर्स खरीदें।", 402); break; } cur = c.parent_id; } }
        let at = await env.DB.prepare("SELECT * FROM attempts WHERE user_id=? AND quiz_id=? AND status='in_progress' ORDER BY id DESC").bind(u.id, qid).first();
        if (at && Date.now() > Date.parse(at.started_at.replace(" ", "T") + (at.started_at.includes("Z") ? "" : "Z")) + (quiz.duration_minutes + 2) * 60000) { await env.DB.prepare("UPDATE attempts SET status='expired',submitted_at=? WHERE id=?").bind(now(), at.id).run(); at = null; }
        if (!at) {
          const r = await env.DB.prepare("INSERT INTO attempts(user_id,quiz_id,started_at,status) VALUES(?,?,?, 'in_progress')").bind(u.id, qid, now()).run();
          at = { id: r.meta.last_row_id, started_at: now() };
        }
        const qs = await env.DB.prepare("SELECT q.id,COALESCE(x.section,q.subject) subject,q.question,q.option_a,q.option_b,q.option_c,q.option_d,x.marks FROM quiz_questions x JOIN questions q ON q.id=x.question_id WHERE x.quiz_id=? ORDER BY x.question_order,q.id").bind(qid).all();
        const started = Date.parse(String(at.started_at).includes("T") ? at.started_at : String(at.started_at).replace(" ", "T") + "Z");
        return ok({ attempt_id: at.id, title: quiz.title, negative_marks: quiz.negative_marks, has_skip_option: quiz.has_skip_option, question_seconds: quiz.question_seconds, mode: quiz.mode, checked: quiz.mode === "quiz" ? await checkedFor(env, at.id) : {}, seconds_left: Math.max(0, Math.round((started + quiz.duration_minutes * 60000 - Date.now()) / 1000)), questions: qs.results });
      }
      if (m === "POST" && path === "/api/quiz/submit") {
        const b = await readBody(request); const aid = num(b?.attempt_id); const answers = b?.answers && typeof b.answers === "object" ? b.answers : {};
        const at = await env.DB.prepare("SELECT a.*,q.duration_minutes,q.negative_marks,q.min_attempt_percent FROM attempts a JOIN quizzes q ON q.id=a.quiz_id WHERE a.id=? AND a.user_id=?").bind(aid, u.id).first();
        if (!at) return bad("Attempt not found", 404);
        if (at.status !== "in_progress") return bad("Already submitted", 409);
        const started = Date.parse(String(at.started_at).includes("T") ? at.started_at : String(at.started_at).replace(" ", "T") + "Z");
        if (Date.now() > started + (at.duration_minutes + 2) * 60000) { await env.DB.prepare("UPDATE attempts SET status='expired',submitted_at=? WHERE id=?").bind(now(), aid).run(); return bad("Time expired. Attempt not scored.", 410); }
        return ok(await scoreAttempt(env, at, answers, now(), b?.times));
      }
      const rm = path.match(/^\/api\/quiz\/result\/(\d+)$/);
      if (m === "GET" && rm) {
        const at = await env.DB.prepare("SELECT * FROM attempts WHERE id=? AND user_id=? AND status='submitted'").bind(num(rm[1]), u.id).first();
        if (!at) return bad("Result not found", 404);
        return ok(await resultDetail(env, at));
      }
      if (m === "POST" && path === "/api/payments/verify") {
        if (!env.RAZORPAY_KEY_SECRET) return bad("Payments are not configured yet", 503);
        const b = await readBody(request); const oid = String(b?.razorpay_order_id || ""), pid = String(b?.razorpay_payment_id || ""), sig = String(b?.razorpay_signature || "");
        if (!oid || !pid || !sig) return bad("Missing payment fields", 400);
        if (!safeEq(await hmacHex(env.RAZORPAY_KEY_SECRET, oid + "|" + pid), sig)) return bad("Payment signature mismatch", 400);
        const o = await env.DB.prepare("SELECT * FROM orders WHERE provider_order_id=? AND user_id=?").bind(oid, u.id).first();
        if (!o) return bad("Order not found", 404);
        if (o.status === "pending") await activateOrder(env, o, pid);
        return ok({ status: "paid" });
      }
      if (m === "POST" && path === "/api/payments/create-order") {
        if (u.is_guest) return bad("खरीदने के लिए पहले अपना Account बनाएँ", 403);
        if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return bad("Payments are not configured yet", 503);
        const b = await readBody(request);
        const p = await env.DB.prepare("SELECT * FROM products WHERE id=? AND is_active=1").bind(num(b?.product_id)).first();
        if (!p) return bad("Product not found", 404);
        let amount = p.price_paise, coupon = null;
        if (b?.coupon) { coupon = await env.DB.prepare("SELECT * FROM coupons WHERE code=? AND is_active=1 AND (max_uses IS NULL OR used_count<max_uses)").bind(String(b.coupon).trim().toUpperCase()).first(); if (!coupon) return bad("Invalid coupon"); amount = Math.round(amount * (100 - coupon.percent_off) / 100); }
        if (amount < 100) return bad("Amount too low for online payment");
        const oid = randomHex(12);
        const rz = await fetch("https://api.razorpay.com/v1/orders", { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET) }, body: JSON.stringify({ amount, currency: "INR", receipt: oid }) });
        if (rz.status === 401) return secure(response({ ok: false, error: "Payment gateway authentication failed", gateway: true }, 401));
        if (!rz.ok) return bad("Payment gateway error", 500);
        const ro = await rz.json();
        await env.DB.batch([
          env.DB.prepare("INSERT INTO orders(id,user_id,amount_paise,status,payment_provider,provider_order_id) VALUES(?,?,?,'pending','razorpay',?)").bind(oid, u.id, amount, ro.id),
          env.DB.prepare("INSERT INTO order_items(order_id,product_id,price_paise) VALUES(?,?,?)").bind(oid, p.id, amount),
          ...(coupon ? [env.DB.prepare("UPDATE coupons SET used_count=used_count+1 WHERE id=?").bind(coupon.id)] : []),
        ]);
        return ok({ key_id: env.RAZORPAY_KEY_ID, razorpay_order_id: ro.id, amount });
      }
    }

    // ---------- RAZORPAY WEBHOOK (signature-verified; never trusts the browser) ----------
    if (m === "POST" && path === "/api/payments/webhook") {
      if (!env.RAZORPAY_WEBHOOK_SECRET) return bad("Webhook not configured", 503);
      const raw = await request.text();
      const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.RAZORPAY_WEBHOOK_SECRET), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sig = Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw))), (x) => x.toString(16).padStart(2, "0")).join("");
      const given = request.headers.get("X-Razorpay-Signature") || "";
      let diff = sig.length ^ given.length; for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ (given.charCodeAt(i) || 0);
      if (diff !== 0) return bad("Bad signature", 400);
      const ev = JSON.parse(raw); const pay = ev?.payload?.payment?.entity; const subE = ev?.payload?.subscription?.entity;
      if (subE?.id && String(ev.event || "").startsWith("subscription.")) await env.DB.prepare("UPDATE subscriptions SET status=?,current_end=COALESCE(?,current_end),updated_at=? WHERE razorpay_subscription_id=?").bind(subE.status, dbTime(subE.current_end), now(), subE.id).run();
      if (ev.event === "payment.captured" && pay?.order_id) {
        const o = await env.DB.prepare("SELECT * FROM orders WHERE provider_order_id=? AND status='pending'").bind(pay.order_id).first();
        if (o && o.amount_paise === pay.amount) await activateOrder(env, o, pay.id);
      }
      return ok();
    }

    // ---------- ADMIN ----------
    if (/^\/api\/admin\//.test(path)) {
      const a = await getAdmin(request, env); if (!a) return bad("Unauthorized", 401);
      if (m === "POST" && path === "/api/admin/categories") {
        const b = await readBody(request); const name = String(b?.name || "").trim(), slug = String(b?.slug || "").trim().toLowerCase();
        if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return bad("Valid name and slug required");
        try { const r = await env.DB.prepare("INSERT INTO categories(name,slug) VALUES(?,?)").bind(name, slug).run(); await audit(a, "create", "category", r.meta.last_row_id); return ok({ id: r.meta.last_row_id }, 201); } catch { return bad("Slug already exists", 409); }
      }
      if (m === "GET" && path === "/api/admin/stats") {
        const c = (t, w = "") => env.DB.prepare(`SELECT COUNT(*) c FROM ${t} ${w}`).first().then((r) => r.c);
        const [students, posts, quizzes, questions, attempts, materials, orders] = await Promise.all([c("users", "WHERE role='student' AND is_guest=0"), c("posts", "WHERE status='published'"), c("quizzes"), c("questions"), c("attempts", "WHERE status='submitted'"), c("study_materials"), c("orders", "WHERE status='paid'")]);
        const rev = await env.DB.prepare("SELECT COALESCE(SUM(amount_paise),0) s FROM orders WHERE status='paid'").first();
        const recent = (await env.DB.prepare("SELECT name,email,created_at FROM users WHERE role='student' ORDER BY created_at DESC LIMIT 5").all()).results;
        return ok({ students, posts, quizzes, questions, attempts, materials, orders, revenue_paise: rev.s, recent_students: recent });
      }
      if (m === "GET" && path === "/api/admin/audit") return ok({ logs: (await env.DB.prepare("SELECT * FROM audit_logs ORDER BY id DESC LIMIT 100").all()).results });
      if (path === "/api/admin/settings") {
        if (m === "PUT") { const b = await readBody(request) || {}; const allowed = ["site_name", "whatsapp_url", "announcement", "contact_email", "ga_id", "theme_color"]; const st = Object.keys(b).filter((k) => allowed.includes(k)).map((k) => env.DB.prepare("INSERT INTO site_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(k, String(b[k]).slice(0, 500), now())); if (st.length) await env.DB.batch(st); await audit(a, "update", "settings", ""); return ok(); }
      }
      if (m === "POST" && path === "/api/admin/upload") {
        if (!env.FILES) return bad("File storage (R2) अभी चालू नहीं है। Cloudflare dashboard में R2 enable करके DEPLOY.md के steps फॉलो करें।", 503);
        const type = (request.headers.get("Content-Type") || "").split(";")[0].trim(), ext = { "application/pdf": "pdf", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[type];
        if (!ext) return bad("सिर्फ़ PDF, PNG, JPG, WEBP की अनुमति है");
        const max = ext === "pdf" ? 25 * 1048576 : 5 * 1048576; if (num(request.headers.get("Content-Length")) > max) return bad(`File बहुत बड़ी है (max ${max / 1048576} MB)`, 413);
        const buf = await request.arrayBuffer(); if (buf.byteLength > max || buf.byteLength < 8) return bad("File size invalid", 413);
        const b = new Uint8Array(buf, 0, 12), hex = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
        const magic = { pdf: hex.startsWith("25504446"), png: hex.startsWith("89504e47"), jpg: hex.startsWith("ffd8ff"), webp: hex.startsWith("52494646") && hex.slice(16, 24) === "57454250" }[ext];
        if (!magic) return bad("File का content उसके type से मेल नहीं खाता");
        const key = (ext === "pdf" ? "pdf/" : "img/") + randomHex(16) + "." + ext;
        await env.FILES.put(key, buf, { httpMetadata: { contentType: type } }); await audit(a, "upload", "file", key);
        return ok({ url: "https://rajasthan-exam-preparation-api.vsiyag2.workers.dev/api/files/" + key, key }, 201);
      }
      const pm = path.match(/^\/api\/admin\/post-meta\/(\d+)$/);
      if (pm) { const id = num(pm[1]);
        if (m === "GET") return ok({ meta: (await env.DB.prepare("SELECT featured_image,canonical_url,noindex FROM post_meta WHERE post_id=?").bind(id).first()) || {} });
        if (m === "PUT") { const b = (await readBody(request)) || {}; const fi = String(b.featured_image || "").trim(), cu = String(b.canonical_url || "").trim(); if ((fi && !/^https:\/\//.test(fi)) || (cu && !/^https:\/\//.test(cu))) return bad("URLs must start with https://");
          await env.DB.prepare("INSERT INTO post_meta(post_id,featured_image,canonical_url,noindex,updated_at) VALUES(?,?,?,?,?) ON CONFLICT(post_id) DO UPDATE SET featured_image=excluded.featured_image,canonical_url=excluded.canonical_url,noindex=excluded.noindex,updated_at=excluded.updated_at").bind(id, fi || null, cu || null, b.noindex ? 1 : 0, now()).run(); return ok(); } }
      // Course tree (group > exam > course > subject > chapter)
      const nd = (b) => { const name = String(b.name || "").trim(); if (!name || name.length > 120) return { error: "Name required (max 120)" }; const kind = ["group", "exam", "course", "series", "subject", "chapter"].includes(b.kind) ? b.kind : "subject"; const img = String(b.image_url || "").trim(); if (img && !/^https:\/\//.test(img)) return { error: "Image URL must start with https://" };
        let slug = String(b.slug || "").trim().toLowerCase(); if (!slug) slug = (name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "n") + "-" + randomHex(2); if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return { error: "Invalid slug" };
        return { name, kind, slug, img: img || null, parent: b.parent_id ? num(b.parent_id) : null, desc: String(b.description || "").slice(0, 5000) || null, price: Math.max(Math.round(num(b.price_paise)), 0), valid: Math.min(Math.max(Math.round(num(b.validity_days, 365)), 0), 3650), sort: Math.round(num(b.sort_order)), active: b.is_active === false || b.is_active === 0 ? 0 : 1 }; };
      const syncProduct = async (id, o) => { const p = await env.DB.prepare("SELECT id FROM products WHERE category_id=?").bind(id).first(); if (o.price > 0) { if (p) await env.DB.prepare("UPDATE products SET name=?,price_paise=?,is_active=1 WHERE id=?").bind(o.name, o.price, p.id).run(); else await env.DB.prepare("INSERT INTO products(name,kind,price_paise,category_id) VALUES(?,?,?,?)").bind(o.name, "course", o.price, id).run(); } else if (p) await env.DB.prepare("UPDATE products SET is_active=0 WHERE id=?").bind(p.id).run(); };
      if (path === "/api/admin/nodes" && m === "GET") return ok({ nodes: (await env.DB.prepare("SELECT c.*,(SELECT COUNT(*) FROM quizzes z WHERE z.category_id=c.id) tests,(SELECT COUNT(*) FROM study_materials s WHERE s.category_id=c.id) materials,(SELECT COUNT(*) FROM posts p WHERE p.category_id=c.id) notes,(SELECT COUNT(*) FROM categories k WHERE k.parent_id=c.id) children FROM categories c ORDER BY c.sort_order,c.name").all()).results });
      const NSQL = "name=?,slug=?,parent_id=?,kind=?,image_url=?,description=?,price_paise=?,validity_days=?,sort_order=?,is_active=?";
      if (path === "/api/admin/nodes" && m === "POST") { const o = nd((await readBody(request)) || {}); if (o.error) return bad(o.error); try { const r = await env.DB.prepare("INSERT INTO categories(name,slug,parent_id,kind,image_url,description,price_paise,validity_days,sort_order,is_active) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(o.name, o.slug, o.parent, o.kind, o.img, o.desc, o.price, o.valid, o.sort, o.active).run(); await syncProduct(r.meta.last_row_id, o); await audit(a, "create", "node", r.meta.last_row_id); return ok({ id: r.meta.last_row_id }, 201); } catch { return bad("Slug already exists", 409); } }
      const ni = path.match(/^\/api\/admin\/nodes\/(\d+)\/items$/);
      if (m === "GET" && ni) { const id = num(ni[1]); const g = async (t) => (await env.DB.prepare(`SELECT id,title,is_free,status FROM ${t} WHERE category_id=? ORDER BY id`).bind(id).all()).results; return ok({ quizzes: await g("quizzes"), materials: await g("study_materials"), posts: await g("posts") }); }
      if (m === "PUT" && path === "/api/admin/items/lock") { const b = (await readBody(request)) || {}; const T = { quiz: "quizzes", material: "study_materials", post: "posts" }[b.type]; if (!T) return bad("Invalid type"); await env.DB.prepare(`UPDATE ${T} SET is_free=? WHERE id=?`).bind(b.is_free ? 1 : 0, num(b.id)).run(); await audit(a, b.is_free ? "unlock" : "lock", b.type, b.id); return ok(); }
      // ---- Students manager ----
      if (path === "/api/admin/students" && m === "GET") { const q = "%" + (url.searchParams.get("q") || "") + "%"; return ok({ students: (await env.DB.prepare("SELECT u.id,u.name,u.email,u.phone,u.is_active,u.created_at,(SELECT COUNT(*) FROM entitlements e WHERE e.user_id=u.id) courses,(SELECT COUNT(*) FROM attempts t WHERE t.user_id=u.id AND t.status='submitted') tests FROM users u WHERE u.role='student' AND u.is_guest=0 AND (u.name LIKE ? OR u.email LIKE ? OR u.phone LIKE ?) ORDER BY u.created_at DESC LIMIT 100").bind(q, q, q).all()).results }); }
      const genPw = () => { const c = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789"; return Array.from(crypto.getRandomValues(new Uint8Array(10)), (x) => c[x % c.length]).join(""); };
      if (path === "/api/admin/students" && m === "POST") {
        const b = (await readBody(request)) || {}; const name = String(b.name || "").trim(), email = String(b.email || "").trim().toLowerCase(), phone = b.phone ? String(b.phone).trim() : null; const pw = String(b.password || "").trim() || genPw();
        if (name.length < 2 || name.length > 80) return bad("नाम 2-80 अक्षरों का होना चाहिए"); if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return bad("सही Email डालें"); if (phone && !/^[0-9+]{10,15}$/.test(phone)) return bad("मोबाइल नंबर सही नहीं है"); if (pw.length < 8) return bad("Password कम से कम 8 अक्षर का हो");
        const id = randomHex(16); try { await env.DB.prepare("INSERT INTO users(id,name,email,phone,password_hash,role) VALUES(?,?,?,?,?,'student')").bind(id, name, email, phone, await hashPassword(pw)).run(); } catch { return bad("यह Email या मोबाइल पहले से मौजूद है", 409); }
        await audit(a, "create", "student", id); return ok({ id, password: pw }, 201);
      }
      const sm = path.match(/^\/api\/admin\/students\/([\w-]+)(?:\/(access|password)(?:\/(\d+))?)?$/);
      if (sm) { const sid = sm[1], sub = sm[2], eid = sm[3] ? num(sm[3]) : 0;
        const stu = await env.DB.prepare("SELECT id,name,email,phone,is_active,created_at FROM users WHERE id=? AND role='student'").bind(sid).first(); if (!stu) return bad("Student not found", 404);
        if (!sub && m === "GET") return ok({ student: stu, access: (await env.DB.prepare("SELECT e.id,e.product_id,e.expires_at,e.created_at,p.name,p.kind FROM entitlements e JOIN products p ON p.id=e.product_id WHERE e.user_id=? ORDER BY e.id DESC").bind(sid).all()).results, attempts: (await env.DB.prepare("SELECT t.id,qz.title,t.score,t.submitted_at FROM attempts t JOIN quizzes qz ON qz.id=t.quiz_id WHERE t.user_id=? AND t.status='submitted' ORDER BY t.id DESC LIMIT 10").bind(sid).all()).results });
        if (!sub && m === "PUT") { const b = (await readBody(request)) || {}; const name = String(b.name || "").trim(), phone = b.phone ? String(b.phone).trim() : null; if (name.length < 2) return bad("नाम सही नहीं है"); if (phone && !/^[0-9+]{10,15}$/.test(phone)) return bad("मोबाइल नंबर सही नहीं है"); try { await env.DB.prepare("UPDATE users SET name=?,phone=?,is_active=? WHERE id=?").bind(name, phone, b.is_active === false || b.is_active === 0 ? 0 : 1, sid).run(); } catch { return bad("यह मोबाइल पहले से किसी और का है", 409); } if (b.is_active === false || b.is_active === 0) await env.DB.prepare("DELETE FROM admin_sessions WHERE user_id=?").bind(sid).run(); await audit(a, "update", "student", sid); return ok(); }
        if (!sub && m === "DELETE") { const used = await env.DB.prepare("SELECT 1 x FROM attempts WHERE user_id=? UNION SELECT 1 FROM orders WHERE user_id=? UNION SELECT 1 FROM doubts WHERE user_id=? LIMIT 1").bind(sid, sid, sid).first(); await env.DB.prepare("DELETE FROM admin_sessions WHERE user_id=?").bind(sid).run();
          if (used) { await env.DB.prepare("UPDATE users SET is_active=0 WHERE id=?").bind(sid).run(); await audit(a, "deactivate", "student", sid); return ok({ deactivated: true, message: "इस student का test/order record है, इसलिए खाता delete नहीं, बंद (deactivate) किया गया।" }); }
          await env.DB.prepare("DELETE FROM student_bookmarks WHERE user_id=?").bind(sid).run(); await env.DB.prepare("DELETE FROM entitlements WHERE user_id=?").bind(sid).run(); await env.DB.prepare("DELETE FROM users WHERE id=?").bind(sid).run(); await audit(a, "delete", "student", sid); return ok({ deleted: true }); }
        if (sub === "password" && m === "POST") { const b = (await readBody(request)) || {}; const pw = String(b.password || "").trim() || genPw(); if (pw.length < 8) return bad("Password कम से कम 8 अक्षर का हो"); await env.DB.prepare("UPDATE users SET password_hash=? WHERE id=?").bind(await hashPassword(pw), sid).run(); await env.DB.prepare("DELETE FROM admin_sessions WHERE user_id=?").bind(sid).run(); await audit(a, "reset-password", "student", sid); return ok({ password: pw }); }
        if (sub === "access" && m === "POST") { const b = (await readBody(request)) || {}; const pr = await env.DB.prepare("SELECT p.id,c.validity_days FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=?").bind(num(b.product_id)).first(); if (!pr) return bad("Product not found", 404);
          const days = b.days === undefined || b.days === "" || b.days === null ? (pr.validity_days || 0) : Math.max(Math.round(num(b.days)), 0); const exp = days > 0 ? new Date(Date.now() + days * 864e5).toISOString().replace("T", " ").slice(0, 19) : null;
          await env.DB.prepare("INSERT INTO entitlements(user_id,product_id,order_id,expires_at) VALUES(?,?,NULL,?) ON CONFLICT(user_id,product_id) DO UPDATE SET expires_at=excluded.expires_at").bind(sid, pr.id, exp).run(); await audit(a, "grant-access", "student", sid + ":" + pr.id); return ok({ expires_at: exp }); }
        if (sub === "access" && m === "DELETE" && eid) { await env.DB.prepare("DELETE FROM entitlements WHERE id=? AND user_id=?").bind(eid, sid).run(); await audit(a, "revoke-access", "student", sid + ":" + eid); return ok(); }
      }
      const nm = path.match(/^\/api\/admin\/nodes\/(\d+)$/);
      if (nm) { const id = num(nm[1]);
        if (m === "PUT") { const o = nd((await readBody(request)) || {}); if (o.error) return bad(o.error); if (o.parent === id) return bad("Parent cannot be itself"); try { await env.DB.prepare(`UPDATE categories SET ${NSQL} WHERE id=?`).bind(o.name, o.slug, o.parent, o.kind, o.img, o.desc, o.price, o.valid, o.sort, o.active, id).run(); await syncProduct(id, o); await audit(a, "update", "node", id); return ok(); } catch { return bad("Slug already exists", 409); } }
        if (m === "DELETE") { if (await env.DB.prepare("SELECT 1 x FROM categories WHERE parent_id=? UNION SELECT 1 FROM quizzes WHERE category_id=? UNION SELECT 1 FROM study_materials WHERE category_id=? UNION SELECT 1 FROM posts WHERE category_id=? LIMIT 1").bind(id, id, id, id).first()) return bad("Folder खाली नहीं है। पहले अंदर की चीज़ें हटाएँ या दूसरे folder में डालें।", 409); await env.DB.prepare("DELETE FROM products WHERE category_id=? AND id NOT IN (SELECT product_id FROM entitlements) AND id NOT IN (SELECT product_id FROM order_items)").bind(id).run(); try { await env.DB.prepare("DELETE FROM categories WHERE id=?").bind(id).run(); } catch { return bad("Folder in use (orders/purchases). Set it inactive instead.", 409); } await audit(a, "delete", "node", id); return ok(); } }
      const qs2 = path.match(/^\/api\/admin\/quizzes\/(\d+)\/settings$/);
      if (m === "PUT" && qs2) { const b = (await readBody(request)) || {}; const cntQ = (await env.DB.prepare("SELECT COUNT(*) c FROM quiz_questions WHERE quiz_id=?").bind(num(qs2[1])).first()).c; const per = num(b.total_marks) > 0 && cntQ ? num(b.total_marks) / cntQ : num(b.marks_per_question) > 0 ? num(b.marks_per_question) : 0;
        if (per > 0) { await env.DB.prepare("UPDATE quiz_questions SET marks=? WHERE quiz_id=?").bind(Math.round(per * 10000) / 10000, num(qs2[1])).run(); await env.DB.prepare("UPDATE quizzes SET total_marks=(SELECT COALESCE(SUM(marks),0) FROM quiz_questions WHERE quiz_id=?) WHERE id=?").bind(num(qs2[1]), num(qs2[1])).run(); }
        await env.DB.prepare("UPDATE quizzes SET category_id=?,min_attempt_percent=?,has_skip_option=?,instructions=?,is_free=?,negative_marks=?,duration_minutes=?,mode=?,question_seconds=? WHERE id=?").bind(b.category_id ? num(b.category_id) : null, Math.min(Math.max(Math.round(num(b.min_attempt_percent)), 0), 100), b.has_skip_option ? 1 : 0, String(b.instructions || "").slice(0, 5000) || null, b.is_free ? 1 : 0, Math.max(num(b.negative_marks), 0), Math.min(Math.max(Math.round(num(b.duration_minutes, 30)), 1), 300), b.mode === "quiz" ? "quiz" : "test", Math.min(Math.max(Math.round(num(b.question_seconds)), 0), 1800), num(qs2[1])).run();
        if (b.price_paise !== undefined) { const pr = Math.max(Math.round(num(b.price_paise)), 0), qid2 = num(qs2[1]); const ex = await env.DB.prepare("SELECT id FROM products WHERE quiz_id=?").bind(qid2).first(); const ttl = (await env.DB.prepare("SELECT title FROM quizzes WHERE id=?").bind(qid2).first()).title; if (pr > 0) { if (ex) await env.DB.prepare("UPDATE products SET price_paise=?,is_active=1,name=? WHERE id=?").bind(pr, ttl, ex.id).run(); else await env.DB.prepare("INSERT INTO products(name,kind,quiz_id,price_paise) VALUES(?,?,?,?)").bind(ttl, "test", qid2, pr).run(); } else if (ex) await env.DB.prepare("UPDATE products SET is_active=0 WHERE id=?").bind(ex.id).run(); } await audit(a, "settings", "quiz", qs2[1]); return ok(); }
      const mt = path.match(/^\/api\/admin\/materials\/(\d+)$/);
      if (mt) { const id = num(mt[1]);
        if (m === "DELETE") { await env.DB.prepare("UPDATE products SET material_id=NULL WHERE material_id=?").bind(id).run(); await env.DB.prepare("DELETE FROM study_materials WHERE id=?").bind(id).run(); await audit(a, "delete", "material", id); return ok(); }
        if (m === "PUT") { const b = (await readBody(request)) || {}; const f = String(b.file_url || "").trim(); if (!String(b.title || "").trim() || !/^https:\/\//.test(f)) return bad("Title and https file_url required"); await env.DB.prepare("UPDATE study_materials SET title=?,kind=?,description=?,file_url=?,is_free=?,status=?,category_id=? WHERE id=?").bind(String(b.title).trim(), String(b.kind || "notes").slice(0, 30), String(b.description || "").slice(0, 1000), f, b.is_free ? 1 : 0, b.status === "published" ? "published" : "draft", b.category_id ? num(b.category_id) : null, id).run(); await audit(a, "update", "material", id); return ok(); } }
      // Questions
      if (path === "/api/admin/sections" && m === "GET") return ok({ sections: (await env.DB.prepare("SELECT subject name,COUNT(*) n FROM questions GROUP BY subject ORDER BY subject").all()).results });
      if (path === "/api/admin/sections" && m === "PUT") { const b = (await readBody(request)) || {}; const from = String(b.from || ""), to = String(b.to || "").trim(); if (!from || !to || to.length > 120) return bad("नाम सही नहीं है"); const r = await env.DB.prepare("UPDATE questions SET subject=? WHERE subject=?").bind(to, from).run(); await audit(a, "rename-section", "questions", from + ">" + to); return ok({ moved: r.meta.changes }); }
      if (path === "/api/admin/sections" && m === "DELETE") { const b = (await readBody(request)) || {}; const name = String(b.name || ""); if (!name) return bad("Section चुनें"); const before = (await env.DB.prepare("SELECT COUNT(*) c FROM questions WHERE subject=?").bind(name).first()).c; await env.DB.prepare("DELETE FROM questions WHERE subject=? AND id NOT IN (SELECT question_id FROM quiz_questions) AND id NOT IN (SELECT question_id FROM attempt_answers) AND id NOT IN (SELECT question_id FROM student_bookmarks)").bind(name).run(); const left = (await env.DB.prepare("SELECT COUNT(*) c FROM questions WHERE subject=?").bind(name).first()).c; await audit(a, "delete-section", "questions", name); return ok({ deleted: before - left, kept: left }); }
      if (path === "/api/admin/questions" && m === "GET") {
        const sec = url.searchParams.get("subject") || "", q = "%" + (url.searchParams.get("q") || "") + "%", pg = Math.max(num(url.searchParams.get("page"), 1), 1);
        const r = await env.DB.prepare("SELECT * FROM questions WHERE (question LIKE ? OR subject LIKE ?) AND (?='' OR subject=?) ORDER BY id DESC LIMIT ? OFFSET ?").bind(q, q, sec, sec, Math.min(num(url.searchParams.get("limit"), 25), 200), (pg - 1) * Math.min(num(url.searchParams.get("limit"), 25), 200)).all();
        return ok({ questions: r.results, page: pg });
      }
      const qrow = (b) => { const o = { subject: String(b.subject || "").trim(), topic: String(b.topic || "").trim() || null, question: String(b.question || "").trim(), a: String(b.option_a || "").trim(), b: String(b.option_b || "").trim(), c: String(b.option_c || "").trim() || null, d: String(b.option_d || "").trim() || null, correct: String(b.correct_option || "").trim().toUpperCase(), exp: String(b.explanation || "").trim() || null, diff: ["easy", "medium", "hard"].includes(String(b.difficulty || "").toLowerCase()) ? String(b.difficulty).toLowerCase() : "medium" };
        if (!o.subject) return { error: "subject missing" }; if (!o.question) return { error: "question missing" }; if (!o.a || !o.b) return { error: "option A and B required" };
        if (!OPTS.includes(o.correct)) return { error: "correct option must be A-D" }; if (!o["abcd"[OPTS.indexOf(o.correct)]]) return { error: "correct option is empty" }; return o; };
      const ins = (o) => env.DB.prepare("INSERT INTO questions(subject,topic,question,option_a,option_b,option_c,option_d,correct_option,explanation,difficulty) VALUES(?,?,?,?,?,?,?,?,?,?)").bind(o.subject, o.topic, o.question, o.a, o.b, o.c, o.d, o.correct, o.exp, o.diff);
      if (path === "/api/admin/questions" && m === "POST") { const o = qrow((await readBody(request)) || {}); if (o.error) return bad(o.error); const r = await ins(o).run(); await audit(a, "create", "question", r.meta.last_row_id); return ok({ id: r.meta.last_row_id }, 201); }
      let mm = path.match(/^\/api\/admin\/questions\/(\d+)(\/duplicate)?$/);
      if (mm) {
        const id = num(mm[1]);
        if (m === "PUT") { const o = qrow((await readBody(request)) || {}); if (o.error) return bad(o.error); await env.DB.prepare("UPDATE questions SET subject=?,topic=?,question=?,option_a=?,option_b=?,option_c=?,option_d=?,correct_option=?,explanation=?,difficulty=? WHERE id=?").bind(o.subject, o.topic, o.question, o.a, o.b, o.c, o.d, o.correct, o.exp, o.diff, id).run(); await audit(a, "update", "question", id); return ok(); }
        if (m === "POST" && mm[2]) { await env.DB.prepare("INSERT INTO questions(subject,topic,question,option_a,option_b,option_c,option_d,correct_option,explanation,difficulty) SELECT subject,topic,question||' (copy)',option_a,option_b,option_c,option_d,correct_option,explanation,difficulty FROM questions WHERE id=?").bind(id).run(); return ok({}, 201); }
        if (m === "DELETE") { if (await env.DB.prepare("SELECT 1 x FROM quiz_questions WHERE question_id=? LIMIT 1").bind(id).first()) return bad("Question is used in a quiz. Remove it from the quiz first.", 409); await env.DB.prepare("DELETE FROM questions WHERE id=?").bind(id).run(); await audit(a, "delete", "question", id); return ok(); }
      }
      // Bulk import (client parses CSV/XLSX -> rows[])
      if (m === "POST" && path === "/api/admin/import/questions") {
        const b = await readBody(request); const rows = Array.isArray(b?.rows) ? b.rows.slice(0, 2000) : null; if (!rows) return bad("rows[] required");
        const exmap = await existingMap(env, rows.map((r) => String(r?.question || "").trim().toLowerCase())); const seen = new Set(), valid = [], errors = [];
        for (let i = 0; i < rows.length; i++) {
          const o = qrow(rows[i] || {}); if (o.error) { errors.push({ row: i + 1, error: o.error }); continue; }
          const k = o.question.toLowerCase(); if (seen.has(k)) { errors.push({ row: i + 1, error: "duplicate in file" }); continue; }
          if (exmap.has(k)) { errors.push({ row: i + 1, error: "already exists" }); continue; }
          seen.add(k); valid.push(o);
        }
        if (!b.dry_run) { for (let i = 0; i < valid.length; i += 50) await env.DB.batch(valid.slice(i, i + 50).map(ins)); await audit(a, "import", "questions", valid.length); }
        return ok({ valid: valid.length, errors, saved: !b.dry_run });
      }
      // Create-time import: file rows -> questions -> attached to quiz, section-wise
      const qimp = path.match(/^\/api\/admin\/quizzes\/(\d+)\/import$/);
      if (m === "POST" && qimp) {
        const qid = num(qimp[1]); const b = await readBody(request); const rows = Array.isArray(b?.rows) ? b.rows.slice(0, 2000) : null; if (!rows) return bad("rows[] required");
        const marks = Math.max(num(b.marks, 1), 0.25); const exmap = await existingMap(env, rows.map((r) => String(r?.question || "").trim().toLowerCase()));
        const errors = [], seen = new Set(), items = [];
        rows.forEach((r, i) => { const o = qrow({ ...(r || {}), subject: (r && (r.section || r.subject)) || "" }); if (o.error) return errors.push({ row: i + 1, error: o.error }); const k = o.question.toLowerCase(); if (seen.has(k)) return errors.push({ row: i + 1, error: "duplicate in file" }); seen.add(k); items.push({ o, id: exmap.get(k) || null }); });
        const sections = [...new Set(items.map((x) => x.o.subject))];
        if (b.dry_run) return ok({ valid: items.length, reused: items.filter((x) => x.id).length, sections: sections.map((s) => ({ name: s, count: items.filter((x) => x.o.subject === s).length })), errors, saved: false });
        const fresh = items.filter((x) => !x.id);
        for (let i = 0; i < fresh.length; i += 50) { const res = await env.DB.batch(fresh.slice(i, i + 50).map((x) => ins(x.o))); res.forEach((r, j) => { fresh[i + j].id = r.meta.last_row_id; }); }
        const base = b.mode === "replace" ? 0 : (await env.DB.prepare("SELECT COALESCE(MAX(question_order),-1)+1 n FROM quiz_questions WHERE quiz_id=?").bind(qid).first()).n;
        const ordered = sections.flatMap((s) => items.filter((x) => x.o.subject === s));
        const st = ordered.map((x, i) => env.DB.prepare("INSERT OR IGNORE INTO quiz_questions(quiz_id,question_id,question_order,marks,section) VALUES(?,?,?,?,?)").bind(qid, x.id, base + i, marks, x.o.subject));
        if (b.mode === "replace") await env.DB.prepare("DELETE FROM quiz_questions WHERE quiz_id=?").bind(qid).run();
        for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
        await env.DB.prepare("UPDATE quizzes SET total_marks=(SELECT COALESCE(SUM(marks),0) FROM quiz_questions WHERE quiz_id=?) WHERE id=?").bind(qid, qid).run();
        await audit(a, "import-attach", "quiz", qid); return ok({ valid: items.length, reused: items.length - fresh.length, errors, saved: true });
      }
      const qsx = path.match(/^\/api\/admin\/quizzes\/(\d+)\/sections$/);
      if (qsx) {
        const qid = num(qsx[1]); const SEC = "COALESCE(section,(SELECT subject FROM questions WHERE questions.id=quiz_questions.question_id))";
        if (m === "GET") return ok({ sections: (await env.DB.prepare("SELECT COALESCE(x.section,q.subject) name,COUNT(*) n FROM quiz_questions x JOIN questions q ON q.id=x.question_id WHERE x.quiz_id=? GROUP BY COALESCE(x.section,q.subject) ORDER BY MIN(x.question_order)").bind(qid).all()).results });
        const b = (await readBody(request)) || {};
        if (m === "PUT") { const from = String(b.from || ""), to = String(b.to || "").trim(); if (!from || !to || to.length > 120) return bad("नया नाम लिखें"); await env.DB.prepare(`UPDATE quiz_questions SET section=? WHERE quiz_id=? AND ${SEC}=?`).bind(to, qid, from).run(); await resequence(env, qid); await audit(a, "rename-section", "quiz", qid); return ok(); }
        if (m === "DELETE") { const nm2 = String(b.name || ""); if (!nm2) return bad("Section चुनें"); await env.DB.prepare(`DELETE FROM quiz_questions WHERE quiz_id=? AND ${SEC}=?`).bind(qid, nm2).run(); await env.DB.prepare("UPDATE quizzes SET total_marks=(SELECT COALESCE(SUM(marks),0) FROM quiz_questions WHERE quiz_id=?) WHERE id=?").bind(qid, qid).run(); await resequence(env, qid); await audit(a, "delete-section", "quiz", qid); return ok(); }
      }
      if (path === "/api/admin/subscription") {
        const setKV = (k, v) => env.DB.prepare("INSERT INTO site_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at").bind(k, String(v), now()).run();
        if (m === "GET") return ok({ settings: Object.fromEntries((await env.DB.prepare("SELECT key,value FROM site_settings WHERE key LIKE 'sub_%'").all()).results.map((r) => [r.key, r.value])), subscribers: (await env.DB.prepare("SELECT s.status,s.current_end,s.cancel_requested,u.name,u.email FROM subscriptions s JOIN users u ON u.id=s.user_id ORDER BY s.id DESC LIMIT 100").all()).results });
        const b = (await readBody(request)) || {};
        if (m === "POST") {
          if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return bad("Razorpay keys set नहीं हैं", 503);
          const price = Math.round(num(b.price_rupees) * 100), name = String(b.name || "Premium Monthly").trim().slice(0, 80);
          if (price < 100 || price > 10000000) return bad("कीमत ₹1 से ₹1,00,000 के बीच रखें");
          const r = await rzApi(env, "/plans", "POST", { period: "monthly", interval: 1, item: { name, amount: price, currency: "INR", description: "Full site access" } });
          if (!r.ok) { const e = await r.json().catch(() => ({})); return bad("Razorpay: " + (e.error?.description || "Plan नहीं बन पाया (Subscriptions enable हैं?)"), r.status === 401 ? 401 : 500); }
          const plan = await r.json(); await setKV("sub_plan_id", plan.id); await setKV("sub_price_paise", price); await setKV("sub_name", name); await setKV("sub_enabled", "1"); await audit(a, "create-plan", "subscription", plan.id); return ok({ plan_id: plan.id });
        }
        if (m === "PUT") { await setKV("sub_enabled", b.enabled ? "1" : "0"); await audit(a, "toggle", "subscription", b.enabled ? "on" : "off"); return ok(); }
      }
      const pmo = path.match(/^\/api\/admin\/posts\/(\d+)\/meta$/);
      if (m === "PUT" && pmo) { const b = (await readBody(request)) || {}; await env.DB.prepare("UPDATE posts SET sort_order=?,is_free=COALESCE(?,is_free) WHERE id=?").bind(Math.round(num(b.sort_order)), b.is_free === undefined ? null : (b.is_free ? 1 : 0), num(pmo[1])).run(); return ok(); }
      if (path === "/api/admin/coupons" && m === "GET") return ok({ coupons: (await env.DB.prepare("SELECT * FROM coupons ORDER BY id DESC LIMIT 200").all()).results });
      const cm = path.match(/^\/api\/admin\/coupons\/(\d+)$/);
      if (cm && m === "PUT") { const b = (await readBody(request)) || {}; await env.DB.prepare("UPDATE coupons SET is_active=? WHERE id=?").bind(b.is_active ? 1 : 0, num(cm[1])).run(); return ok(); }
      if (cm && m === "DELETE") { await env.DB.prepare("DELETE FROM coupons WHERE id=?").bind(num(cm[1])).run(); await audit(a, "delete", "coupon", cm[1]); return ok(); }
      // Quizzes
      if (path === "/api/admin/quizzes" && m === "GET") return ok({ quizzes: (await env.DB.prepare("SELECT q.*,(SELECT price_paise FROM products p WHERE p.quiz_id=q.id AND p.is_active=1 LIMIT 1) price_paise,(SELECT COUNT(*) FROM quiz_questions x WHERE x.quiz_id=q.id) question_count FROM quizzes q ORDER BY id DESC LIMIT 100").all()).results });
      const qz = (b) => { const t = String(b.title || "").trim(), s = String(b.slug || "").trim().toLowerCase(); if (!t) return { error: "Title required" }; if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(s)) return { error: "Valid slug required" }; return { t, s, cat: b.category_id ? num(b.category_id) : null, dur: Math.min(Math.max(num(b.duration_minutes, 30), 1), 300), neg: Math.max(num(b.negative_marks, 0), 0), st: ["draft", "published", "archived"].includes(b.status) ? b.status : "draft" }; };
      if (path === "/api/admin/quizzes" && m === "POST") { const o = qz((await readBody(request)) || {}); if (o.error) return bad(o.error); try { const r = await env.DB.prepare("INSERT INTO quizzes(title,slug,category_id,duration_minutes,negative_marks,status) VALUES(?,?,?,?,?,?)").bind(o.t, o.s, o.cat, o.dur, o.neg, o.st).run(); await audit(a, "create", "quiz", r.meta.last_row_id); return ok({ id: r.meta.last_row_id }, 201); } catch { return bad("Slug already exists", 409); } }
      mm = path.match(/^\/api\/admin\/quizzes\/(\d+)(\/questions)?$/);
      if (mm) {
        const id = num(mm[1]);
        if (m === "GET" && mm[2]) return ok({ question_ids: (await env.DB.prepare("SELECT question_id FROM quiz_questions WHERE quiz_id=? ORDER BY question_order").bind(id).all()).results.map((r) => r.question_id) });
        if (m === "PUT" && !mm[2]) { const o = qz((await readBody(request)) || {}); if (o.error) return bad(o.error); await env.DB.prepare("UPDATE quizzes SET title=?,slug=?,category_id=?,duration_minutes=?,negative_marks=?,status=? WHERE id=?").bind(o.t, o.s, o.cat, o.dur, o.neg, o.st, id).run(); await audit(a, "update", "quiz", id); return ok(); }
        if (m === "DELETE" && !mm[2]) { if (await env.DB.prepare("SELECT 1 x FROM attempts WHERE quiz_id=? LIMIT 1").bind(id).first()) return bad("Quiz has attempts. Archive it instead.", 409); await env.DB.prepare("DELETE FROM quizzes WHERE id=?").bind(id).run(); await audit(a, "delete", "quiz", id); return ok(); }
        if (m === "POST" && mm[2]) {
          const b = await readBody(request); const ids = [...new Set((b?.question_ids || []).map(Number).filter(Number.isInteger))].slice(0, 500); const marks = Math.max(num(b?.marks, 1), 0.25); const oldSec = new Map((await env.DB.prepare("SELECT question_id,section FROM quiz_questions WHERE quiz_id=? AND section IS NOT NULL").bind(id).all()).results.map((r) => [r.question_id, r.section]));
          await env.DB.batch([env.DB.prepare("DELETE FROM quiz_questions WHERE quiz_id=?").bind(id), ...ids.map((q, i) => env.DB.prepare("INSERT OR IGNORE INTO quiz_questions(quiz_id,question_id,question_order,marks,section) SELECT ?,id,?,?,? FROM questions WHERE id=?").bind(id, i, marks, oldSec.get(q) || null, q)), env.DB.prepare("UPDATE quizzes SET total_marks=(SELECT COALESCE(SUM(marks),0) FROM quiz_questions WHERE quiz_id=?) WHERE id=?").bind(id, id)]);
          await audit(a, "set-questions", "quiz", id); return ok();
        }
      }
      // Materials, products, coupons, doubts
      if (path === "/api/admin/materials") {
        if (m === "GET") return ok({ materials: (await env.DB.prepare("SELECT * FROM study_materials ORDER BY id DESC LIMIT 200").all()).results });
        if (m === "POST") { const b = await readBody(request) || {}; const t = String(b.title || "").trim(), f = String(b.file_url || "").trim(); if (!t || !/^https:\/\//.test(f)) return bad("Title and https file_url required"); const r = await env.DB.prepare("INSERT INTO study_materials(title,kind,description,file_url,is_free,status,category_id) VALUES(?,?,?,?,?,?,?)").bind(t, String(b.kind || "notes").slice(0, 30), String(b.description || "").slice(0, 1000), f, b.is_free === false ? 0 : 1, b.status === "published" ? "published" : "draft", b.category_id ? num(b.category_id) : null).run(); await audit(a, "create", "material", r.meta.last_row_id); return ok({ id: r.meta.last_row_id }, 201); }
      }
      if (path === "/api/admin/products") {
        if (m === "GET") return ok({ products: (await env.DB.prepare("SELECT * FROM products ORDER BY id DESC").all()).results });
        if (m === "POST") { const b = await readBody(request) || {}; const n = String(b.name || "").trim(); if (!n || num(b.price_paise) < 0) return bad("Name and price required"); const r = await env.DB.prepare("INSERT INTO products(name,kind,quiz_id,material_id,price_paise) VALUES(?,?,?,?,?)").bind(n, String(b.kind || "pdf"), b.quiz_id ? num(b.quiz_id) : null, b.material_id ? num(b.material_id) : null, Math.round(num(b.price_paise))).run(); await audit(a, "create", "product", r.meta.last_row_id); return ok({ id: r.meta.last_row_id }, 201); }
      }
      if (path === "/api/admin/coupons" && m === "POST") { const b = await readBody(request) || {}; const code = String(b.code || "").trim().toUpperCase(); if (!/^[A-Z0-9]{3,20}$/.test(code)) return bad("Code must be 3-20 letters/numbers"); try { await env.DB.prepare("INSERT INTO coupons(code,percent_off,max_uses) VALUES(?,?,?)").bind(code, Math.min(Math.max(num(b.percent_off, 10), 1), 100), b.max_uses ? num(b.max_uses) : null).run(); return ok({}, 201); } catch { return bad("Code exists", 409); } }
      if (path === "/api/admin/doubts") {
        if (m === "GET") return ok({ doubts: (await env.DB.prepare("SELECT d.id,d.message,d.reply,d.created_at,u.name FROM doubts d JOIN users u ON u.id=d.user_id ORDER BY d.id DESC LIMIT 100").all()).results });
        if (m === "PUT") { const b = await readBody(request) || {}; await env.DB.prepare("UPDATE doubts SET reply=? WHERE id=?").bind(String(b.reply || "").slice(0, 2000), num(b.id)).run(); return ok(); }
      }
    }
    return bad("API route not found", 404);
  } catch (e) {
    console.error("extra error", e);
    return bad("Internal server error", 500);
  }
}

async function scoreAttempt(env, at, answers, ts, times) {
  const qs = (await env.DB.prepare("SELECT q.id,q.correct_option,x.marks FROM quiz_questions x JOIN questions q ON q.id=x.question_id WHERE x.quiz_id=?").bind(at.quiz_id).all()).results;
  const t = times && typeof times === "object" ? times : {}; const pre = new Map((await env.DB.prepare("SELECT question_id,selected_option FROM attempt_answers WHERE attempt_id=?").bind(at.id).all()).results.map((r) => [r.question_id, r.selected_option]));
  let score = 0, correct = 0, wrong = 0, un = 0, none = 0; const rows = [];
  for (const q of qs) {
    const raw = String(pre.has(q.id) ? pre.get(q.id) || "" : answers[q.id] || "").toUpperCase(); const sel = OPTS.includes(raw) ? raw : raw === "E" ? "E" : "";
    let got = 0, okc = 0;
    if (!sel) un++; else if (sel === "E") none++; else if (sel === q.correct_option) { got = q.marks; okc = 1; correct++; } else { got = -at.negative_marks; wrong++; }
    score += got;
    rows.push(env.DB.prepare("INSERT OR IGNORE INTO attempt_answers(attempt_id,question_id,selected_option,is_correct,marks_awarded,time_spent) VALUES(?,?,?,?,?,?)").bind(at.id, q.id, sel || null, okc, got, Math.min(Math.max(Math.round(num(t[q.id])), 0), 7200)));
  }
  score = Math.round(score * 100) / 100;
  const sMs = Date.parse(String(at.started_at).includes("T") ? at.started_at : String(at.started_at).replace(" ", "T") + "Z"); const tt = Math.min(Math.max(Math.round((Date.parse(ts) - sMs) / 1000), 0), (at.duration_minutes || 0) * 60 + 120);
  const qualified = !at.min_attempt_percent || (qs.length && (100 * (correct + wrong)) / qs.length >= at.min_attempt_percent) ? 1 : 0;
  await env.DB.batch([...rows, env.DB.prepare("UPDATE attempts SET score=?,total_questions=?,correct_count=?,wrong_count=?,unattempted_count=?,none_count=?,qualified=?,time_taken=?,status='submitted',submitted_at=? WHERE id=? AND status='in_progress'").bind(score, qs.length, correct, wrong, un, none, qualified, tt, ts, at.id)]);
  return resultDetail(env, { id: at.id });
}

async function resultDetail(env, at) {
  const a = await env.DB.prepare("SELECT a.*,q.title,q.duration_minutes,q.total_marks,q.min_attempt_percent FROM attempts a JOIN quizzes q ON q.id=a.quiz_id WHERE a.id=?").bind(at.id).first();
  const items = (await env.DB.prepare("SELECT q.id,COALESCE(qq.section,q.subject) subject,q.topic,q.difficulty,q.question,q.option_a,q.option_b,q.option_c,q.option_d,q.correct_option,q.explanation,x.selected_option,x.is_correct,x.marks_awarded,x.time_spent,qq.marks FROM attempt_answers x JOIN questions q ON q.id=x.question_id LEFT JOIN quiz_questions qq ON qq.quiz_id=? AND qq.question_id=q.id WHERE x.attempt_id=?").bind(a.quiz_id, at.id).all()).results;
  const st = new Map((await env.DB.prepare("SELECT x.question_id qid,COUNT(*) total,SUM(x.is_correct) correct,SUM(CASE WHEN x.selected_option IS NOT NULL AND x.selected_option<>'E' AND x.is_correct=0 THEN 1 ELSE 0 END) wrong FROM attempt_answers x JOIN attempts t ON t.id=x.attempt_id WHERE t.quiz_id=? AND t.status='submitted' GROUP BY x.question_id").bind(a.quiz_id).all()).results.map((r) => [r.qid, r]));
  for (const i of items) {
    const s2 = st.get(i.id) || { total: 0, correct: 0, wrong: 0 }, t = s2.total || 0, pct = (n) => (t ? Math.round((100 * n) / t) : 0), cp = pct(s2.correct), wp = pct(s2.wrong);
    i.stats = { students: t, correct_pct: cp, wrong_pct: wp, skip_pct: t ? Math.max(0, 100 - cp - wp) : 0 };
    i.level = t >= 10 ? (cp >= 70 ? "easy" : cp >= 40 ? "medium" : "hard") : ["easy", "medium", "hard"].includes(i.difficulty) ? i.difficulty : "medium"; i.level_by = t >= 10 ? "data" : "admin";
  }
  const subj = {}; for (const i of items) { const s3 = (subj[i.subject] ||= { subject: i.subject, correct: 0, total: 0, score: 0, max: 0 }); s3.total++; s3.correct += i.is_correct; s3.score += i.marks_awarded; s3.max += i.marks || 0; }
  const subjects = Object.values(subj).map((s3) => ({ ...s3, score: Math.round(s3.score * 100) / 100 }));
  const isGuest = !!(await env.DB.prepare("SELECT is_guest g FROM users WHERE id=?").bind(a.user_id).first())?.g;
  const best = "SELECT t.user_id,t.score,t.time_taken,ROW_NUMBER() OVER (PARTITION BY t.user_id ORDER BY t.score DESC,t.time_taken ASC) rn FROM attempts t JOIN users g ON g.id=t.user_id WHERE t.quiz_id=? AND t.status='submitted' AND t.qualified=1 AND g.is_guest=0";
  const board = isGuest ? [] : (await env.DB.prepare(`SELECT b.user_id uid,u.name,b.score,b.time_taken FROM (${best}) b JOIN users u ON u.id=b.user_id WHERE b.rn=1 ORDER BY b.score DESC,b.time_taken ASC LIMIT 20`).bind(a.quiz_id).all()).results;
  const disp = (n) => { const p = String(n).trim().split(/\s+/); return p.length > 1 ? p[0] + " " + p[p.length - 1][0] + "." : p[0]; };
  let pS = null, pT = null, rk = 0; const leaderboard = board.map((b2, i) => { if (b2.score !== pS || b2.time_taken !== pT) { rk = i + 1; pS = b2.score; pT = b2.time_taken; } return { rank: rk, name: disp(b2.name), score: b2.score, time: b2.time_taken, me: b2.uid === a.user_id }; });
  const rank = a.qualified && !isGuest ? (await env.DB.prepare(`SELECT COUNT(*)+1 r FROM (${best}) b WHERE b.rn=1 AND b.user_id<>? AND (b.score>? OR (b.score=? AND b.time_taken<?))`).bind(a.quiz_id, a.user_id, a.score, a.score, a.time_taken).first()).r : null;
  const total = (await env.DB.prepare("SELECT COUNT(DISTINCT t.user_id) c FROM attempts t JOIN users g ON g.id=t.user_id WHERE t.quiz_id=? AND t.status='submitted' AND t.qualified=1 AND g.is_guest=0").bind(a.quiz_id).first()).c;
  const t = a.time_taken || Math.round((Date.parse(a.submitted_at) - Date.parse(String(a.started_at).includes("T") ? a.started_at : String(a.started_at).replace(" ", "T") + "Z")) / 1000);
  const attempted = a.correct_count + a.wrong_count;
  return { result: { guest: isGuest, attempt_id: a.id, title: a.title, score: a.score, total_marks: a.total_marks, percentage: a.total_marks ? Math.max(0, Math.round((1000 * a.score) / a.total_marks) / 10) : 0, correct: a.correct_count, wrong: a.wrong_count, attempted, unattempted: a.unattempted_count, none: a.none_count, total: a.total_questions, accuracy: attempted ? Math.round((1000 * a.correct_count) / attempted) / 10 : 0, seconds_taken: t, duration_minutes: a.duration_minutes, min_attempt_percent: a.min_attempt_percent, qualified: !!a.qualified, rank, participants: total, percentile: total >= 20 && rank ? Math.round((1000 * (total - rank)) / total) / 10 : null, subjects, weak_topics: subjects.filter((s3) => s3.correct / s3.total < 0.5).map((s3) => s3.subject), leaderboard }, review: items };
}

async function hmacHex(secret, data) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return Array.from(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(data))), (x) => x.toString(16).padStart(2, "0")).join("");
}
function safeEq(a, b) { let d = a.length ^ b.length; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ (b.charCodeAt(i) || 0); return d === 0; }
async function activateOrder(env, o, payId) {
  const items = (await env.DB.prepare("SELECT product_id FROM order_items WHERE order_id=?").bind(o.id).all()).results;
  await env.DB.batch([
    env.DB.prepare("UPDATE orders SET status='paid',provider_payment_id=? WHERE id=? AND status='pending'").bind(payId, o.id),
    ...items.map((i) => env.DB.prepare("INSERT OR IGNORE INTO entitlements(user_id,product_id,order_id,expires_at) SELECT ?,p.id,?,CASE WHEN c.validity_days>0 THEN datetime('now','+'||c.validity_days||' days') END FROM products p LEFT JOIN categories c ON c.id=p.category_id WHERE p.id=?").bind(o.user_id, o.id, i.product_id)),
  ]);
}

async function existingMap(env, texts) {
  const map = new Map(), uniq = [...new Set(texts.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 90) { const part = uniq.slice(i, i + 90); const r = await env.DB.prepare(`SELECT id,lower(question) q FROM questions WHERE lower(question) IN (${part.map(() => "?").join(",")})`).bind(...part).all(); r.results.forEach((x) => map.set(x.q, x.id)); }
  return map;
}

async function checkedFor(env, attemptId) {
  const r = await env.DB.prepare("SELECT x.question_id,x.selected_option,q.correct_option,q.explanation FROM attempt_answers x JOIN questions q ON q.id=x.question_id WHERE x.attempt_id=?").bind(attemptId).all();
  return Object.fromEntries(r.results.map((x) => [x.question_id, { selected: x.selected_option, correct_option: x.correct_option, explanation: x.explanation }]));
}

async function rzApi(env, path, method = "GET", body) { return fetch("https://api.razorpay.com/v1" + path, { method, headers: { "Content-Type": "application/json", Authorization: "Basic " + btoa(env.RAZORPAY_KEY_ID + ":" + env.RAZORPAY_KEY_SECRET) }, body: body ? JSON.stringify(body) : undefined }); }
function dbTime(unix) { return unix ? new Date(unix * 1000).toISOString().replace("T", " ").slice(0, 19) : null; }
async function syncSub(env, subId) {
  const r = await rzApi(env, "/subscriptions/" + subId); if (!r.ok) return null; const sv = await r.json();
  await env.DB.prepare("UPDATE subscriptions SET status=?,current_end=COALESCE(?,current_end),updated_at=? WHERE razorpay_subscription_id=?").bind(sv.status, dbTime(sv.current_end), new Date().toISOString(), subId).run(); return sv;
}
async function resequence(env, qid) {
  const rows = (await env.DB.prepare("SELECT x.question_id id,COALESCE(x.section,q.subject) sec,x.question_order o FROM quiz_questions x JOIN questions q ON q.id=x.question_id WHERE x.quiz_id=? ORDER BY x.question_order").bind(qid).all()).results;
  const first = new Map(); rows.forEach((r) => { if (!first.has(r.sec)) first.set(r.sec, r.o); });
  rows.sort((p, q) => first.get(p.sec) - first.get(q.sec) || p.o - q.o);
  const st = rows.map((r, i) => env.DB.prepare("UPDATE quiz_questions SET question_order=? WHERE quiz_id=? AND question_id=?").bind(i, qid, r.id));
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
}
