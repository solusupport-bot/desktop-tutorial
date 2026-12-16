const axios = require('axios');
const log = require('../logger');
const { isExhausted, markExhausted } = require('../ai/quota_state');

// 2026-11-29 실측: Pexels 월 한도(25,000회)가 소진돼(x-ratelimit-remaining: 0, 12/15 초기화) 모든
// 검색이 429인데도 실행마다 수십 번씩 다시 불렀다. 월 한도 소진 응답이면 초기화 시각까지 부르지 않는다.
const notePexelsQuota = (err) => {
  const h = (err && err.response && err.response.headers) || {};
  if (err && err.response && err.response.status === 429 && String(h['x-ratelimit-remaining']) === '0') {
    const reset = Number(h['x-ratelimit-reset']) * 1000;
    markExhausted('pexels', reset > Date.now() ? reset : Date.now() + 60 * 60 * 1000, 'Pexels 429 x-ratelimit-remaining=0');
  }
};
const { isUsed } = require('./media_guard');
const { getCached, setCached } = require('./pexels_cache');
const { matchesTopic, OTHER_COUNTRY, KOREA_SIGNAL, pexelsSlug, topicKeywords } = require('./topic_match');

const PEXELS_VIDEO_SEARCH_URL = 'https://api.pexels.com/videos/search';

// pexels_image.js와 동일한 신호 — 영상엔 alt 설명이 없어서 대신 Pexels가 자동
// 생성하는 페이지 슬러그(video.url)에 이 단어가 있는지로 한국 여부를 추정합니다.
// (2026-11-09: topic_match.js의 공용 KOREA_SIGNAL로 통합 — pixabay_video.js/
// coverr_video.js와 3번 복제해 쓰던 걸 한 곳에서만 관리한다.)

/**
 * Pexels에서 실제 한국 관련 영상을 검색해 URL을 반환합니다.
 * 한국관광공사 API 4종은 연결이 확인됐지만 실제 "영상 파일"을 제공하는 서비스는
 * 없다(Odii 오디오가이드도 이미지+오디오+스크립트이지 영상이 아님) — 그래서 영상
 * 시각 자료는 계속 Pexels를 폴백으로 쓰고, 대신 캡션 본문 쪽을 공공데이터 실측치로
 * 채운다(예: lib/ingestion/tour_crowd.js).
 *
 * Pexels 영상에는 사진과 달리 alt 설명이 없어서 findKoreaPhoto처럼 결과 자체로
 * 한국임을 확인할 수는 없다 — 검색어에 "south korea"를 강제로 붙이는 것으로만 신호를 준다.
 * video_files 중 세로형(9:16에 가까운) mp4를 우선 고르고, 없으면 가로형 중 가장 화질 좋은 것을 쓴다.
 *
 * recentUrls에 최근 사용한 영상 URL 목록을 넘기면(중복 방지 표준 규칙 — 사진과 동일),
 * 그 목록에 없는 영상이 나올 때까지 검색 결과를 순서대로 훑는다.
 *
 * 2026-08-29: "convenience store hacks" 영상이 한국이 아닌 다른 나라 영상으로 나온 걸
 * 사용자가 직접 발견 — 검색어 끝에 "south korea"를 덧붙이기만 해서는 관련성 순위에서
 * 뒤로 밀려 신호가 약했다. "south korea"를 검색어 맨 앞으로 옮기고, 영상엔 alt가 없는
 * 대신 Pexels 자동 생성 슬러그(video.url)에 KOREA_SIGNAL이 있는 것만 채택한다
 * (2026-09-13: 슬러그에 신호가 없을 때 "관련성만으로" 채택하던 완화 재시도는 완전히
 * 제거했다 — 그게 바로 한국 아닌 나라 영상이 새어 들어오던 통로였다).
 *
 * 주제당 영상 검색어가 1페이지(15개)만 뒤지던 예전엔 후보 풀이 금방 소진돼 반복
 * 노출로 체감됐다 — 이미지처럼 여러 페이지(최대 8페이지 = 120개 후보)를 뒤지도록
 * 넓힌다. 완화 재시도 제거로 실제 채택 가능한 후보가 줄어든 만큼, 페이지 수를
 * 이미지와 동일한 8로 맞춰 보완한다.
 */
const MAX_PAGES = 8;

// 2026-10-02 사용자 규칙: "고화질 사진과 영상으로 만들어야된다" — 이미지는 이미
// MIN_ORIGINAL_WIDTH(3000px)로 걸러지는데 영상엔 최소 해상도 기준이 아예 없어서
// 후보 중 제일 나은 걸 그냥 썼다(검색어에 따라 그게 480p짜리일 수도 있었음).
// 720p 미만은 저화질로 보고 후보에서 제외한다.
// 2026-10-13: 가로 1280 기준이 릴스 표준 세로 풀HD(1080x1920)를 전부 떨어뜨리고 있었다 — 가로 1080으로 바로잡음. 이보다 낮추지 말 것.
const MIN_VIDEO_WIDTH = 1080;

// 2026-11-07: pixabay_video.js와 같은 이유로 짧은 키워드 검색어로 바꾼다 — rawQuery
// 전체(콜론·부제 포함)를 그대로 붙이면 Pexels 자체 관련성 순위가 흐려진다(실측:
// "south korea hailing a taxi in Korea: Kakao T vs..." 같은 긴 문장은 관련 영상을
// 상위에 거의 못 올렸다). matchesTopic() 최종 판정은 여전히 원문 rawQuery 전체로
// 하므로 느슨해지지 않는다.
const findKoreaVideo = async (apiKey, rawQuery, recentUrls = []) => {
  const keywords = topicKeywords(rawQuery).slice(0, 4).join(' ');
  const query = `south korea ${keywords || rawQuery}`;
  const pickBestFile = (video) => {
    const files = (video.video_files || []).filter((f) => f.file_type === 'video/mp4');
    const best = files.sort((a, b) => (b.width || 0) - (a.width || 0))[0];
    return best && best.width >= MIN_VIDEO_WIDTH ? best : null;
  };

  // 2026-11-12 실측: orientation:'portrait'로 Pexels 자체 결과를 세로형만 받아왔더니
  // 인사동/부쿤촌 같은 흔한 관광지조차 후보가 0건으로 떨어졌다(인스타 발행이 11/8부터
  // 완전히 멈춘 원인). mix_audio.js의 REEL_SCALE_FILTER가 이미 scale+crop으로 어떤
  // 원본 비율이든 9:16으로 안전하게 맞추므로, 여기서 가로형을 걸러낼 이유가 없다 —
  // 필터를 빼 후보 풀을 넓힌다(화질 기준(MIN_VIDEO_WIDTH)은 그대로 유지).
  if (isExhausted('pexels')) return null;
  try {
    // 2026-12-15: 예전엔 맞는 영상이 1페이지에 있어도 8페이지를 전부 불러온 뒤 골랐다 —
    // 영상 검색 1번에 항상 8회 호출, 월 한도 조기 소진의 주원인. 같은 후보를 같은 순서·같은
    // 검사로 보되, 페이지를 받을 때마다 확인하고 찾으면 바로 멈춘다. 같은 검색어·페이지는
    // 7일간 캐시 재사용(pexels_cache.js).
    // 2026-12-16: 캐시에는 아래 1차 검사의 검색어와 무관한 관문(슬러그 KOREA_SIGNAL, 다른 나라명
    // 없음)을 통과한 후보만 남긴다 — 나머지는 어떤 검색어로도 채택될 수 없어 저장해도 쓸모가 없고,
    // 전부 저장하니 하루 만에 4.4MB가 되어 실행마다 다시 커밋됐다. 페이지의 원래 결과 수(total)를
    // 같이 기억해 "빈 페이지면 중단" 판단은 예전과 똑같다.
    const koreaOnly = (list) => list.filter((v) => KOREA_SIGNAL.test(v.url || '') &&
      !OTHER_COUNTRY.test(pexelsSlug(v.url)));
    let seen = 0;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      let cached = getCached('video', query, page, undefined, { withTotal: true });
      let videos;
      let total;
      if (cached) {
        videos = cached.items;
        total = cached.total;
      } else {
        const res = await axios.get(PEXELS_VIDEO_SEARCH_URL, {
          headers: { Authorization: apiKey },
          params: { query, per_page: 15, page },
          timeout: 15000
        });
        const all = res.data?.videos || [];
        total = all.length;
        videos = koreaOnly(all);
        setCached('video', query, page, videos, undefined, total);
      }
      if (!total) break;
      seen += total;

      // 1차: 슬러그(video.url)에 한국 신호가 명확히 있는 것만 채택 (가장 안전)
      for (const video of videos) {
        const best = pickBestFile(video);
        if (!best) continue;
        if (isUsed(recentUrls, best.link)) continue;
        if (!KOREA_SIGNAL.test(video.url || '')) continue;
        if (OTHER_COUNTRY.test(pexelsSlug(video.url))) continue;
        if (!matchesTopic(rawQuery, pexelsSlug(video.url))) continue;
        log.ok(`Pexels 한국 확인 영상 확보: "${query}" -> ${video.url} (${best.width}x${best.height})`);
        return best.link;
      }
    }
    if (!seen) {
      log.warn(`"${query}"로 영상을 찾지 못했습니다.`);
      return null;
    }

    // 2026-11-20 사용자 지시로 2026-11-18의 '지명 없어도 주제 일치면 채택' 2차 완화를 삭제했다 —
    // 그 경로로 들어온 영상이 51개 중 50개였고, 외국 영상이 Instagram에 그대로 나갔다. 다시 넣지 말 것.

    log.warn(`"${query}" 검색 결과 중 주제 일치 + 미사용 조건을 만족하는 영상이 없습니다.`);
    return null;
  } catch (err) {
    notePexelsQuota(err);
    log.err(`Pexels 영상 검색 실패: ${err.response?.data?.error || err.message}`);
    return null;
  }
};

module.exports = { findKoreaVideo };
