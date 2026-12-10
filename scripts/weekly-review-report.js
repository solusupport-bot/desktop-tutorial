#!/usr/bin/env node
// 2026-10-13 사용자 규칙: "7일간 올린 게시물을 분석해서 반응이 없으면 잘못된 부분을 찾아 수정 —
// 카피, 이미지, 게시 시간, 영상 등 모든 요소. 잘된 것을 찾아 벤치마킹하는 것도 잊지 말 것."
// 이 스크립트는 그 분석의 재료만 만든다(판단·수정은 ops/local-cron/weekly-review.ps1이 부르는
// Claude 세션이 한다). 지난 7일 발행 글마다 요소(유형·시간·미디어·첫 줄·끝 줄)와 성과를 묶어
// data/weekly_reviews/YYYY-MM-DD.md로 남긴다.
// 실행: node scripts/weekly-review-report.js [일수=7]
const fs = require('fs');
const path = require('path');

const DAYS = Number(process.argv[2]) || 7;
const queue = require('../data/queue.json');
const insights = require('../data/collected_insights.json');

const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET = 9 * 60 * 60 * 1000;
const endExclusive = Math.floor((Date.now() + KST_OFFSET) / DAY_MS) * DAY_MS - KST_OFFSET;
const since = endExclusive - DAYS * DAY_MS;
const kstDate = (time) => new Date(time + KST_OFFSET).toISOString().slice(0, 10);
const period = `${kstDate(since)} ~ ${kstDate(endExclusive - 1)} (KST)`;
const metricsByPost = {};
for (const row of Object.values(insights)) metricsByPost[`${row.platform}:${row.postId}`] = row.metrics || {};

const kstHour = (iso) => (new Date(iso).getUTCHours() + 9) % 24;
const lines = (text) => String(text || '').split('\n').map((l) => l.trim()).filter(Boolean);
const count = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const totalCounts = (values) => values.length && values.every((v) => count(v) !== null)
  ? values.reduce((total, v) => total + v, 0) : null;
const normalize = (platform, m) => {
  const facebookReactions = m.post_reactions_by_type_total;
  const likes = count(m.likes) ?? count(facebookReactions) ??
    (facebookReactions && typeof facebookReactions === 'object' && !Array.isArray(facebookReactions)
      ? totalCounts(Object.values(facebookReactions)) : null);
  const comments = count(m.replies) ?? count(m.comments);
  const shares = count(m.shares) ?? (['bluesky', 'threads'].includes(platform)
    ? totalCounts([m.reposts, m.quotes]) : count(m.reposts));
  return { views: count(m.views) ?? count(m.post_video_views), likes, comments, shares,
    clicks: count(m.post_clicks) };
};
const posts = [];
for (const item of queue) {
  if (!['published', 'partial'].includes(item.status)) continue;
  const published = Date.parse(item.processedAt || item.scheduledAt);
  if (!Number.isFinite(published) || published < since || published >= endExclusive) continue;
  for (const [platform, result] of Object.entries(item.results || {})) {
    if (!result?.id || /^mock_/i.test(String(result.id)) || result.error || result.skipped) continue;
    const metrics = normalize(platform, metricsByPost[`${platform}:${result.id}`] || {});
    const t = lines(item.text);
    posts.push({
      platform,
      topic: item.topic,
      pattern: item.qualityGate?.pattern || '-',
      hourKst: kstHour(published),
      media: item.videoUrl ? 'video' : (item.imageUrls?.length ? `image x${item.imageUrls.length}` : item.imageUrl ? 'image' : 'text'),
      firstLine: t[0] || '',
      lastLine: t.filter((l) => !l.startsWith('#') && !/link in bio/i.test(l)).slice(-1)[0] || '',
      measured: Object.values(metrics).some((n) => n !== null),
      ...metrics
    });
  }
}

const measured = posts.filter((p) => p.measured);
const hasResponse = (p) => [p.likes, p.shares, p.clicks].some((n) => n > 0);
const quiet = measured.filter((p) => {
  if (p.platform === 'facebook') return p.likes === 0 && p.clicks === 0;
  if (p.platform === 'instagram') return p.likes === 0 && p.comments === 0;
  return ['threads', 'mastodon', 'bluesky'].includes(p.platform)
    && p.likes === 0 && p.comments === 0 && p.shares === 0;
});
const platforms = [...new Set(posts.map((p) => p.platform))].sort();
const average = (group, key) => {
  const known = group.map((p) => p[key]).filter((v) => v !== null);
  return known.length ? `${(known.reduce((a, b) => a + b, 0) / known.length).toFixed(1)} (${known.length})` : '—';
};
const groupBy = (key) => [...new Set(posts.map((p) => p[key]))].map((name) => {
  const group = posts.filter((p) => p[key] === name);
  return `| ${name} | ${group.length} | ${group.filter((p) => p.measured).length} | ${['views','likes','comments','shares','clicks'].map((field) => average(group, field)).join(' | ')} |`;
}).join('\n');

const row = (p) => `| ${p.platform} | ${p.pattern} | ${p.hourKst}시 | ${p.media} | ${['views','likes','comments','shares','clicks'].map((k) => p[k] ?? '—').join(' | ')} | ${p.firstLine.slice(0, 70).replace(/\|/g, '/')} | ${p.lastLine.slice(0, 60).replace(/\|/g, '/')} |`;
const head = '| 플랫폼 | 유형 | 시간(KST) | 미디어 | 조회 | 좋아요·FB 반응 | 댓글 | 공유 | FB 게시물 클릭 | 첫 줄 | 끝 줄 |\n|---|---|---|---|---|---|---|---|---|---|---|';
const groupTable = (key, label) => `| ${label} | 발행 | 측정 | 조회 | 좋아요·FB 반응 | 댓글 | 공유 | FB 게시물 클릭 |\n|---|---|---|---|---|---|---|---|\n${groupBy(key)}`;

// 2026-10-17: SNS 반응만 보고 블로그 자체 조회수는 한 번도 실측한 적이 없었다 — GoatCounter
// 스크립트는 land-in-korea-blog 템플릿에 이미 박혀 있지만(automation/config.json의
// goatcounter_code), 이 저장소의 어떤 스크립트도 그 API를 호출하지 않았다. 토큰이 아직
// 없으면(사용자가 goatcounter.com → Settings → API에서 발급해야 함) 조용히 건너뛰지 않고
// 뭘 해야 하는지 리뷰 안에 그대로 남긴다.
const GOATCOUNTER_CODE = process.env.GOATCOUNTER_CODE || 'land-in-korea';
const fetchBlogStats = async () => {
  const token = process.env.GOATCOUNTER_API_TOKEN;
  if (!token) {
    return `⚠️ 블로그 조회수 미확인 — GOATCOUNTER_API_TOKEN이 없음. `
      + `https://${GOATCOUNTER_CODE}.goatcounter.com/settings/api 에서 발급 후 .env에 추가하면 다음 리뷰부터 자동 반영됨.`;
  }
  try {
    // GoatCounter accepts RFC3339 times. End before the first hour of the new KST day.
    const start = new Date(since);
    const end = new Date(endExclusive - 1000);
    const url = `https://${GOATCOUNTER_CODE}.goatcounter.com/api/v0/stats/total`
      + `?start=${start.toISOString()}&end=${end.toISOString()}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return `⚠️ 블로그 조회수 조회 실패 (HTTP ${res.status}) — 토큰 권한(stats 읽기)을 확인할 것.`;
    const data = await res.json();
    return `GoatCounter 방문 집계(이벤트 포함) ${data.total ?? '미확인'} · 이벤트 방문 집계 ${data.total_events ?? '미확인'}`;
  } catch (err) {
    return `⚠️ 블로그 조회수 조회 중 오류: ${err.message}`;
  }
};

const today = kstDate(endExclusive);

const finish = (blogStatsLine) => {
const md = `# 주간 성과 리뷰 재료 (${period}, 완료된 ${DAYS}일)

발행 성공 ${posts.length}건 · 사용 가능한 지표가 있는 글 ${measured.length}건 · 전체 지표 미확인 ${posts.length-measured.length}건
조회와 반응은 플랫폼이 보고한 값입니다. —는 미확인입니다. 댓글에는 자체 답글이 포함될 수 있습니다. Facebook 게시물 클릭에는 사진 확대 등도 포함될 수 있습니다.

## 블로그 (SNS와 별도)
${blogStatsLine}

## 좋아요·공유·클릭이 관측된 게시물
플랫폼별로 좋아요·반응이 많은 글부터 최대 5건을 표시합니다. 댓글 수는 순위에서 제외합니다.
${head}
${platforms.flatMap((platform) => measured.filter((p) => p.platform === platform && hasResponse(p)).sort((a, b) => (b.likes ?? -1) - (a.likes ?? -1) || (b.shares ?? -1) - (a.shares ?? -1) || (b.clicks ?? -1) - (a.clicks ?? -1)).slice(0, 5)).map(row).join('\n')}

## 추적하는 상호작용 지표가 모두 0인 글 (${quiet.length}건)
Facebook은 반응·게시물 클릭, Instagram은 좋아요·댓글, Threads·Bluesky·Mastodon은 좋아요·댓글·공유가 모두 측정된 경우에 집계합니다.
${head}
${quiet.slice(0, 15).map(row).join('\n')}

## 요소별 평균
괄호 안은 해당 지표가 측정된 게시물 수입니다.
${groupTable('pattern','유형')}

${groupTable('hourKst','게시 시간(KST)')}

${groupTable('media','미디어')}

${groupTable('platform','플랫폼')}
`;

const dir = path.join(__dirname, '..', 'data', 'weekly_reviews');
fs.mkdirSync(dir, { recursive: true });
const out = path.join(dir, `${today}.md`);
fs.writeFileSync(out, md);
console.log(md);
console.log(`저장: ${out}`);
};

fetchBlogStats().then(finish);
