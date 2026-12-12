const { loadQueue } = require('./queue');

// 2026-12-06 사용자 지시("인스타 페이스북은 중복없이"): 11/6~12/6 페이스북에 경복궁 5번·제주 4번, 인스타에
// 창덕궁 후원 4번처럼 같은 주제가 반복됐다. 공유 로테이션(LRU)은 모든 플랫폼 기록을 섞어 보므로, 페이스북·
// 인스타 각자 최근 REPEAT_WINDOW_DAYS일 안에 올렸거나 올릴 예정인 주제는 후보에서 뺀다.
const REPEAT_WINDOW_DAYS = 30;
const LIVE_STATUSES = new Set(['published', 'pending', 'claimed', 'partial']);

const recentTopicsFor = (platform, { days = REPEAT_WINDOW_DAYS, now = Date.now(), queue = loadQueue() } = {}) => {
  const since = now - days * 24 * 60 * 60 * 1000;
  const used = new Set();
  for (const item of queue) {
    if (!LIVE_STATUSES.has(item.status) || !item.topic) continue;
    if (!(item.platforms || []).includes(platform)) continue;
    if (Date.parse(item.scheduledAt || item.createdAt) < since) continue;
    used.add(item.topic);
  }
  return used;
};

const withoutRecentTopics = (topics, platform, opts) => {
  const used = recentTopicsFor(platform, opts);
  return topics.filter((t) => !used.has(t.source));
};

module.exports = { recentTopicsFor, withoutRecentTopics, REPEAT_WINDOW_DAYS };

// Count confirmed KST publications separately from the next 24h of inventory.
// Include overdue work to avoid creating a new backlog at midnight.
const TARGETS = Object.freeze({ instagram: 2, facebook: 2, threads: 6 });
const { resolveGuide } = require('./guide_destination');
const { getBlogLinkForTopic } = require('../ingestion/topic_blog_links');
const hasGuide = topic => !!topic && resolveGuide({topic}, getBlogLinkForTopic).check === true;
const inventory = (platform, queue = loadQueue(), now = Date.now()) => {
  const start = Math.floor((now + 9 * 3600000) / 86400000) * 86400000 - 9 * 3600000;
  let published = 0, waiting = 0, held = 0;
  for (const item of queue) {
    if (!item.platforms?.includes(platform)) continue;
    const result = item.results?.[platform];
    if (result?.id && !result.error && !result.skipped) {
      const time = Date.parse(item.processedAt);
      if (time >= start && time <= now) published++;
      continue;
    }
    if (!['pending', 'claimed'].includes(item.status) ||
        !(Date.parse(item.scheduledAt) <= now + 86400000)) continue;
    if (!item.approved || item.guideHold || result?.skipped || result?.error ||
        (platform === 'instagram' && !item.videoUrl) ||
        !resolveGuide(item, getBlogLinkForTopic).check) {
      held++;
      continue;
    }
    waiting++;
  }
  return { published, waiting, held, coverage: published + waiting };
};
const needsPost = (p, queue, now) => !Object.hasOwn(TARGETS, p) ||
  inventory(p, queue, now).coverage < TARGETS[p];
Object.assign(module.exports, { TARGETS, inventory, needsPost, hasGuide });
