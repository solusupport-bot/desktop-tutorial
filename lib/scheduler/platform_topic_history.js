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
