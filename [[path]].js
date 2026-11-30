
const API = "https://rajasthan-exam-preparation-api.vsiyag2.workers.dev";
const SITE = "https://rajasthan-exam-preparation.pages.dev";

function esc(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  }[c]));
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const parts = url.pathname.split("/").filter(Boolean);

  // Let normal static files and folders load normally.
  if (parts.length !== 1 || parts[0] === "admin") {
    return context.next();
  }

  const slug = parts[0];

  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
    return context.next();
  }

  try {
    const res = await fetch(API + "/api/public/posts/" + encodeURIComponent(slug));

    if (res.status === 404) {
      return context.next();
    }

    if (!res.ok) {
      return new Response("Article temporarily unavailable", { status: 503 });
    }

    const data = await res.json();
    if (!data.ok || !data.post) {
      return new Response("Article not found", { status: 404 });
    }

    const p = data.post;
    const title = p.seo_title || p.title;
    const description = p.seo_description || p.excerpt || p.title;
    const canonical = SITE + "/" + encodeURIComponent(p.slug) + "/";
    const articleText = esc(p.body).replace(/\r?\n/g, "<br>");

    const schema = {
      "@context": "https://schema.org",
      "@type": "Article",
      "headline": p.title,
      "description": description,
      "datePublished": p.published_at || undefined,
      "mainEntityOfPage": canonical,
      "publisher": {
        "@type": "Organization",
        "name": "Rajasthan Exam Preparation"
      }
    };

    const html = `<!doctype html>
<html lang="hi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="theme-color" content="#741b36">
<title>${esc(title)} | Rajasthan Exam Preparation</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="article">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<link rel="stylesheet" href="/assets/styles.css">
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, "\\u003c")}</script>
<style>
.article-wrap{max-width:850px;margin:45px auto;padding:0 20px}
.article-body{font-size:17px;line-height:2;color:#383034;overflow-wrap:anywhere}
.article-meta{color:#786f73;font-size:13px}
.article-excerpt{font-size:18px;color:#786f73;line-height:1.8}
</style>
</head>
<body>
<div class="topline">Rajasthan Exam Preparation</div>
<header class="header">
<a class="logo" href="/"><span>RE</span><b>Rajasthan Exam<small>PREPARATION PORTAL</small></b></a>
<nav><a href="/">Home</a><a href="/posts/">All Posts</a></nav>
</header>
<main class="article-wrap">
<div class="article-meta">${esc(p.category_name || "Rajasthan Exams")}</div>
<h1>${esc(p.title)}</h1>
<p class="article-excerpt">${esc(p.excerpt)}</p>
<hr>
<div class="article-body">${articleText}</div>
<p><a href="/posts/">← सभी पोस्ट देखें</a></p>
</main>
<footer><p>© Rajasthan Exam Preparation</p></footer>
</body>
</html>`;

    return new Response(html, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "public, max-age=60"
      }
    });
  } catch (error) {
    return new Response("Unable to load article", { status: 503 });
  }
}
