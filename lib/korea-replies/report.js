'use strict';
const fs=require('node:fs');
const names={facebook:'Facebook',instagram:'Instagram',threads:'Threads',bluesky:'Bluesky',mastodon:'Mastodon'};
function render(state, lines, run, now){
  const sent=state.rows.filter(r=>r.state==='sent'&&r.receipt);
  const current=sent.filter(r=>r.run===run);
  const out=['## 랜드인코리아 댓글 실적','',
    '한국 시간 '+new Date(now+9*3600000).toISOString().slice(0,16).replace('T',' '),
    '','이번 실행에서 확인한 발송 **'+current.length+'건**, 그중 홈페이지 링크 포함 **'+current.filter(r=>r.link).length+'건**','',
    '|채널|수신함 조회 항목|이번 발송|최근 24시간 발송|보류 기록|상태|','|---|---:|---:|---:|---:|---|'];
  for(const [p,name] of Object.entries(names)){
    const own=lines.filter(l=>l.startsWith(p+' '));
    const inbox=own.find(l=>l.startsWith(p+' inbox '))?.split(' ')[2];
    const counts=own.find(l=>l.startsWith(p+' inbox '))?.match(/\{.*\}/)?.[0];
    const n=counts?JSON.parse(counts):{};
    const reasons=[];
    if(state.rows.some(r=>r.platform===p&&r.state==='pending'))reasons.push('발송 미확정');
    if(own.some(l=>l.startsWith(p+' failed ')))reasons.push('오류');
    if(own.some(l=>l.startsWith(p+' paused')))reasons.push('중지');
    if(own.some(l=>l.includes('search unavailable')))reasons.push('검색 실패');
    if(own.includes(p+' public-only'))reasons.push('공개 답글만');
    for(const [key,label] of Object.entries({unverified:'근거 부족',review:'검토 필요',limited:'한도·중복',waiting:'대기','source-error':'자료 조회 오류',length:'길이 초과',excluded:'대상 외',previous:'기처리'})){
      if(n[key])reasons.push(label+' '+n[key]);
    }
    const count=rows=>rows.filter(r=>r.platform===p).length;
    out.push('|'+[name,inbox??'미확인',count(current),count(sent.filter(r=>now-(r.sentAt??r.at)<86400000)),count(Object.values(state.review)),reasons.join(', ')||(inbox?'조회 완료':'미확인')].join('|')+'|');
  }
  out.push('','수신함에는 이전 조회 항목도 포함됩니다. 보류 기록은 중복을 제거한 저장 건수입니다. 링크 수는 방문자 수와 별개입니다.','');
  return out.join('\n');
}
if(require.main===module){
 const state=JSON.parse(fs.readFileSync('data/korea_reply_state.json','utf8'));
 const file=process.env.REPLY_REPORT_FILE;
 const lines=file&&fs.existsSync(file)?fs.readFileSync(file,'utf8').split('\n'):[];
 const md=render(state,lines,process.env.GITHUB_RUN_ID,Date.now());
 console.log(md);
 if(process.env.GITHUB_STEP_SUMMARY)fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY,md);
}
module.exports={render};
