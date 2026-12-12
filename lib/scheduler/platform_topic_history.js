const { loadQueue } = require('./queue');
const EDITORIAL_HOLDS = require('../../data/editorial_holds.json');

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
    if (Date.parse(item.processedAt || item.scheduledAt || item.createdAt) < since) continue;
    used.add(item.topic);
  }
  return used;
};

const withoutRecentTopics = (topics, platform, opts) => {
  const used = recentTopicsFor(platform, opts);
  return topics.filter(t => !used.has(t.source));
};

module.exports = { recentTopicsFor, withoutRecentTopics, REPEAT_WINDOW_DAYS };

const TARGETS = Object.freeze({ instagram: 2, facebook: 2, threads: 6 });
const { resolveGuide } = require('./guide_destination');
const { getBlogLinkForTopic } = require('../ingestion/topic_blog_links');
const { POLICY } = require('./api_safety');
const hasGuide = topic => !!topic && resolveGuide({topic}, getBlogLinkForTopic).check === true;
const HOUR = 3600000, DAY = 24 * HOUR;
const dayStart = now => Math.floor((Number(now) + 9 * HOUR) / DAY) * DAY - 9 * HOUR;
const confirmed = r => !!r?.id && !r.error && !r.skipped && !/^mock/i.test(String(r.id));

// Match the publisher's duplicate gate before counting inventory. Future
// reservations stay untouched. They cannot satisfy a previous KST day.
function inventory(platform, queue = loadQueue(), now = Date.now()) {
  now = Number(now);
  const start = dayStart(now), end = start + DAY;
  const ids = new Set(), texts = new Set(), topics = new Set(), waitingTimes = [];
  let held = 0, tomorrow = 0, last = 0;
  const rows = queue.filter(i => i.platforms?.includes(platform));
  for (const i of rows) {
    const r = i.results?.[platform];
    if (!confirmed(r)) continue;
    const time = Date.parse(i.processedAt);
    if (time >= start && time <= now) ids.add(String(r.id));
    if (time <= now) last = Math.max(last, time);
    if (i.text) texts.add(i.text);
    if (i.topic && Date.parse(i.processedAt || i.scheduledAt) >= now - 7 * DAY) topics.add(i.topic);
  }
  for (const i of rows.filter(i => ['pending','claimed'].includes(i.status))
    .sort((a,b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt))) {
    const time = Date.parse(i.scheduledAt);
    const r = i.results?.[platform];
    if (confirmed(r) || time >= end + DAY) continue;
    if (!Number.isFinite(time) || !i.approved || i.guideHold || r?.skipped || r?.error ||
        EDITORIAL_HOLDS?.posts?.[i.id] || EDITORIAL_HOLDS?.videos?.[i.videoUrl] ||
        i.qualityGate?.failedPlatforms?.includes(platform) ||
        (['instagram','facebook'].includes(platform) && !i.videoUrl) ||
        texts.has(i.text) || topics.has(i.topic) ||
        !resolveGuide(i,getBlogLinkForTopic).check) { held++; continue; }
    if (i.topic) topics.add(i.topic);
    if (i.text) texts.add(i.text);
    if (time >= end) tomorrow++;
    else waitingTimes.push(time);
  }
  const published = ids.size, waiting = waitingTimes.length;
  const coverage = published + waiting;
  const gap = POLICY?.[platform]?.minIntervalMs || 3 * HOUR;
  // Plan the earliest free interval. The publisher still enforces the live
  // platform limits, shared Meta cooldown, approval and single-claim lock.
  let slot = Math.max(now, last + gap);
  for (const time of waitingTimes) {
    if (slot + gap <= time) break;
    slot = Math.max(slot, time) + gap;
  }
  if (platform === 'facebook') {
    if (slot < start + 7 * HOUR) slot = start + 7 * HOUR;
    if (slot >= start + 10 * HOUR && slot < start + 17 * HOUR) slot = start + 17 * HOUR;
    if (slot >= start + 20 * HOUR) slot = end;
  }
  if (slot >= end || coverage >= TARGETS[platform]) slot = null;
  // Stage at most one next-day opener after 18:00, never report it as sent today.
  if (slot === null && now >= start + 18 * HOUR && !tomorrow && waiting < TARGETS[platform]) {
    slot = end + (platform === 'facebook' ? 7 : platform === 'instagram' ? 6 : 1) * HOUR;
  }
  return { published, waiting, tomorrow, held, coverage, nextSlot: slot };
}
const needsPost = (p, queue, now) => !Object.hasOwn(TARGETS, p) ||
  inventory(p, queue, now).coverage < TARGETS[p];
Object.assign(module.exports, { TARGETS, inventory, needsPost, hasGuide });
