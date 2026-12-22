'use strict';
const fs=require('node:fs');
const {execFileSync}=require('node:child_process');
const {createHash}=require('node:crypto');
const {inspect,claim,day}=require('./policy');
const {catalog,keywords,ask,article,prepare}=require('./catalog');
const {connect}=require('./channels');
const read=path=>JSON.parse(fs.readFileSync(path,'utf8'));
const ledger='data/korea_reply_state.json';
function save(state){
  const next=JSON.stringify(state,null,2)+'\n';
  if(fs.readFileSync(ledger,'utf8')===next)return;
  fs.writeFileSync(ledger,next);
  const git=(...args)=>execFileSync('git',args,{stdio:'pipe',timeout:30000});
  git('add','--',ledger);
  git('-c','user.name=Land in Korea','-c','user.email=actions@github.com','commit','-m','chore: record Korea reply decisions','--only','--',ledger);
  // A stale runner loses this fast-forward race BEFORE the outbound API call.
  git('push','origin','HEAD:refs/heads/main');
}
function liveAllowed(env,args,enabled){
  return enabled===true&&args.includes('--live')&&env.GITHUB_ACTIONS==='true'&&
    env.GITHUB_REPOSITORY==='solusupport-bot/desktop-tutorial'&&env.GITHUB_REF==='refs/heads/main'&&
    (['schedule','workflow_dispatch'].includes(env.GITHUB_EVENT_NAME) ||
      (env.GITHUB_EVENT_NAME==='push' && env.REPLY_START_PARENT==='64356c6b30746250ca91686e281e6d1c8bdfef1b' && env.GITHUB_RUN_ATTEMPT==='1' &&
       env.GITHUB_WORKFLOW==='Land in Korea direct replies'))&&!args.includes('--dry-run');
}
function summarize(line){
  console.log(line);
  if(process.env.REPLY_REPORT_FILE)fs.appendFileSync(process.env.REPLY_REPORT_FILE,line+'\n');
  if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,line+'\n\n');
}
async function processInbox({p,client,items,now,state,live,saveState,allowed,old,ai,fetchArticle,report,record}){
  const list=await client.list();
  const counts={};
  let candidate, sourceBlocked=false;
  const key=q=>createHash('sha256').update(p+':'+q.id).digest('hex');
  const count=name=>counts[name]=(counts[name]||0)+1;
  const hold=(q,reason)=>{
    count(reason);
    if(!q.id)return;
    const id=key(q);
    state.review[id]={platform:p,reason,at:state.review[id]?.at||now};
  };
  for(const q of list.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time))){
    if(old.has(q.id)||state.rows.some(r=>r.id===key(q))){count('previous');continue;}
    const ctx=inspect(q,now);
    if(!ctx){
      if(q.author!==q.self&&/[?？]|請問|请问|ですか|ますか/.test(q.text||'')&&now-Date.parse(q.time)<7*day)hold(q,'review');
      else count('excluded');
      continue;
    }
    if(sourceBlocked||candidate||!allowed||state.rows.some(r=>r.platform===p&&r.state!=='sent')){hold(q,'waiting');continue;}
    let d;
    try {d=await prepare(ctx,q.parent,items,p,ai,fetchArticle);}
    catch(e){hold(q,'source-error');if(e.response?.status===429)sourceBlocked=true;continue;}
    if(!d){hold(q,'unverified');continue;}
    const max=p==='bluesky'?300:500;
    if([...d.text].length+(q.acct?.length||0)+2>max){hold(q,'length');continue;}
    const row=claim(p,q,d,state.rows,now);
    if(!row){hold(q,'limited');continue;}
    candidate={q,d,row};
    count('ready');
  }
  report(p+' inbox '+list.length+' '+JSON.stringify(counts));
  if(!live)return candidate?.d;
  if(!candidate){saveState(state);return;}
  const {q,d,row}=candidate;
  delete state.review[row.id];
  row.run=process.env.GITHUB_RUN_ID;
  row.lang=d.lang;
  row.link=d.text.includes('https://landinkorea.com/posts/');
  state.rows.push(row);
  saveState(state);
  let receipt;
  try{
    receipt=await client.send(q,d);
    if(!receipt)throw Error('unconfirmed');
  }catch(error){
    record(false);
    report(p+' delivery unconfirmed. Channel locked for manual reconciliation.');
    throw error;
  }
  row.state='sent';
  row.sentAt=Date.now();
  row.receipt=createHash('sha256').update(String(receipt)).digest('hex');
  saveState(state);
  record(true);
  report(p+' sent '+d.lang);
}
async function main(group){
  const http=require('axios');
  const {canPublishNow,recordPublishResult}=require('../scheduler/api_safety');
  const {isPlatformPaused}=require('../scheduler/paused_platforms');
  const {isHalted,checkAndHalt}=require('../scheduler/engagement_halt');
  const config=read('data/korea_reply_config.json');
  const live=liveAllowed(process.env,process.argv,config.enabled);
  const now=Date.now(),items=catalog(read('data/topic_blog_links.json'));
  const state=read(ledger);
  if(!Array.isArray(state.rows)||!state.review||!items.length)throw Error('state');
  state.rows=state.rows.filter(r=>r.state!=='sent'||now-r.at<30*day);
  for(const [id,r] of Object.entries(state.review))if(now-r.at>30*day)delete state.review[id];
  const ai=(s,x)=>ask(http,s,x);
  const i=process.argv.indexOf('--platform');
  const platforms=group==='social'?['bluesky','mastodon'].filter(p=>i===-1||['all',p].includes(process.argv[i+1])):group==='meta'?['facebook','instagram']:[group];
  summarize('Land in Korea '+(live?'LIVE':'PREVIEW')+' | guides '+items.length);
  let words;
  for(const p of platforms){
    if(!config.channels.includes(p)||isPlatformPaused(p)||isHalted(p)){summarize(p+' paused');continue;}
    const key=p+(['threads','facebook','instagram'].includes(p)?'_reply':'_comment');
    try{
      const client=await connect(p,http);
      if(client.search){
        try{
          words ||= await keywords(items,Math.floor(now/1200000),ai);
          for(const word of new Set(words))summarize(p+' search '+word+' = '+await client.search(word));
        }catch(e){
          summarize(p+' search unavailable '+(e.response?.status||'source'));
          if(e.response?.status===429)throw e;
        }
      }
      const path={threads:'thread_reply_log',facebook:'facebook_reply_log'}[p]||'engagement_log';
      const log=read('data/'+path+'.json');
      const old=new Set(log.repliedCommentIds||log[p]?.seen||[]);
      const d=await processInbox({p,client,items,now,state,live,saveState:save,allowed:canPublishNow(key).allowed,
        old,ai,fetchArticle:s=>article(s,http),report:summarize,record:success=>recordPublishResult(key,success)});
      if(!live&&d)summarize(p+' preview ready '+d.lang+' '+d.slug);
    }catch(e){
      const status=e.response?.status;
      const msg=String(e.response?.data?.error?.message||e.response?.data?.error||e.response?.data?.message||'');
      if(live&&(status===429||/captcha|suspicious|unusual activity|action blocked|automated|bot detect|restricted|locked|suspended/i.test(msg)))checkAndHalt(p,'action blocked - review required');
      summarize(p+' failed '+(status||(e.message==='missing credentials'?'missing credentials':'connection or state'))+' | code '+(Number(e.response?.data?.error?.code)||'-')+' | no retries');
      process.exitCode=1;
      if(state.rows.some(r=>r.state==='pending'&&r.at===now))break;
    }
  }
}
function run(group){
  main(group).catch(()=>{console.error('Reply job stopped safely. Check configuration and state.');process.exitCode=1;});
}
module.exports={processInbox,run,liveAllowed,save};
