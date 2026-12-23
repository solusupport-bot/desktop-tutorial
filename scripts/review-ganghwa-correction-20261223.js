#!/usr/bin/env node
// Review only the already-corrected pending item. No publisher is imported.
const fs=require('fs');
const crypto=require('crypto');
const {runQualityGate,runHookPayoffGate,checkOpeners,recentFirstLines,checkMoneyFacts}=require('../lib/scheduler/quality_gate');
const id='5e631d93-a559-425f-8474-0608471c9366';
async function main(){
 const path='data/queue.json';const queue=JSON.parse(fs.readFileSync(path,'utf8'));
 const item=queue.find(x=>x.id===id);
 if(!item||item.status!=='pending'||Object.keys(item.results||{}).length||!item.editorialCorrection?.reviewPending){console.log('Target no longer pending correction; no change.');return;}
 if(item.approved!==false||!item.text.includes('新村駅（신촌역）')||!item.text.includes('弘大入口駅（홍대입구역）')||/広喜大|广喜大|廣喜大|next hour/.test(item.text))throw Error('Correction guard failed');
 const drafts={threads:item.text};
 const problems=[...checkOpeners(drafts,recentFirstLines(queue.filter(x=>x.id!==id))),...checkMoneyFacts(drafts,'Bus 3000: Sinchon, Hongik University, Hapjeong, then Ganghwa Terminal. Use live arrivals; there is no verified one-hour frequency.')];
 if(problems.length)throw Error(problems.join('; '));
 const quality=await runQualityGate(item.topic,item.text);
 const hook=await runHookPayoffGate(item.topic,drafts);
 const stamp=new Date().toISOString();
 item.editorialCorrection.qualityReview={quality,hook,checkedAt:stamp,textHash:crypto.createHash('sha256').update(item.text).digest('hex')};
 // Place identity/source license for the existing photograph is still unconfirmed.
 // Never convert a language repair into an unverified media approval.
 item.editorialCorrection.reviewPending=true;
 item.editorialCorrection.mediaHold='Existing Pexels pavilion photo loaded, but its specific Ganghwa location and source metadata are not verified.';
 item.approved=false;
 fs.writeFileSync(path,JSON.stringify(queue,null,2)+'\n');
 console.log(JSON.stringify({queueId:id,qualityPass:quality?.pass??null,hookPass:hook?.pass??null,approved:false,published:0,reason:'media provenance still requires verification'}));
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
