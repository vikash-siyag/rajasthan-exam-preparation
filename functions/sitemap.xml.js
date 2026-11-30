
const API = "https://rajasthan-exam-preparation-api.vsiyag2.workers.dev";
const SITE = "https://rajasthan-exam-preparation.pages.dev";

export async function onRequest() {
  try {
    const response = await fetch(API + "/api/public/posts?limit=50");
    if (!response.ok) throw new Error("Posts API unavailable");

    const data = await response.json();
    const posts = data.posts || [];

    const urls = [
      `<url><loc>${SITE}/</loc></url>`,
      `<url><loc>${SITE}/posts/</loc></url>`,
      `<url><loc>${SITE}/quiz/</loc></url>`,
      ...["privacy","terms","refund","disclaimer"].map(p => `<url><loc>${SITE}/legal/${p}/</loc></url>`),
      ...posts.map(post => {
        const loc = SITE + "/" + encodeURIComponent(post.slug) + "/";
        const lastmod = post.published_at
          ? `<lastmod>${new Date(post.published_at).toISOString()}</lastmod>`
          : "";
        return `<url><loc>${loc}</loc>${lastmod}</url>`;
      })
    ];

    return new Response(
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join("")}</urlset>`,
      {
        headers: {
          "Content-Type": "application/xml; charset=utf-8",
          "Cache-Control": "public, max-age=300"
        }
      }
    );
  } catch {
    return new Response("Sitemap temporarily unavailable", { status: 503 });
  }
}
