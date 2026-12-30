// Tải lịch kinh tế, đơn trợ cấp thất nghiệp và tồn kho dầu thô, ghi vào data.json.
// Nguồn nào lỗi thì giữ số cũ và ghi lý do vào "errors".
import {readFile,writeFile,mkdir,access} from 'node:fs/promises';

async function load(url){
 const r=await fetch(url,{signal:AbortSignal.timeout(30000),headers:{'User-Agent':'Mozilla/5.0'}});
 // Ghi mã lỗi của EIA (không ghi địa chỉ vì có chứa khóa).
 if(!r.ok){const code=((await r.text()).match(/API_KEY_[A-Z_]+/)||[])[0];throw new Error('HTTP '+r.status+(code?' '+code:'')+(url.includes('api.eia.gov')?' (API)':''))}
 return r.text();
}
const num=(v,d=2)=>v.toFixed(d).replace('.',',');
const day=s=>s.slice(8,10)+'/'+s.slice(5,7)+'/'+s.slice(0,4);

async function calendar(){
 const raw=JSON.parse(await load('https://nfs.faireconomy.media/ff_calendar_thisweek.json'));
 if(!Array.isArray(raw)||!raw.length)throw new Error('format');
 return raw.map(({title,country,date,impact,forecast,previous})=>({title,country,date,impact,forecast,previous}));
}
async function claims(){
 const from=new Date(Date.now()-120*86400000).toISOString().slice(0,10);
 const rows=(await load('https://fred.stlouisfed.org/graph/fredgraph.csv?id=ICSA&cosd='+from)).trim().split('\n').slice(1).map(l=>l.split(',')).map(c=>[c[0],Number(c[1])]).filter(p=>p[1]>0);
 if(rows.length<2)throw new Error('format');
 const a=rows.at(-1),b=rows.at(-2);
 return {id:'claims',title:'Đơn trợ cấp thất nghiệp',value:Math.round(a[1]/1000)+' nghìn',date:'Tuần kết thúc '+day(a[0]),text:'Kỳ trước '+Math.round(b[1]/1000)+' nghìn.'};
}
async function crude(){
 // Có khóa EIA (Secrets: EIA_API_KEY) thì dùng API chính thức; chưa có thì đọc trang web.
 const key=(process.env.EIA_API_KEY||'').trim();
 if(key){
  const d=JSON.parse(await load('https://api.eia.gov/v2/seriesid/PET.WCESTUS1.W?api_key='+encodeURIComponent(key)));
  const p=(d.response?.data||[]).map(x=>[x.period,Number(x.value)]).filter(x=>x[1]>0).sort((m,n)=>m[0].localeCompare(n[0]));
  return card(p);
 }
 const html=await load('https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=WCESTUS1&f=W');
 const points=[];
 for(const row of html.split(/<tr[\s>]/i)){
  const head=/class=["']B6["'][^>]*>(?:\s|&nbsp;)*(\d{4})-/.exec(row);if(!head)continue;
  for(const m of row.matchAll(/class=["']B5["'][^>]*>(?:\s|&nbsp;)*(\d\d)\/(\d\d)(?:\s|&nbsp;)*<\/td>\s*<td[^>]*class=["']B3["'][^>]*>(?:\s|&nbsp;)*([\d,]+)/g))points.push([head[1]+'-'+m[1]+'-'+m[2],Number(m[3].replace(/,/g,''))]);
 }
 return card(points);
}
function card(points){
 if(points.length<2)throw new Error('format');
 const a=points.at(-1),d=(a[1]-points.at(-2)[1])/1000;
 return {id:'crude',title:'Tồn kho dầu thô Mỹ (EIA)',value:num(a[1]/1000,1)+' triệu thùng',date:'Tuần kết thúc '+day(a[0]),text:(d>=0?'TĂNG ':'GIẢM ')+num(Math.abs(d),1)+' triệu thùng so với tuần trước.'};
}

let old={};try{old=JSON.parse(await readFile('data.json','utf8'))}catch{}
const out={calendar:old.calendar||[],calendarAt:old.calendarAt||null,results:old.results||[],errors:{}};
try{const events=await calendar();if(JSON.stringify(events)!==JSON.stringify(out.calendar)||Date.now()-Date.parse(out.calendarAt||0)>86400000){out.calendar=events;out.calendarAt=new Date().toISOString()}}catch(e){out.errors.calendar=e.message}
for(const [id,run] of [['claims',claims],['crude',crude]]){
 try{const value=await run();out.results=out.results.filter(r=>r.id!==id).concat(value)}catch(e){out.errors[id]=e.message}
}
out.results.sort((a,b)=>a.id.localeCompare(b.id));
await writeFile('data.json',JSON.stringify(out,null,1)+'\n');
console.log('events',out.calendar.length,'results',out.results.map(r=>r.id).join(','),'errors',JSON.stringify(out.errors));

// Tin EIA và USDA (nội dung được đăng lại): hai nơi này từ chối máy chủ web, nên tải hộ ở đây vào thư mục news/.
const AGENT='VNCRadar/1.0 (+https://vncdautuhanghoa.com)';
const FEEDS=['https://www.eia.gov/rss/todayinenergy.xml','https://www.eia.gov/rss/press_rss.xml','https://www.usda.gov/rss/latest-releases.xml'];
const slug=url=>url.replace(/^https:\/\/(www\.)?/,'').replace(/[^a-z0-9]+/gi,'-');
async function page(url){const r=await fetch(url,{redirect:'manual',signal:AbortSignal.timeout(30000),headers:{'User-Agent':AGENT}});if(!r.ok)throw new Error('HTTP '+r.status);return r.text()}
function articleLink(raw){let u;try{u=new URL(raw)}catch{return null}
 if(u.hostname==='www.eia.gov'&&u.pathname==='/todayinenergy/detail.php')return u.origin+u.pathname+'?id='+u.searchParams.get('id');
 if(u.hostname==='www.eia.gov'&&/^\/pressroom\/releases\/press\d+\.php$/.test(u.pathname))return u.origin+u.pathname;
 if(u.hostname==='www.usda.gov'&&u.pathname.startsWith('/about-usda/news/press-releases/'))return u.origin+u.pathname;
 return null}
// Chỉ giữ tiêu đề, ngày và phần thân bài để kho không phình to.
function block(html,marker){const m=marker.exec(html);if(!m)return '';let depth=1;const rest=html.slice(m.index+m[0].length),tags=/<\/?div\b[^>]*>/gi;let t;while((t=tags.exec(rest))){depth+=t[0].startsWith('</')?-1:1;if(depth===0)return m[0]+rest.slice(0,t.index)+'</div>'}return ''}
function trim(html){const body=block(html,/<div\b[^>]*class=["'][^"']*\b(?:tie-article|main_col|field--body)\b[^"']*["'][^>]*>/i);if(!body)throw new Error('format');
 const meta=html.match(/<meta\b[^>]*property=["']og:(?:title|image)["'][^>]*>/gi)||[];
 const date=html.match(/<time\b[^>]*datetime=[^>]*>[\s\S]*?<\/time>/i)?.[0]||html.match(/<(span|p)[^>]*class=["']date["'][^>]*>[\s\S]*?<\/\1>/i)?.[0]||'';
 return meta.join('')+date+body}
await mkdir('news',{recursive:true});
const errors={};
for(const feed of FEEDS){
 let xml;try{xml=await page(feed);if(!/<item[\s>]/i.test(xml))throw new Error('format');await writeFile('news/'+slug(feed),xml)}catch(e){errors[feed]=e.message;continue}
 const links=[...xml.matchAll(/<item[\s>][\s\S]*?<link>([\s\S]*?)<\/link>/gi)].map(m=>articleLink(m[1].replace(/<!\[CDATA\[|\]\]>/g,'').replace(/&amp;/g,'&').trim())).filter(Boolean).slice(0,15);
 for(const url of links){const file='news/'+slug(url);try{await access(file);continue}catch{}
  try{await writeFile(file,trim(await page(url)))}catch(e){errors[url]=e.message}}
}
await writeFile('news/errors.json',JSON.stringify(errors,null,1)+'\n');
console.log('news errors',JSON.stringify(errors));
