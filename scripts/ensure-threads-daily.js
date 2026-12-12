#!/usr/bin/env node
// 2026-11-04 사용자 지시: Threads는 하루 8~10건(목표 9), 나머지 플랫폼(공유 daily-auto-post
// 배치)은 하루 4건으로 낮춤. ensure-instagram-daily.js와 같은 패턴 — 공유 배치가 플랫폼별
// 목표에 못 미치면 이 스크립트가 Threads 몫만 로테이션에서 더 뽑아 채운다.
require('dotenv').config();
const log = require('../lib/logger');
const { createBudget } = require('../lib/scheduler/backfill_budget');
const { loadQueue } = require('../lib/scheduler/queue');
const { fetchKoreaTravelTopics } = require('../lib/ingestion/korea_travel');
const { pickNextTopic, loadState, saveState, rankByLeastRecentlyUsed } = require('../lib/scheduler/topic_rotation');
const { queueOneTopic } = require('../lib/scheduler/queue_topic');

const { TARGETS, inventory, hasGuide, withoutRecentTopics } = require('../lib/scheduler/platform_topic_history');
const TARGET_PER_DAY = TARGETS['threads'];
// daily-auto-post.js와 같은 이유로 실행당 1건만 — 한 번에 여러 건을 만들면 이미지/영상
// 검색과 품질 검사가 길어져 다음 예약 실행이 기존 프로세스를 죽인다.
// 2026-11-24: 1→3 (품질게이트 반려 한 번에 그 실행의 스레드 보충이 0건으로 끝났다). 시간 예산(15분)이 상한.
const MAX_ATTEMPTS = 3;

const canPrepare = () => inventory('threads').nextSlot !== null;

const lastThreadsStatus = () => {
  const queue = loadQueue();
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    if ((queue[i].platforms || []).includes('threads')) return queue[i];
  }
  return null;
};

const main = async () => {
  const { published, waiting, held, coverage: have } = inventory('threads');
  log.ok(`[threads] KST 발행 ID 확인 ${published}, 예약·대기 ${waiting}, 보류 등 ${held}`);
  log.section(`Threads 발행 및 대기 합계 ( ${have}/${TARGET_PER_DAY})`);
  if (!canPrepare()) {
    log.ok('현재 추가 예약 가능한 시간대가 없습니다. 실제 발행과 예약을 따로 집계합니다.');
    return;
  }

  const topics = withoutRecentTopics(await fetchKoreaTravelTopics(), 'threads').filter(t => hasGuide(t.source));
  if (!topics.length) return log.warn('Threads: 연결 가능한 새 주제 없음');
  const attempted = new Set();
  let attempts = 0;
  const budget = createBudget(15);
  let timedOut = false;
  while (canPrepare() && attempts < MAX_ATTEMPTS && !budget.exhausted()) {
    const before = loadState().history;
    const remaining = rankByLeastRecentlyUsed(topics, before)
      .map(entry => entry.topic).filter(t => !attempted.has(t.source));
    if (!remaining.length) break;
    attempts += 1;
    const topicAndSeed = pickNextTopic(remaining, 'threads-fill');
    attempted.add(topicAndSeed.topic.source);
    log.ok(`시도 ${attempts}/${MAX_ATTEMPTS}: ${topicAndSeed.topic.source}`);
    try {
      const run = await budget.withinBudget(queueOneTopic(topicAndSeed, [0, 24], ['threads']), topicAndSeed.topic.source);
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
    const latest = lastThreadsStatus();
    if (latest && latest.status === 'rejected') {
      log.warn(`반려(${latest.rejectedBy || latest.rejectReason || '사유 미상'}) — 다음 후보로 넘어갑니다.`);
    }
  }

  const after = inventory('threads');
  log.ok('[threads] KST 발행 ID ' + after.published + '/' + TARGET_PER_DAY +
    ', 당일 대기 ' + after.waiting + ', 다음날 예약 ' + after.tomorrow + ', 보류 ' + after.held);
  if (after.coverage < TARGET_PER_DAY) log.warn('[threads] 당일 부족 ' + (TARGET_PER_DAY - after.coverage) + '건');
};

main().then(() => process.exit(0)).catch((err) => {
  log.err(`Threads 하루 목표 보충 실패: ${err.message}`);
  process.exit(1);
});
