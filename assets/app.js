const menu=document.getElementById('menuBtn');const nav=document.getElementById('nav');if(menu&&nav){menu.addEventListener('click',()=>nav.classList.toggle('open'));nav.querySelectorAll('a').forEach(a=>a.addEventListener('click',()=>nav.classList.remove('open')))}const year=document.getElementById('year');if(year)year.textContent=new Date().getFullYear();
const latestPosts = document.getElementById("latestPosts");

if (latestPosts) {
  fetch("https://rajasthan-exam-preparation-api.vsiyag2.workers.dev/api/public/posts?limit=6")
    .then(r => r.json())
    .then(data => {
      if (!data.ok || !data.posts.length) {
        latestPosts.textContent = "नई पोस्ट जल्द प्रकाशित होंगी।";
        return;
      }

      latestPosts.innerHTML = data.posts.map(p => {
        const card = document.createElement("a");
        card.className = "exam";
        card.href = "/post/?slug=" + encodeURIComponent(p.slug);

        const title = document.createElement("b");
        title.textContent = p.title;

        const excerpt = document.createElement("small");
        excerpt.textContent = p.excerpt || "पूरी जानकारी पढ़ें";

        const link = document.createElement("strong");
        link.textContent = "Read More →";

        card.append(title, excerpt, link);
        return card.outerHTML;
      }).join("");
    })
    .catch(() => {
      latestPosts.textContent = "Posts अभी लोड नहीं हो पाईं।";
    });
}
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js');
