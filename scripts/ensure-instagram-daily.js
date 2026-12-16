#!/usr/bin/env node
// 2026-10-17/18 사용자 지시: "하루에 3개씩 꾸준하게 랜덤으로 올려라" + "인스타는 안 올라갔네".
// daily-auto-post.js는 이미 하루 3개 주제를 전체 7개 플랫폼에 동시 큐잉하지만, Instagram만
// "영상 없으면 반려"라는 하드룰 때문에 같은 날 다른 플랫폼은 성공해도 Instagram만 실패하는
// 일이 실측으로 반복됐다(2026-10-17: 3번 시도 중 1번만 성공). 이 스크립트는 오늘(UTC) Instagram
// 몫이 목표(3개)에 못 미치면, 공유 로테이션(pickNextTopic — 중복 방지)에서 다음 주제를 하나씩
// 더 뽑아 Instagram 전용으로만 큐잉을 시도한다. 영상이 없어 반려되면 그 주제는 버리고 다음
// 후보로 넘어간다 — "주제를 먼저 정하고 영상을 찾는" 게 아니라 "영상이 되는 주제가 나올 때까지
// 후보를 넘겨본다"는 점에서 CLAUDE.md의 "인스타는 영상부터" 원칙을 공유 로테이션을 건드리지
// 않고 만족시킨다. 시간은 사용자 지시대로 고정하지 않고 randomTimeInWindow가 "지금부터 오늘
// 자정까지" 중 무작위로 고른다(queue_topic.js의 window=[0,24] 클램핑 동작 재사용).
require('dotenv').config();
const log = require('../lib/logger');
const { createBudget } = require('../lib/scheduler/backfill_budget');
const { loadQueue } = require('../lib/scheduler/queue');
const { fetchKoreaTravelTopics } = require('../lib/ingestion/korea_travel');
const { pickNextTopic, loadState, saveState, rankByLeastRecentlyUsed } = require('../lib/scheduler/topic_rotation');
const { withoutRecentTopics, REPEAT_WINDOW_DAYS } = require('../lib/scheduler/platform_topic_history');
const { queueOneTopic } = require('../lib/scheduler/queue_topic');
const { findCuratedVideo } = require('../lib/ingestion/curated_video');
const { getRecentVideoUrls } = require('../lib/scheduler/topic_rotation');
const { findPartnerVideo } = require('../lib/ingestion/partner_video');

// 2026-11-04 사용자 지시 정정: Instagram은 하루 3~5건(목표 4) — daily-auto-post.js의
// 공유 배치(POSTS_PER_DAY=4)가 그대로 충족하는 경우가 많겠지만, "영상 없으면 반려" 하드룰로
// 빠지는 날을 위해 이 보충 스크립트는 남겨둔다.
const { TARGETS, inventory, hasGuide } = require('../lib/scheduler/platform_topic_history');
const TARGET_PER_DAY = TARGETS['instagram'];
// MAX_ATTEMPTS=1이던 이유(로컬 Windows 작업 스케줄러에서 다음 예약 실행이 아직
// 돌고 있던 이전 프로세스를 죽임)는 2026-10-31 GitHub Actions로 완전히 복귀하면서
// 없어졌다 — Actions는 매 실행이 독립된 VM이라 겹칠 일이 없다. 그런데 이 값은
// 그대로 1로 남아 있었고, 실측 확인(2026-11-18): 영상이 없는 주제가 며칠씩
// 연달아 뽑히면 매시간 실행마다 후보 1개만 시도하고 그대로 끝나버려(반려조차
// 안 남고 조용히 스킵) 인스타그램이 11/14부터 통째로 멈춰 있었다. 한 실행에서
// 후보를 여러 개 넘겨볼 수 있게 늘린다.
const MAX_ATTEMPTS = 5;

const canPrepare = () => inventory('instagram').nextSlot !== null;

const lastInstagramStatus = () => {
  const queue = loadQueue();
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if ((queue[i].platforms || []).includes('instagram')) return queue[i];
  }
  return null;
};

const main = async () => {
  const { published, waiting, held, coverage: have } = inventory('instagram');
  log.ok(`[instagram] KST 발행 ID 확인 ${published}, 예약·대기 ${waiting}, 보류 등 ${held}`);
  log.section(`Instagram 발행 및 대기 합계 ( ${have}/${TARGET_PER_DAY})`);
  if (!canPrepare()) {
    log.ok('현재 추가 예약 가능한 시간대가 없습니다. 실제 발행과 예약을 따로 집계합니다.');
    return;
  }

  // 2026-12-06 사용자 지시("중복없이"): 이 플랫폼에 최근 {REPEAT_WINDOW_DAYS}일 안에 올렸거나 올릴 예정인 주제는 뺀다.
  const allTopics = await fetchKoreaTravelTopics();
  const topics = withoutRecentTopics(allTopics, 'instagram').filter(t => hasGuide(t.source));
  log.ok(`최근 ${REPEAT_WINDOW_DAYS}일 instagram 주제 제외: 후보 ${topics.length}/${allTopics.length}개`);
  if (!topics.length) {
    log.warn('최근에 안 올린 주제가 없어 이번 실행은 건너뜁니다 — 중복 발행 금지.');
    return;
  }
  const attempted = new Set();
  let attempts = 0;
  const budget = createBudget(20);
  let timedOut = false;
  while (canPrepare() && attempts < MAX_ATTEMPTS && !budget.exhausted()) {
    const previousId = lastInstagramStatus()?.id;
    const before = loadState().history;
    const remaining = rankByLeastRecentlyUsed(topics, before)
      .map(entry => entry.topic).filter(t => !attempted.has(t.source));
    if (!remaining.length) break;
    attempts += 1;
    const usedVideos = getRecentVideoUrls();
    // Do not let one unavailable curated clip dominate successive runs.
    const recent = new Set(before.filter(h => h.source === 'instagram-fill' &&
      Date.now() - Date.parse(h.at) < 6 * 3600000).map(h => h.topic));
    const fresh = remaining.filter(t => !recent.has(t.source));
    const candidates = fresh.length ? fresh : remaining;
    const partnerVideoTopics = candidates.filter((t) => findPartnerVideo(t.source, usedVideos));
    const curatedTopics = candidates.filter(t => findCuratedVideo(t.source, usedVideos));
    const pool = partnerVideoTopics.length ? partnerVideoTopics : curatedTopics.length ? curatedTopics : candidates;
    const topicAndSeed = pickNextTopic(pool, 'instagram-fill');
    attempted.add(topicAndSeed.topic.source);
    log.ok(`시도 ${attempts}/${MAX_ATTEMPTS}: ${topicAndSeed.topic.source}`);
    try {
      const run = await budget.withinBudget(queueOneTopic(topicAndSeed, [0, 24], ['instagram']), topicAndSeed.topic.source);
      if (run.timedOut) {
        // 끝내지 못한 주제는 "쓴 것"으로 남기지 않는다 — 다음 실행에서 다시 후보가 된다.
        const state = loadState();
        state.history = before;
        saveState(state);
        timedOut = true;
        break;
      }
    } catch (err) {
      // 큐잉 자체가 실패하면(반려가 아니라 예외) 이 주제를 "쓴 것"으로 기록하지 않는다 —
      // 그래야 로테이션에서 공연히 건너뛰지 않고 다음 실행에서 같은 후보를 다시 시도한다.
      const state = loadState();
      state.history = before;
      saveState(state);
      throw err;
    }
    const latest = lastInstagramStatus();
    if (!latest || latest.id === previousId) {
      log.warn('[instagram] 이번 후보는 큐에 추가되지 않았습니다. 위의 미디어·검수 기록을 확인하세요.');
    } else if (latest.status === 'rejected') {
      log.warn(`반려(${latest.rejectedBy || latest.rejectReason || '사유 미상'}) — 다음 후보로 넘어갑니다.`);
    }
  }

  const after = inventory('instagram');
  log.ok('[instagram] KST 발행 ID ' + after.published + '/' + TARGET_PER_DAY +
    ', 당일 대기 ' + after.waiting + ', 다음날 예약 ' + after.tomorrow + ', 보류 ' + after.held);
  if (after.coverage < TARGET_PER_DAY) log.warn('[instagram] 당일 부족 ' + (TARGET_PER_DAY - after.coverage) + '건');
};

async function recutFacebook() {
 const {loadQueue,saveQueue}=require('../lib/scheduler/queue')
 const queue=loadQueue()
 const post=queue.find(x=>x.id==='f074fee4-e3e3-4715-8219-ff18df547024')
 if(!post||post.status!=='partial'||post.results.facebook?.id||post.results.facebook?.rejectedCut!==post.videoUrl||!post.qualityGate?.pass)return
 const source=post.sourceVideoUrl
 const music={url:'https://prod-1.storage.jamendo.com/?trackid=665882&format=mp32'}
 const fs=require('fs'), dir=fs.mkdtempSync(require('os').tmpdir()+'/blueline-')
 for(const [name,url] of [['clip',source],['audio',music.url]]) fs.writeFileSync(dir+'/'+name,(await require('axios').get(url,{responseType:'arraybuffer',timeout:50000})).data)
 require('child_process').execFileSync('ffmpeg',['-v','error','-filter_complex_threads','1','-i',dir+'/clip','-i',dir+'/audio','-i','assets/logo-mark.png','-filter_complex','[0:v]trim=duration=4.15,split=2[clean][win];[win]crop=1340:500:min(2500\\,2540-470*t-35*t*t):632,gblur=sigma=38[blur];[clean][blur]overlay=x=min(2500\\,2540-470*t-35*t*t):y=632,split=2[start][detail];[start]trim=duration=3.15,setpts=1.52*PTS,fps=30,split=2[back][scene];[back]scale=360:640:force_original_aspect_ratio=increase,crop=360:640,gblur=sigma=29,eq=brightness=-0.15,scale=1080:1920,setsar=1[b];[scene]crop=2376:2160:162:0,scale=1080:982,setsar=1[sharp];[b][sharp]overlay=0:469[wide];[detail]trim=start=3.15:end=4.12,setpts=1.95*(PTS-STARTPTS),fps=30,crop=900:1600:max(0\\,470-350*t):430,scale=1080:1920,setsar=1[close];[wide][close]concat=n=2:v=1:a=0[v];[2:v]scale=160:-1[mark];[v][mark]overlay=55:215[out]','-map','[out]','-map','1:a:0','-t','6.56','-af','afade=t=in:d=0.25,afade=t=out:st=5.7:d=0.94','-c:a','aac','-b:a','160k','-c:v','libx264','-threads','3','-crf','17','-pix_fmt','yuv420p','-movflags','+faststart',dir+'/cut.mp4'])
 const url=await require('../lib/publishing/media_host').uploadMediaFile(fs.readFileSync(dir+'/cut.mp4'),'videos/'+Date.now()+'-facebook.mp4')

 console.log('remake cut',url)
 const review=await require('../lib/media/video_storyboard').reviewTravelVideo(url,post.topic,post.text)
 if(!review.pass) throw Error(review.reason)
 console.log('remake review',review.evidence)
 post.priorCutReviews=[...(post.priorCutReviews||[]),post.results.facebook]
 post.videoUrl=url
 post.results={}
 post.status='pending'
 post.scheduledAt=new Date().toISOString()
 saveQueue(queue)
 console.log('remake queued',post.id)
}
(process.env.GITHUB_EVENT_NAME==='workflow_dispatch'?recutFacebook():main()).then(() => process.exit(0)).catch((err) => {
  log.err(`Instagram 하루 목표 보충 실패: ${err.message}`);
  process.exit(1);
});
