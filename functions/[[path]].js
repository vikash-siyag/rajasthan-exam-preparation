
const API = "https://rajasthan-exam-preparation-api.vsiyag2.workers.dev";
const SITE = "https://rajasthan-exam-preparation.pages.dev";

function esc(value = "") {
  return String(value).replace(/[&<>"']/g, c => ({
    "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;"
  }[c]));
}

function mdToHtml(src){const e=s=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
 const inl=s=>e(s).replace(/!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)/g,'<img src="$2" alt="$1" loading="lazy">').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g,'<a href="$2" rel="noopener">$1</a>').replace(/\*\*([^*]+)\*\*/g,"<b>$1</b>").replace(/(^|[^*])\*([^*\n]+)\*/g,"$1<i>$2</i>");
 return String(src||"").replace(/\r/g,"").split(/\n{2,}/).map(b=>{const L=b.split("\n").filter(x=>x.trim()!=="");if(!L.length)return"";
  if(/^### /.test(L[0]))return"<h3>"+inl(L[0].slice(4))+"</h3>"+(L.length>1?"<p>"+L.slice(1).map(inl).join("<br>")+"</p>":"");
  if(/^## /.test(L[0]))return"<h2>"+inl(L[0].slice(3))+"</h2>"+(L.length>1?"<p>"+L.slice(1).map(inl).join("<br>")+"</p>":"");
  if(L.every(x=>/^- /.test(x)))return"<ul>"+L.map(x=>"<li>"+inl(x.slice(2))+"</li>").join("")+"</ul>";
  if(L.every(x=>/^\d+\. /.test(x)))return"<ol>"+L.map(x=>"<li>"+inl(x.replace(/^\d+\. /,""))+"</li>").join("")+"</ol>";
  if(L.every(x=>/^> ?/.test(x)))return"<blockquote>"+L.map(x=>inl(x.replace(/^> ?/,""))).join("<br>")+"</blockquote>";
  if(L.every(x=>/^\|/.test(x))){const R=L.filter(x=>!/^\|\s*:?-+/.test(x)).map(x=>x.replace(/^\||\|$/g,"").split("|").map(c=>c.trim()));return'<div class="tw"><table>'+R.map((r,i)=>"<tr>"+r.map(c=>(i?"<td>":"<th>")+inl(c)+(i?"</td>":"</th>")).join("")+"</tr>").join("")+"</table></div>"}
  return"<p>"+L.map(inl).join("<br>")+"</p>"}).join("\n")}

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
    const [res, metaRes] = await Promise.all([fetch(API + "/api/public/posts/" + encodeURIComponent(slug)), fetch(API + "/api/public/post-meta?slug=" + encodeURIComponent(slug)).catch(() => null)]);
    const meta = metaRes && metaRes.ok ? ((await metaRes.json().catch(() => ({}))).meta || {}) : {};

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
    if (p.locked) {
      return new Response(`<!doctype html><html lang="hi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(p.title)}</title><link rel="stylesheet" href="/assets/theme.css"></head><body><main class="app" style="padding:28px;text-align:center"><h1>${esc(p.title)}</h1><p>🔒 यह chapter सिर्फ़ कोर्स खरीदने वाले विद्यार्थियों के लिए है।</p><p><a class="btn" href="/">ऐप में खोलें</a></p></main></body></html>`, { status: 200, headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    const title = p.seo_title || p.title;
    const description = p.seo_description || p.excerpt || p.title;
    const canonical = /^https:\/\//.test(meta.canonical_url || "") ? meta.canonical_url : SITE + "/" + encodeURIComponent(p.slug) + "/";
    const img = /^https:\/\//.test(meta.featured_image || "") ? meta.featured_image : "";
    const articleText = (img ? `<img src="${esc(img)}" alt="${esc(p.title)}" style="width:100%;border-radius:10px;margin-bottom:18px">` : "") + mdToHtml(p.body);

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
<meta property="og:title" content="${esc(title)}">${meta.noindex ? '<meta name="robots" content="noindex,follow">' : ""}${img ? `<meta property="og:image" content="${esc(img)}"><meta name="twitter:card" content="summary_large_image">` : ""}
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${canonical}">
<link href="https://fonts.googleapis.com/css2?family=Hind:wght@400;500;600&family=Rajdhani:wght@600;700&family=Yatra+One&display=swap" rel="stylesheet"><link rel="stylesheet" href="/assets/theme.css">
<script type="application/ld+json">${JSON.stringify(schema).replace(/</g, "\\u003c")}</script>
<style>
.article-wrap{max-width:850px;margin:45px auto;padding:0 20px}
.article-body img{max-width:100%;height:auto}.article-body h2,.article-body h3{color:#6E1F2C}.article-body blockquote{border-left:4px solid #C89B3C;margin:14px 0;padding:6px 14px;background:#faf6ea}.article-body .tw{overflow-x:auto}.article-body table{border-collapse:collapse}.article-body td,.article-body th{border:1px solid #ddd;padding:7px 10px}.article-body{font-size:17px;line-height:2;color:#383034;overflow-wrap:anywhere}
.article-meta{color:#786f73;font-size:13px}
.article-excerpt{font-size:18px;color:#786f73;line-height:1.8}
</style>
</head>
<body>
<div class="app"><div class="hd"><div class="hd-top"><div><p class="eyebrow">Rajasthan Exam Preparation</p><p class="ttl"><a href="/" style="color:inherit;text-decoration:none">राजस्थान परीक्षा तैयारी</a></p></div><a class="pill" href="/" style="text-decoration:none">← होम</a></div></div>
<main class="article-wrap">
<div class="article-meta">${esc(p.category_name || "Rajasthan Exams")}</div>
<h1>${esc(p.title)}</h1>
<p class="article-excerpt">${esc(p.excerpt)}</p>
<hr>
<div class="article-body">${articleText}</div>
<p><a href="/posts/">← सभी पोस्ट देखें</a></p>
</main>
<footer class="fl"><a href="/legal/privacy/">Privacy</a><a href="/legal/terms/">Terms</a><a href="/legal/disclaimer/">Disclaimer</a></footer></div>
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
