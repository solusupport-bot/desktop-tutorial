'use strict';
const fs = require('node:fs');
const {checkLiveGuide} = require('../lib/scheduler/guide_destination');
const candidates = 'data/channel_candidates.json';
const ledger = 'data/telegram_delivery.json';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (file,data) => fs.writeFileSync(file, JSON.stringify(data,null,2)+'\n');
const day = () => new Date(Date.now()+9*3600000).toISOString().slice(0,10);
const clean = text => String(text||'').replace(/<[^>]*>/g,'').replace(/&amp;/g,'&').replace(/&#(?:x27|39);/g,"'").replace(/&quot;/g,'"').replace(/\s+/g,' ').trim();
function build(slug, html) {
  if (!/^korea-[a-z0-9-]+$/.test(slug)) return;
  const title = clean(html.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1]);
  const meta = (html.match(/<meta\b[^>]+>/gi)||[]).find(t=>/\bname=["']description["']/i.test(t));
  const summary = clean(meta?.match(/\bcontent=(["'])(.*?)\1/i)?.[2]);
  if (title.length<10 || title.length>145 || summary.length<40 || summary.length>400 || /https?:\/\/|@\w/.test(title+summary)) return;
  const article='https://landinkorea.com/posts/'+slug;
  const links={};
  for (const p of ['telegram','pinterest','whatsapp','line','x','linkedin']) {
    links[p]=article+'?utm_source='+p+'&utm_medium=social&utm_campaign=guide_discovery';
  }
  return {slug,title,summary,links};
}
async function probe(slug) {
  if (!/^korea-[a-z0-9-]+$/.test(slug)) return;
  let html;
  const ok=await checkLiveGuide('https://landinkorea.com/posts/'+slug,async (url,opts)=>{
    const response=await require('axios').get(url,opts);
    html=response.data;
    return response;
  });
  return ok && build(slug,html);
}
async function prepare() {
  const date=day();
  const current=read(candidates);
  if (current.date===date && current.guides.length>=5) return;
  const pool=[...new Set(Object.values(read('data/topic_blog_links.json')))].filter(x=>/^korea-[a-z0-9-]+$/.test(x)).sort();
  const offset=Math.floor(Date.parse(date)/86400000)*7 % pool.length;
  const guides=[];
  for (const slug of pool.slice(offset).concat(pool.slice(0,offset)).slice(0,15)) {
    try { const entry=await probe(slug); if (entry) guides.push(entry); }
    catch { console.warn('Guide temporarily unavailable:',slug); }
    if(guides.length===5) break;
  }
  if(!guides.length) throw Error('No verified guides');
  if(current.date!==date || guides.length>current.guides.length) write(candidates,{date,guides});
}
function choose(list,history,date) {
  if(list.date!==date || history.some(h=>h.date===date || h.status!=='sent')) return;
  return list.guides.find(g=>!history.some(h=>h.slug===g.slug));
}
async function channel(api,handle) {
  if(!/^@[A-Za-z][A-Za-z0-9_]{4,31}$/.test(handle)) return false;
  const bot=await api('getMe',{});
  const chat=await api('getChat',{chat_id:handle});
  if(!bot.is_bot || chat.type!=='channel' || '@'+chat.username!==handle ||
      !/^land[\s-]*in[\s-]*korea$/i.test(chat.title||'')) return false;
  const member=await api('getChatMember',{chat_id:chat.id,user_id:bot.id});
  return member.status==='administrator' && member.can_post_messages===true ? chat.id : false;
}
async function main(action) {
  if(action==='prepare') return prepare();
  const {LIK_TELEGRAM_TOKEN:token,LIK_TELEGRAM_CHANNEL:handle,GITHUB_RUN_ID:run,GITHUB_RUN_ATTEMPT:attempt}=process.env;
  if(!token||!handle||!run||!attempt) return console.log('Telegram not configured. No send.');
  const api=async (method,data)=>{
    const result=await fetch('https://api.telegram.org/bot'+token+'/'+method,{method:'POST',redirect:'error',headers:{'Content-Type':'application/json'},body:JSON.stringify(data),signal:AbortSignal.timeout(20000)});
    const json=await result.json();
    if(!result.ok||json.ok!==true) throw Error('Channel request unsuccessful');
    return json.result;
  };
  const history=read(ledger),date=day();
  if(action==='reserve') {
    const guide=choose(read(candidates),history,date);
    if(!guide) return;
    const id=await channel(api,handle);
    if(!id) throw Error('Channel verification failed');
    history.push({date,slug:guide.slug,run,attempt,handle,id,status:'reserved'});
    return write(ledger,history);
  }
  const claim=history.at(-1);
  if(action!=='deliver'||process.env.DELIVER!=='yes'||claim?.status!=='reserved'||claim.date!==date||
    claim.run!==run||claim.attempt!==attempt||claim.handle!==handle) return;
  const guide=await probe(claim.slug);
  if(!guide || await channel(api,handle)!==claim.id) throw Error('Recheck required');
  const post=await api('sendMessage',{chat_id:claim.id,text:[guide.title,guide.summary,'Read the guide (may contain affiliate links)',guide.links.telegram].join('\n\n'),disable_notification:true,allow_paid_broadcast:false});
  if(!post.message_id||post.chat?.id!==claim.id) throw Error('Unconfirmed post');
  claim.status='sent';
  claim.url='https://t.me/'+handle.slice(1)+'/'+post.message_id;
  write(ledger,history);
}
module.exports={build,choose,channel};
if(require.main===module) main(process.argv[2]).catch(()=>{console.error('Channel check failed. Reconcile outstanding reservations before any retry.');process.exitCode=1;});
