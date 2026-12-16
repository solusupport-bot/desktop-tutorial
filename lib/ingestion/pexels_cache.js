// Pexels 검색 결과 캐시 (2026-12-15 사용자: "자동화 안돌아간다 제발되도록해줘라").
//
// 실측: Pexels 월 25,000회 한도가 11/29에 바닥나 12/15 초기화까지 2주 넘게 페이스북·인스타
// 영상과 블로그 대표 사진이 전부 멈췄다(블로그 초안 12편 "cover unavailable" 보류 → 그 글을
// 링크한 스레드·페북 글까지 "linked article could not be verified"로 보류).
// 원인: ① ensure-instagram/facebook-daily.js가 90분마다 같은 주제를 똑같은 검색어로 다시
// 검색했고, ② 영상 검색은 맞는 영상을 찾았어도 8페이지를 끝까지 불러왔다. 실행 1회에
// 최대 약 160회, 하루 약 2,500회 → 10일 남짓이면 월 한도 소진.
//
// 같은 검색어·페이지의 결과를 7일 동안 재사용한다. 판정 기준(한국 확인·주제 일치·해상도·
// 중복 금지)은 그대로다 — 캐시는 Pexels가 돌려준 "후보 목록"만 기억하고, 채택 여부는 매번
// 호출부가 같은 검사로 다시 판정한다(이미 쓴 사진·영상은 recentUrls로 여전히 걸러진다).
//
// 상태는 data/pexels_search_cache.json에 남겨 다음 실행(다른 러너)도 재사용한다
// (scheduler.yml·daily-topic.yml 보충 스텝이 data/를 커밋한다).
const fs = require('fs');
const path = require('path');

const CACHE_FILE = process.env.PEXELS_CACHE_FILE
  || path.join(__dirname, '..', '..', 'data', 'pexels_search_cache.json');
const TTL_MS = 7 * 24 * 60 * 60 * 1000;
// 이 파일은 data/와 함께 커밋되므로 크기를 제한한다(새 검색이 있을 때만 다시 쓴다).
const MAX_ENTRIES = 1200;

// node --test 실행 중엔 가짜 axios 응답이 실제 캐시 파일에 섞이지 않도록 끈다
// (테스트가 PEXELS_CACHE_FILE을 직접 지정한 경우만 켠다).
const enabled = () => !process.env.PEXELS_CACHE_DISABLE
  && (!process.env.NODE_TEST_CONTEXT || Boolean(process.env.PEXELS_CACHE_FILE));

let memory = null;

const load = () => {
  if (memory) return memory;
  try {
    memory = JSON.parse(fs.readFileSync(CACHE_FILE, 'utf8')) || {};
  } catch {
    memory = {};
  }
  return memory;
};

const save = () => {
  try {
    // 한 줄에 항목 하나 — 실행마다 바뀐 항목만 diff에 잡히고 JSON 병합 드라이버도 그대로 읽는다.
    const lines = Object.keys(memory).sort()
      .map((k) => `${JSON.stringify(k)}:${JSON.stringify(memory[k])}`);
    fs.writeFileSync(CACHE_FILE, lines.length ? `{\n${lines.join(',\n')}\n}\n` : '{}\n');
  } catch {
    // 저장 실패는 이번 실행에서만 캐시가 안 남을 뿐, 검색 자체는 정상 진행한다.
  }
};

const keyOf = (kind, query, page) => `${kind}|${String(query).toLowerCase().trim()}|${page}`;

// 호출부가 실제로 쓰는 필드만 남겨 파일 크기를 줄인다.
const trimPhoto = (p) => ({
  id: p.id,
  url: p.url,
  alt: p.alt,
  width: p.width,
  height: p.height,
  photographer: p.photographer,
  src: { large2x: p.src && p.src.large2x }
});

// pexels_video.js의 pickBestFile은 mp4 중 가로가 가장 큰 파일 하나만 쓴다 — 그 하나만 남긴다
// (해상도 기준 MIN_VIDEO_WIDTH 판정은 호출부가 그대로 한다).
const trimVideo = (v) => {
  const best = (v.video_files || [])
    .filter((f) => f.file_type === 'video/mp4')
    .sort((a, b) => (b.width || 0) - (a.width || 0))[0];
  return {
    id: v.id,
    url: v.url,
    video_files: best ? [{ link: best.link, width: best.width, height: best.height, file_type: best.file_type }] : []
  };
};

/**
 * 7일 안에 같은 검색을 했으면 그 결과 배열, 아니면 null.
 * withTotal이면 { items, total } — total은 Pexels가 그 페이지에 돌려준 원래 결과 수
 * (호출부가 일부만 저장했을 때 "빈 페이지" 판단용, 없으면 items 길이).
 */
const getCached = (kind, query, page, now = Date.now(), { withTotal = false } = {}) => {
  if (!enabled()) return null;
  const hit = load()[keyOf(kind, query, page)];
  if (!hit || !Array.isArray(hit.items)) return null;
  if (now - Number(hit.at || 0) > TTL_MS) return null;
  if (!withTotal) return hit.items;
  return { items: hit.items, total: Number.isFinite(hit.total) ? hit.total : hit.items.length };
};

const prune = (cache, now) => {
  for (const [k, v] of Object.entries(cache)) {
    if (now - Number((v && v.at) || 0) > TTL_MS) delete cache[k];
  }
  const keys = Object.keys(cache);
  if (keys.length > MAX_ENTRIES) {
    keys.sort((a, b) => Number(cache[a].at) - Number(cache[b].at))
      .slice(0, keys.length - MAX_ENTRIES)
      .forEach((k) => delete cache[k]);
  }
};

const setCached = (kind, query, page, items, now = Date.now(), total) => {
  if (!enabled()) return;
  const cache = load();
  const trim = kind === 'video' ? trimVideo : trimPhoto;
  const entry = { at: now, items: (items || []).map(trim) };
  if (Number.isFinite(total)) entry.total = total;
  cache[keyOf(kind, query, page)] = entry;
  prune(cache, now);
  save();
};

const _reset = () => { memory = null; };

module.exports = { getCached, setCached, TTL_MS, _reset };
