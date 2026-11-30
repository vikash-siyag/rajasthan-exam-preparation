window.md=src=>{const e=s=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
 const inl=s=>e(s).replace(/!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)/g,'<img src="$2" alt="$1" loading="lazy">').replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]*)\)/g,'<a href="$2" rel="noopener">$1</a>').replace(/\*\*([^*]+)\*\*/g,"<b>$1</b>").replace(/(^|[^*])\*([^*\n]+)\*/g,"$1<i>$2</i>");
 return String(src||"").replace(/\r/g,"").split(/\n{2,}/).map(b=>{const L=b.split("\n").filter(x=>x.trim()!=="");if(!L.length)return"";
  if(/^### /.test(L[0]))return"<h3>"+inl(L[0].slice(4))+"</h3>"+(L.length>1?"<p>"+L.slice(1).map(inl).join("<br>")+"</p>":"");
  if(/^## /.test(L[0]))return"<h2>"+inl(L[0].slice(3))+"</h2>"+(L.length>1?"<p>"+L.slice(1).map(inl).join("<br>")+"</p>":"");
  if(L.every(x=>/^- /.test(x)))return"<ul>"+L.map(x=>"<li>"+inl(x.slice(2))+"</li>").join("")+"</ul>";
  if(L.every(x=>/^\d+\. /.test(x)))return"<ol>"+L.map(x=>"<li>"+inl(x.replace(/^\d+\. /,""))+"</li>").join("")+"</ol>";
  if(L.every(x=>/^> ?/.test(x)))return"<blockquote>"+L.map(x=>inl(x.replace(/^> ?/,""))).join("<br>")+"</blockquote>";
  if(L.every(x=>/^\|/.test(x))){const R=L.filter(x=>!/^\|\s*:?-+/.test(x)).map(x=>x.replace(/^\||\|$/g,"").split("|").map(c=>c.trim()));return'<div class="tw"><table>'+R.map((r,i)=>"<tr>"+r.map(c=>(i?"<td>":"<th>")+inl(c)+(i?"</td>":"</th>")).join("")+"</tr>").join("")+"</table></div>"}
  return"<p>"+L.map(inl).join("<br>")+"</p>"}).join("\n")};
