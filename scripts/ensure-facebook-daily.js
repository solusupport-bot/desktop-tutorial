#!/usr/bin/env node
// 2026-11-09 사용자 지시: 페이스북이 가장 전환(링크 클릭)이 잘 되는 채널인데 하루 안전
// 한도(12건)의 1/4도 못 쓰고 있었다(공유 daily-auto-post 배치 4건 중 일부만 Facebook까지
// 성공) — ensure-instagram-daily.js/ensure-threads-daily.js와 같은 패턴으로, 공유 배치가
// Facebook 몫의 목표치에 못 미치면 이 스크립트가 로테이션에서 더 뽑아 채운다.
require('dotenv').config();
const log = require('../lib/logger');
const { createBudget } = require('../lib/scheduler/backfill_budget');
const { loadQueue } = require('../lib/scheduler/queue');
const { fetchKoreaTravelTopics } = require('../lib/ingestion/korea_travel');
const { pickNextTopic, loadState, saveState, rankByLeastRecentlyUsed } = require('../lib/scheduler/topic_rotation');
const { withoutRecentTopics, REPEAT_WINDOW_DAYS } = require('../lib/scheduler/platform_topic_history');
const { queueOneTopic } = require('../lib/scheduler/queue_topic');

// api_safety.js의 facebook dailyMax(12)보다 낮게 둬서 그 안전장치가 먼저 걸리지 않게 한다.
const { TARGETS, inventory, hasGuide } = require('../lib/scheduler/platform_topic_history');
const TARGET_PER_DAY = TARGETS['facebook'];
// daily-auto-post.js와 같은 이유로 실행당 1건만 — 한 번에 여러 건을 만들면 이미지/영상
// 검색과 품질 검사가 길어져 다음 예약 실행이 기존 프로세스를 죽인다.
// 2026-11-28: 사진 없는 주제는 이제 캡션 생성 전에 바로 건너뛰어 시도 비용이 작다 — 스레드와 같은 3회로(15분 예산은 그대로).
const MAX_ATTEMPTS = 3;

const canPrepare = () => inventory('facebook').nextSlot !== null;

// 2026-11-29 사용자 결정: 페이스북은 사진이 필수라 실제 장소 주제(경복궁·명동·해운대처럼
// category가 attraction인 주제)를 먼저 배정한다. placeKeyword는 검색어라 "카카오페이"·"한국 식당 팁"
// 같은 생활 정보 주제에도 붙어 있어 기준으로 쓰지 않는다(첫 적용에서 오분류 실측). 렌터카·팁 같은 생활 정보 주제도 "한 번씩은 괜찮다,
// 연속으로만 안 들어가면 된다" — 직전 페이스북 글이 생활 정보 주제였으면 이번엔 장소 주제만 고른다.
const isPlaceTopic = (topic) => Boolean(topic && topic.category === 'attraction');

const lastFacebookTopicWasPlace = (topics) => {
  const bySource = new Map(topics.map((t) => [t.source, t]));
  const queue = loadQueue();
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const item = queue[i];
    if (!(item.platforms || []).includes('facebook') || item.status === 'rejected') continue;
    const topic = bySource.get(item.topic);
    if (topic) return isPlaceTopic(topic);
  }
  return false;
};

const lastFacebookStatus = () => {
  const queue = loadQueue();
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if ((queue[i].platforms || []).includes('facebook')) return queue[i];
  }
  return null;
};

const main = async () => {
  const { published, waiting, held, coverage: have } = inventory('facebook');
  log.ok(`[facebook] KST 발행 ID 확인 ${published}, 예약·대기 ${waiting}, 보류 등 ${held}`);
  log.section(`Facebook 발행 및 대기 합계 ( ${have}/${TARGET_PER_DAY})`);
  if (!canPrepare()) {
    log.ok('현재 추가 예약 가능한 시간대가 없습니다. 실제 발행과 예약을 따로 집계합니다.');
    return;
  }

  // 2026-12-06 사용자 지시("중복없이"): 이 플랫폼에 최근 {REPEAT_WINDOW_DAYS}일 안에 올렸거나 올릴 예정인 주제는 뺀다.
  const allTopics = await fetchKoreaTravelTopics();
  const topics = withoutRecentTopics(allTopics, 'facebook').filter(t => hasGuide(t.source));
  log.ok(`최근 ${REPEAT_WINDOW_DAYS}일 facebook 주제 제외: 후보 ${topics.length}/${allTopics.length}개`);
  if (!topics.length) {
    log.warn('최근에 안 올린 주제가 없어 이번 실행은 건너뜁니다 — 중복 발행 금지.');
    return;
  }
  const attempted = new Set();
  let attempts = 0;
  const budget = createBudget(15);
  let timedOut = false;
  while (canPrepare() && attempts < MAX_ATTEMPTS && !budget.exhausted()) {
    const previousId = lastFacebookStatus()?.id;
    const before = loadState().history;
    const remaining = rankByLeastRecentlyUsed(topics, before)
      .map(entry => entry.topic).filter(t => !attempted.has(t.source));
    if (!remaining.length) break;
    attempts += 1;
    // 생활 정보 주제는 직전 페이스북 글이 장소 주제였고 이번 실행의 첫 시도일 때만 허용한다
    // (그 시도가 사진 없음으로 떨어지면 나머지 시도는 장소 주제로).
    const allowLifeTopic = attempts === 1 && lastFacebookTopicWasPlace(allTopics);
    const topicAndSeed = pickNextTopic(remaining, 'facebook-fill', allowLifeTopic ? {} : { prefer: isPlaceTopic });
    attempted.add(topicAndSeed.topic.source);
    log.ok(`시도 ${attempts}/${MAX_ATTEMPTS}${isPlaceTopic(topicAndSeed.topic) ? ' [장소]' : ' [생활 정보]'}: ${topicAndSeed.topic.source}`);
    try {
      const run = await budget.withinBudget(queueOneTopic(topicAndSeed, [0, 24], ['facebook']), topicAndSeed.topic.source);
      if (run.timedOut) {
        // 끝내지 못한 주제는 "쓴 것"으로 남기지 않는다 — 다음 실행에서 다시 후보가 된다.
        const state = loadState();
        state.history = before;
        saveState(state);
        timedOut = true;
        break;
      }
    } catch (err) {
      const state = loadState();
      state.history = before;
      saveState(state);
      throw err;
    }
    const latest = lastFacebookStatus();
    if (!latest || latest.id === previousId) {
      log.warn('[facebook] 이번 후보는 큐에 추가되지 않았습니다. 위의 미디어·검수 기록을 확인하세요.');
    } else if (latest.status === 'rejected') {
      log.warn(`반려(${latest.rejectedBy || latest.rejectReason || '사유 미상'}) — 다음 후보로 넘어갑니다.`);
    }
  }

  const after = inventory('facebook');
  log.ok('[facebook] KST 발행 ID ' + after.published + '/' + TARGET_PER_DAY +
    ', 당일 대기 ' + after.waiting + ', 다음날 예약 ' + after.tomorrow + ', 보류 ' + after.held);
  if (after.coverage < TARGET_PER_DAY) log.warn('[facebook] 당일 부족 ' + (TARGET_PER_DAY - after.coverage) + '건');
};

if (require.main === module) main().then(() => process.exit(0)).catch((err) => {
  log.err(`Facebook 하루 목표 보충 실패: ${err.message}`);
  process.exit(1);
});

module.exports = { isPlaceTopic, lastFacebookTopicWasPlace };
