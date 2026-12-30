// scripts/daily-auto-post.js의 실제 "한 주제를 큐에 등록하는" 파이프라인 전체
// (이미지/영상 수집 -> 워터마크 -> 배경음악 -> 8플랫폼 큐레이션 -> 큐 등록)를
// 재사용 가능하게 뽑아낸 모듈. daily-auto-post.js(자동 로테이션)와
// scripts/queue-custom-topic.js(대시보드에서 지정한 특정 주제 즉시 실행)가
// 둘 다 이 모듈의 queueOneTopic을 그대로 호출한다 — 로직 중복 없음.
//
// 2026-09-16: origin에 있던 두 가지 개선을 반영(rebase로 뒤늦게 발견) —
// (1) 영상 검색어를 TOPIC_QUERIES의 각도별 변형으로 seed 순환(반복 노출 완화),
// (2) 배경음악 로직을 lib/media/attach_topic_music.js 공용 모듈로 사용(Openverse 우선).
const fs = require('fs');
const { generateAiImage, isAiImage, AI_IMAGE_LABEL } = require('../ingestion/ai_image');
const log = require('../logger');
const { fetchTopicImages, TOPIC_QUERIES, topicQueries } = require('../ingestion/pexels_image');
const { findKoreaVideo } = require('../ingestion/pexels_video');
const { findCuratedVideo } = require('../ingestion/curated_video');
const { findPartnerMedia } = require('../ingestion/partner_media');
const { findPartnerVideo } = require('../ingestion/partner_video');
const { findKoreaPhotoPixabay } = require('../ingestion/pixabay_image');
const { findKoreaPhotoUnsplash } = require('../ingestion/unsplash_image');
const { findKoreaVideoPixabay } = require('../ingestion/pixabay_video');
const { findKoreaVideoCoverr } = require('../ingestion/coverr_video');
const { findKoreaVideoVimeo } = require('../ingestion/vimeo_video');
const { findKoreaVideoCommons } = require('../ingestion/wikimedia_commons_video');
const { findKoreaAttractionPhoto } = require('../ingestion/tour_odii_image');
const { TOPIC_IMAGES } = require('../ingestion/topic_images');
const { verifyMedia, isUsed } = require('../ingestion/media_guard');
const { watermarkAndHostImageVariants } = require('../media/watermark_images');
const { orderByVividness } = require('../media/image_vividness');
const { attachTopicMusic, attachAestheticMontage } = require('../media/attach_topic_music');
const {
  getRecentImageUrls, recordImageUrl, getRecentVideoUrls, recordVideoUrl,
  getRecentMusicUrls, recordMusicUrl
} = require('./topic_rotation');
const { curateContent, videoCaptionLines } = require('../curation/curate');
const { addMultilingual } = require('../curation/translate');
const { runPublishGates } = require('./quality_gate');
const { addPost, loadQueue } = require('./queue');
const { getBlogLinkForTopic, withUtm } = require('../ingestion/topic_blog_links');
const { applyPlatformLinkRule, ensureVideoAttribution, videoSourceName } = require('./content_rules');

const loadRedditConfig = () => {
  try {
    return JSON.parse(fs.readFileSync('data/reddit_config.json', 'utf8'));
  } catch (err) {
    log.warn('reddit_config.json을 읽을 수 없습니다 — Reddit 발행이 건너뛰어집니다.');
    return null;
  }
};

// 2026-10-16 실측: data/reddit_config.json의 topics 키가 전부 "korea-first-timer-essentials"
// 같은 카테고리 슬러그인데, 여기서는 item.source(주제 전체 문장)로 조회해서 단 한 번도
// 일치한 적이 없었다(api_safety_state.json에 reddit 성공 기록 0건) — reddit이 사실상 완전히
// 죽어 있던 원인. 정확히 일치하는 키가 있으면 그대로 쓰고, 없으면 거주/비자 관련 주제만
// expats로, 나머지는 koreatravel로 보낸다(둘 다 이미 승인된 subreddit).
const getRedditSubreddit = (topic, redditConfig, category) => {
  if (!redditConfig) return null;
  const exact = redditConfig.topics?.[topic];
  if (exact) return exact.enabled ? exact.subreddit : null;
  const text = `${topic} ${category || ''}`.toLowerCase();
  if (/visa|bank account|housing|goshiwon|officetel|deposit|\barc\b|expat|resident/.test(text)) return 'expats';
  return 'koreatravel';
};

// 2026-10-11: Pinterest 앱이 아직 Trial 등급이라 모든 발행 시도가 매번
// "Apps with Trial access may not create Pins in production"로 실패한다
// (api_safety_state.json에 consecutiveFailures 19 누적 확인, 성공 0건).
// Standard 등급 승급 승인되면([[project_landinkorea_pinterest_trial_pending]])
// 다시 추가할 것 — 그 전까지 큐에 넣어봐야 100% 헛발질이다.
const { isPlatformPaused } = require('./paused_platforms');
const PLATFORMS = ['threads', 'facebook', 'instagram', 'reddit', 'bluesky', 'mastodon', 'tumblr']
  .filter((platform) => !isPlatformPaused(platform));
// 2026-10-13: 모든 플랫폼이 사진 1장만 쓴다(mediaByPlatform의 slice(0, 1)). 5장을 모아 전부 비전 확인하면
// 무료 한도(분당 2~3장)를 5배로 쓰고 통과한 4장은 쓰지도 않고 사용 기록에 올라가 버려졌다.
// 캐러셀을 다시 쓰게 되면 늘릴 것.
const IMAGE_CAROUSEL_TARGET = 1;
const PARTNER_SLIDE_TARGET = 4;
// 2026-11-23: 영상 클립이 없는 주제의 사진 슬라이드 영상(인스타·페이스북 영상화)용 사진 수.


// 2026-09-16: 새 계정(다른 주제)을 위해 이 파일을 복제할 때 이 저장소 이름을 안 바꾸면
// 새 계정의 이미지/영상이 계속 이 저장소의 media-assets 브랜치로 잘못 업로드된다
// (PARALLELIZATION_RISKS.md 2-2-1 참고). 환경변수로 뺐지만 기존 자동 실행(.env에
// MEDIA_HOST_REPO가 없는 GitHub Actions)은 기본값이 그대로라 동작이 바뀌지 않는다.
const MEDIA_HOST_REPO = process.env.MEDIA_HOST_REPO || 'solusupport-bot/desktop-tutorial';

const randomTimeInWindow = (now, [startH, endH]) => {
  const todayMidnightUTC = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  let startMs = todayMidnightUTC + startH * 3600 * 1000;
  let endMs = todayMidnightUTC + endH * 3600 * 1000;
  if (endMs <= now.getTime()) {
    startMs += 24 * 3600 * 1000;
    endMs += 24 * 3600 * 1000;
  } else if (startMs < now.getTime()) {
    startMs = now.getTime();
  }
  return new Date(startMs + Math.random() * (endMs - startMs));
};

const PLATFORM_PUBLISH_OFFSETS = {
  threads: 0,
  facebook: 5,
  bluesky: 30,
  mastodon: 60,
  reddit: 120,
  pinterest: 180,
  instagram: 10,
  tumblr: 180
};

const withPlatformJitter = (time, platform) => {
  const baseOffsetMinutes = PLATFORM_PUBLISH_OFFSETS[platform] || 0;
  const jitterMinutes = (Math.random() * 6 - 3);
  const totalOffsetMs = (baseOffsetMinutes + jitterMinutes) * 60 * 1000;
  return new Date(time.getTime() + totalOffsetMs);
};

// 2026-11-17 사용자 결정: 방문자가 한국 48%/미국 31%/유럽 16%라, 페이스북만 한국
// 시간 아침(07~10시)·저녁(17~20시) 두 구간에서 랜덤 시각으로 내보낸다 — 다른
// 플랫폼이 쓰는 공유 baseTime(미/아시아 혼합 구간, DAY_WINDOWS_HOURS)과 독립적이다.
// 하루 게시 횟수는 그대로 두고 "언제"만 바꾼다. randomTimeInWindow는 UTC 기준
// "오늘 자정"에서 시작하므로 KST(UTC+9)를 -9h로 미리 환산해둔다.
const FACEBOOK_WINDOWS_HOURS_UTC = [[7, 10], [17, 20]].map(([s, e]) => [s - 9, e - 9]);
const randomFacebookTime = (now) => {
  const window = FACEBOOK_WINDOWS_HOURS_UTC[Math.floor(Math.random() * FACEBOOK_WINDOWS_HOURS_UTC.length)];
  return randomTimeInWindow(now, window);
};

// 🔗 페이스북 링크 위치 A/B 테스트 (2026-12-03 사용자 지시). 11/18에 본문 링크로 되돌린 뒤
// 실제 비교 데이터가 없어서, 글마다 본문 링크(body)와 첫 댓글 링크(comment)를 번갈아 쓴다.
// utm_campaign으로 구분해 GoatCounter Campaigns에서 fb_link_body vs fb_link_comment 방문을 비교한다.
// 결론이 나면 한쪽으로 고정하고 이 분기를 지울 것 — 임의로 비율을 바꾸지 말 것.
const FB_LINK_CAMPAIGN = { body: 'fb_link_body', comment: 'fb_link_comment' };
const FB_COMMENT_CTA = '📖 Full guide in the comments 👇';
const nextFacebookLinkVariant = (queue = loadQueue()) => {
  for (let i = queue.length - 1; i >= 0; i -= 1) {
    const item = queue[i];
    if (!(item.platforms || []).includes('facebook') || item.status === 'rejected' || !item.linkVariant) continue;
    return item.linkVariant === 'comment' ? 'body' : 'comment';
  }
  return 'comment';
};

const collectImageCandidates = async (topicName, seed, count, placeKeyword, exclude) => {
  const recent = [...getRecentImageUrls(), ...exclude];
  const live = [];

  if (placeKeyword) {
    const tourPhoto = await findKoreaAttractionPhoto(placeKeyword, recent);
    if (tourPhoto) live.push(tourPhoto);
  }

  live.push(...(await fetchTopicImages(topicName, [...recent, ...live], seed, count - live.length)));

  // 2026-10-18: 사용자 지적("무료 툴만 쓰면 완성도가 떨어지지 않냐") 대응 — Pexels로
  // 못 채운 나머지를 Unsplash(큐레이션 품질이 대체로 더 좋음)로 먼저 보충하고, 그래도
  // 부족하면 기존 Pixabay로 넘어간다. UNSPLASH_ACCESS_KEY 없으면 조용히 건너뜀.
  if (live.length < count && process.env.UNSPLASH_ACCESS_KEY) {
    const used = [...recent, ...live];
    const variants = topicQueries(topicName);
    for (let i = live.length; i < count && variants.length; i += 1) {
      const query = variants[i % variants.length];
      const url = await findKoreaPhotoUnsplash(process.env.UNSPLASH_ACCESS_KEY, query, used);
      if (!url) continue;
      live.push(url);
      used.push(url);
    }
  }

  if (live.length < count && process.env.PIXABAY_API_KEY) {
    const used = [...recent, ...live];
    const variants = topicQueries(topicName);
    for (let i = live.length; i < count && variants.length; i += 1) {
      const query = variants[i % variants.length];
      const url = await findKoreaPhotoPixabay(process.env.PIXABAY_API_KEY, query, used);
      if (!url) continue;
      live.push(url);
      used.push(url);
    }
  }

  if (live.length > 0) return live;

  const fallbackList = TOPIC_IMAGES[topicName];
  if (!fallbackList || !fallbackList.length) {
    log.warn(`이미지를 하나도 못 구했습니다: ${topicName}`);
    return [];
  }
  // 2026-10-02: 폴백 후보가 여러 장이면 아직 안 쓴 것부터 고른다 — 예전엔 폴백이
  // 문자열 1개뿐이라 recent에 있어도 그냥 재사용했고, 이게 "같은 주제가 돌아올
  // 때마다 똑같은 사진"으로 사용자에게 중복으로 보이던 원인이었다.
  const unused = fallbackList.find((url) => !isUsed(recent, url));
  if (unused) {
    log.warn(`Pexels/Pixabay 실패 → 기존 대표 이미지 후보 중 미사용분으로 대체: ${topicName}`);
    return [unused];
  }
  // 2026-10-12 사용자 하드룰 "중복 이미지·영상도 안 됨" — 예전엔 여기서 중복을 감수하고 재사용했다.
  log.warn(`기존 대표 이미지 후보(${fallbackList.length}장)도 전부 이미 사용됨 → 중복 금지라 이미지 없이 진행: ${topicName}`);
  return [];
};

// 2026-10-12 사용자 하드룰 "확인을 하고 올려": 모은 후보를 하나씩 실제로 보고(media_guard)
// 한국·주제 일치·선명함을 통과한 것만 쓴다. 탈락분은 제외하고 검색어 각도를 바꿔 최대 3번 다시 모은다.
const resolveImages = async (topicName, seed, count, placeKeyword, allowAi = true) => {
  const verified = [];
  const rejected = [];
  // 사진 1장만 쓰게 된 뒤 라운드당 후보도 1장이라 3장만 보고 포기했다(10/13 주제 3개 전부 사진 없음) —
  // 검색어 각도를 바꿔가며 최대 6장까지 본다.
  for (let round = 0; round < 6 && verified.length < count; round += 1) {
    const candidates = await collectImageCandidates(topicName, seed + round, count - verified.length, placeKeyword, [...verified, ...rejected]);
    if (!candidates.length) break;
    for (const url of candidates) {
      if (await verifyMedia(url, topicName)) verified.push(url);
      else rejected.push(url);
    }
  }
  if (!verified.length && allowAi) {
    log.warn(`확인을 통과한 실사진이 없습니다 → AI 이미지 생성: ${topicName}`);
    const ai = await generateAiImage(topicName, placeKeyword);
    if (ai && await verifyMedia(ai, topicName)) verified.push(ai);
    else if (ai) log.warn(`AI 이미지도 비전 검수 불합격 → 쓰지 않음: ${topicName}`);
  }
  return verified;
};

/**
 * 주제 하나를 실제 파이프라인(이미지/영상 수집 -> 워터마크 -> 배경음악 -> 8플랫폼
 * 큐레이션 -> 큐 등록)에 태운다. topicAndSeed = { topic, seed } — 어떤 주제를 어떤
 * seed로 처리할지는 호출부가 결정한다.
 */
const queueOneTopic = async ({ topic: item, seed }, window, platforms = PLATFORMS) => {
  platforms = platforms.filter((platform) => !isPlatformPaused(platform));
  if (!platforms.length) return;
  const videoChannel = p => p === 'instagram' || p === 'facebook';
  const wantVideo = platforms.some(videoChannel);
  const wantImages = platforms.some(p => !videoChannel(p));
  log.ok(`주제 선택: ${item.source} (구간 ${window[0]}~${window[1]}시)`);

  // 2026-11-14: 제휴 상품과 맞는 주제는 상품 갤러리 사진을 먼저 쓴다. 투어 상품 갤러리엔
  // 경유지 사진(수원 투어에 스타필드 도서관 등)이 섞여 있어 스톡과 똑같이 비전 확인을
  // 거친다 — 키워드 일치 규칙은 완화 금지. 탈락분도 기록해 다시 시도하지 않는다.
  let partner = wantImages ? findPartnerMedia(item.source, getRecentImageUrls(), PARTNER_SLIDE_TARGET) : null;
  if (partner) {
    const passed = [];
    for (const url of partner.images) {
      if (await verifyMedia(url, item.source)) passed.push(url);
      else recordImageUrl(url);
    }
    partner = passed.length ? { ...partner, images: passed } : null;
  }
  const images = !wantImages ? [] : partner
    ? partner.images
    : await orderByVividness(await resolveImages(item.source, seed, IMAGE_CAROUSEL_TARGET, item.placeKeyword));
  images.forEach(recordImageUrl);

  // 2026-09-13: 영상 검색어가 주제당 1개 고정이라 같은 주제가 재등장할 때마다 매번
  // 똑같은 검색을 반복해 후보 풀이 금방 바닥난다 — 이미지처럼 TOPIC_QUERIES의 각도
  // 변형을 seed로 순환시켜 검색어 자체를 다양화한다. 등록 안 된 주제만 주제명 그대로 사용.
  // 2026-11-04 실측: 검색어를 하나만 써 보고 포기해, 다른 검색어로는 영상이 있는 주제도
  // Instagram에서 "미디어 없음"으로 탈락했다. seed 순서로 시작해 변형을 전부 시도한다.
  const queryVariants = TOPIC_QUERIES[item.source] || topicQueries(item.source);
  const videoQueries = queryVariants.map((_, i) => queryVariants[(seed + i) % queryVariants.length]);
  const recentVideos = getRecentVideoUrls();
  // 2026-09-17: 실시간 검색은 "한국인지"만 확인하고 "주제랑 실제로 맞는지"는 확인
  // 못 해 오매칭 위험이 있다(실측: 지하철 주제에 성당 영상) — 사람이 미리 검증한
  // 영상(data/curated_videos.json)이 있으면 항상 그걸 최우선으로 쓴다.
  // 2026-10-12: 어느 경로로 찾았든 대표 프레임을 실제로 보고(media_guard) 통과한 영상만 쓴다.
  // 2026-10-18: 아웃라이어 리서치(outlier_structure_library.md 카테고리 G) 근거 —
  // 실물 출연 없이 터진 영상은 전부 영상 1개가 아니라 여러 짧은 클립을 이어붙인
  // 몽타주였다. Instagram은 미학 몽타주 모드로 전환하기로 사용자가 결정(2026-10-18)
  // 했으므로, 기존처럼 영상 1개에서 멈추지 않고 최대 MONTAGE_CLIP_TARGET개까지
  // 계속 찾는다. 2개 미만이면(소재가 희귀한 주제) 아래에서 기존 단일 영상 경로로
  // 자동 대체된다 — 이 배열 자체는 다른 플랫폼에 영향 없음(video = videos[0]).
  // 2026-10-18 실측: 5개 목표로 돌리다 Groq 무료 비전 API 일일 한도(200,000 TPD)를
  // 소진해 Instagram이 "미디어 없음"으로 반려됐다(영상이 없어서가 아니라 검증 자체가
  // 막혀서). 클립마다 verifyMedia 호출 1회씩 쓰므로 3으로 낮춰 부담을 줄인다.
  const MONTAGE_CLIP_TARGET = 3;
  const videos = [];
  const rejectedVideos = [];
  // 제휴 업체 영상(동의받은 실제 한국 영상)이 있으면 스톡 검색 없이 그 영상 하나만 쓴다 —
  // 다른 영상과 섞으면 출처 표기가 흐려진다. partner_video.js 참고.
  const partnerClip = wantVideo && findPartnerVideo(item.source, recentVideos);
  if (partnerClip) videos.push(partnerClip.url);
  for (let attempt = 0; wantVideo && !partnerClip && attempt < 10 && videos.length < MONTAGE_CLIP_TARGET; attempt += 1) {
    const exclude = [...recentVideos, ...rejectedVideos, ...videos];
    let candidate = findCuratedVideo(item.source, exclude);
    for (const query of videoQueries) {
      if (candidate) break;
      candidate = await findKoreaVideo(process.env.PEXELS_API_KEY, query, exclude);
      if (!candidate && process.env.PIXABAY_API_KEY) {
        candidate = await findKoreaVideoPixabay(process.env.PIXABAY_API_KEY, query, exclude);
      }
      // 2026-11-07: Pexels/Pixabay 둘 다 없을 때만 3번째로 Coverr를 시도한다 — 범용
      // 스톡이라 둘보다 후보가 더 나을 거란 보장은 없고, 오히려 Coverr만의 다른 영상이
      // 섞여 들어오면 중복검사 대상만 늘므로 이미 있는 두 소스를 우선한다.
      if (!candidate && process.env.COVERR_API_KEY) {
        candidate = await findKoreaVideoCoverr(process.env.COVERR_API_KEY, query, exclude);
      }
      // 2026-11-13: 5번째 소스로 Vimeo를 추가(VIMEO_ACCESS_TOKEN 없으면 조용히 건너뜀).
      // Commons보다 먼저 시도한다 — CC 라이선스 필터가 있어 저작권 신뢰도가 Commons
      // (뉴스/정치 아카이브 혼입)보다 높다.
      if (!candidate) {
        candidate = await findKoreaVideoVimeo(process.env.VIMEO_ACCESS_TOKEN, query, exclude);
      }
      // 2026-11-12: 넷 다 없을 때 마지막으로 Commons를 시도한다(API 키 불필요) — 뉴스/
      // 정치 아카이브가 섞여 있어 제일 신뢰도가 낮은 소스라 항상 맨 뒤 순서로 둔다.
      if (!candidate) {
        candidate = await findKoreaVideoCommons(query, exclude);
      }
    }
    if (!candidate) break;
    if (await verifyMedia(candidate, item.source, { isVideo: true })) videos.push(candidate);
    else rejectedVideos.push(candidate);
  }
  const video = videos[0] || null;
  videos.forEach(recordVideoUrl);
  // Only a verified real clip can take priority over the photo route.
  let motion = null;
  if (wantVideo && !video) {
    try {
      motion = await require('../media/photo_motion').preparePhotoMotion(item.source, seed);
    } catch (err) {
      log.warn('Photo sequence verification unavailable: ' + err.message.slice(0, 140));
    }
    if (!motion) platforms = platforms.filter(p => !videoChannel(p));
  }
  if (!platforms.length) {
    log.warn('No verified clip or distinct reviewed photo sequence. Skipping video channels.');
    return;
  }

  // 2026-11-28 실측: 인스타·페이스북 전용 보충은 검증 통과 사진/영상이 하나도 없어도 캡션
  // 생성(+품질게이트 재생성 2회)까지 다 돌린 뒤 "미디어 없음"으로 버렸다 — 그 호출이 Groq·
  // Cloudflare 하루 한도를 갉아먹어 정작 사진 확인할 한도가 남지 않았다. 사진/영상 필수
  // 플랫폼만 요청됐고 재료가 0개면 캡션을 만들기 전에 끝낸다(발행 규칙은 그대로 — 원래도 건너뛰던 경우).
  const MEDIA_REQUIRED = ['facebook', 'instagram', 'pinterest'];
  if (!motion && !partner && !images.length && !videos.length && platforms.every((p) => MEDIA_REQUIRED.includes(p))) {
    log.warn(`[${platforms.join(', ')}] 검증 통과한 사진/영상 없음 → 캡션 생성 전에 건너뜀: ${item.source}`);
    return;
  }

  // 2026-11-28 실측(페이스북 0건): 페이스북 1개만 보충할 때도 8개 플랫폼 캡션을 전부 만들고
  // (재생성 2회 포함) 품질게이트도 8개를 다 검사했다 — Groq 하루 토큰이 그 낭비로 바닥나 캡션이
  // 깨진 템플릿으로 떨어졌고, 다른 플랫폼 캡션의 결함까지 겹쳐 페이스북 글이 전부 반려됐다.
  // 실제로 큐에 올릴 플랫폼 캡션만 만든다. 영상 자막(videoCaptionLines)은 instagram 캡션을 쓰므로
  // 영상이 있으면 instagram도 같이 만든다. 품질게이트 기준은 그대로다.
  const curatePlatforms = PLATFORMS.filter((p) => platforms.includes(p) || (p === 'instagram' && videos.length));
  let curated = await curateContent(item, curatePlatforms, seed);

  // 2026-09-17: Claude(콘텐츠 생성)와 다른 AI(Gemini, 검증)로 이중 검증한다.
  // 2026-10-02 실측: addPost()의 approved 기본값이 9/18부터 true로 바뀌어 있어서,
  // 이 게이트가 실패해도(qualityGate.pass===false) 그 결과를 반영할 코드가
  // 어디에도 없었다 — approved:true가 그대로 살아남아 품질게이트가 사실상
  // 장식이었다(/review 검수 대기함이 항상 비어 있던 이유). 같은 주제로 캡션을
  // 다시 써서 최대 2번 더 시도하고, 그래도 떨어지면 아래에서 명시적으로
  // status:'rejected' 처리한다 — "사람이 검수 안 해도 나쁜 글은 안 나간다"가
  // 목표지, 사람 검수를 대체하는 게 목표가 아니다.
  const MAX_QUALITY_RETRIES = 2;
  let qualityGate = await runPublishGates(item.source, curated, item.content);
  let qualityAttempts = 1;
  while (qualityGate && !qualityGate.pass && qualityAttempts <= MAX_QUALITY_RETRIES) {
    log.warn(`품질 게이트 미통과(${qualityAttempts}/${MAX_QUALITY_RETRIES} 재시도) — 캡션 재생성: ${qualityGate.reason}`);
    curated = await curateContent(item, curatePlatforms, seed + qualityAttempts);
    qualityGate = await runPublishGates(item.source, curated, item.content);
    qualityAttempts += 1;
  }
  // 걸린 플랫폼 목록이 있으면(금액·후킹 게이트) 그 플랫폼만 반려하고, 없으면(주제·문장 게이트) 전부 반려한다.
  const failedPlatforms = qualityGate && !qualityGate.pass ? qualityGate.failedPlatforms : null;
  const isRejected = (platform) => !!qualityGate && !qualityGate.pass
    && (!failedPlatforms || !failedPlatforms.length || failedPlatforms.includes(platform));

  const now = new Date();
  const baseTime = randomTimeInWindow(now, window);

  const rawBlogLink = getBlogLinkForTopic(item.source);
  const blogUrlByPlatform = (platform) => withUtm(rawBlogLink, platform);
  let facebookLinkVariant = null;
  let facebookBlogUrl = null;

  // 2026-11-05 실측 버그 수정: 합성(음악/자막/9:16 크롭/워터마크) 실패 시 여기서
  // instagramVideo를 원본 video(가공 전 Pexels/Pixabay 링크)로 떨어뜨렸었다 — 음악 없고
  // 자막 없고 가로형/저화질일 수 있는 미가공 영상이 그대로 발행되는 사고(사용자 실측
  // 지적, 2026-11-02부터 발생). 이미지 파이프라인(watermark_images.js)과 같은 원칙으로
  // 맞춘다: 합성 성공해야만 쓰고, 실패하면 null로 둬서 아래 missingMedia 반려 경로를
  // 타게 한다(사진 대체 금지 하드룰과 동일하게 "미가공 원본 발행"도 금지).
  let instagramVideo = null;
  let instagramMusicAttribution = null;
  // 2026-10-18 사용자 결정("인스타/틱톡/유튜브는 미학 위주로 전환"): 클립이 2개 이상
  // 모이면 몽타주 경로를 쓴다 — 희귀 소재라 1개뿐이면 기존 정보형 단일 영상 경로로
  // 자연스럽게 내려간다(회귀 없음).
  if (videos.length >= 2) {
    const hookLine = `${item.source.replace(/\(.*?\)/g, '').trim()} 🇰🇷`;
    const montageResult = await attachAestheticMontage(videos, item, process.env.GITHUB_TOKEN, hookLine, getRecentMusicUrls());
    if (montageResult) {
      instagramVideo = montageResult.videoUrl;
      instagramMusicAttribution = montageResult.attribution;
      recordMusicUrl(montageResult.musicUrl);
    }
  } else if (video) {
    const captionLines = videoCaptionLines(curated.instagram);
    const musicResult = await attachTopicMusic(video, item, process.env.GITHUB_TOKEN, captionLines, getRecentMusicUrls());
    if (musicResult) {
      instagramVideo = musicResult.videoUrl;
      instagramMusicAttribution = musicResult.attribution;
      recordMusicUrl(musicResult.musicUrl);
    }
  }

  if (motion && qualityGate?.pass === true) {
    try {
      instagramVideo = await require('../media/photo_motion').hostPhotoMotion(motion);
      if (instagramVideo) {
        motion.photos.forEach(p => recordImageUrl(p.url));
        recordVideoUrl(instagramVideo);
      }
    } catch (err) {
      log.warn('Photo motion render or hosting failed. Skipping video channels.');
    }
  }

  const watermarkedImages = images.length ? (await watermarkAndHostImageVariants(
    images, MEDIA_HOST_REPO, process.env.GITHUB_TOKEN, [{}]
  ))[0] : [];

  const mediaByPlatform = {
    facebook: instagramVideo ? { videoUrl: instagramVideo } : {},
    // Threads 캐로셀은 이미지마다 컨테이너 생성과 상태 조회가 반복돼 API 호출이 크게
    // 늘어난다. 계정 보호를 위해 워터마크 이미지 한 장만 사용한다.
    threads: watermarkedImages.length > 0 ? { imageUrls: watermarkedImages.slice(0, 1) } : {},
    // 인스타그램은 영상 전용 하드룰 — 영상이 없으면 사진으로 대체하지 않고
    // missingMedia로 떨어뜨려 눈에 보이는 반려 행을 남긴다 (사진 발행 금지).
    instagram: instagramVideo ? { videoUrl: instagramVideo } : {},
    reddit: {},
    pinterest: watermarkedImages.length > 0 ? { imageUrls: [watermarkedImages[0]] } : {},
    bluesky: watermarkedImages.length > 0 ? { imageUrls: watermarkedImages.slice(0, 1) } : {},
    mastodon: watermarkedImages.length > 0 ? { imageUrls: watermarkedImages.slice(0, 1) } : {},
    tumblr: watermarkedImages.length > 0 ? { imageUrls: watermarkedImages.slice(0, 1) } : {}
  };

  const redditConfig = loadRedditConfig();

  // 2026-11-18 실측 버그 수정: 번역(addMultilingual)이 예전엔 이 루프보다 먼저(curateContent
  // 직후) 실행됐다 — 그래서 아직 "link in bio" CTA나 영상 출처 크레딧 같은 영어 전용 줄이
  // 붙기 전 상태를 번역했고, 그 뒤 여기서 추가되는 영어 줄은 번역 문단들 뒤에 그대로
  // 붙어버렸다(실측: Threads eSIM 글이 일/중/중체 번역 3문단 뒤에 영어 "Open the Land
  // in Korea link in our profile" 줄이 떨어져 있었음). 그래서 플랫폼별 영어 최종본을
  // 먼저 전부 완성한 뒤(1차 루프) 한 번에 번역하고(addMultilingual), 그 결과로 발행
  // 큐에 올린다(2차 루프) — "영어 완성 -> 번역 -> 발행" 순서를 보장한다.
  const prepared = [];
  for (const platform of platforms) {
    const media = mediaByPlatform[platform] || {};
    // 2026-11-23: facebook 제외 — 페이스북은 사진/영상 필수(사용자 지적, run.js에도 같은 가드).
    const TEXT_ONLY_OK = ['threads', 'reddit', 'bluesky', 'mastodon', 'tumblr'];
    const missingMedia = !TEXT_ONLY_OK.includes(platform) && !(media.imageUrls && media.imageUrls.length) && !media.videoUrl;
    // 2026-11-07 사용자 결정: 은행/약국/병원처럼 스톡 영상 자체가 없는 주제는 검색어를
    // 아무리 손봐도 매번 똑같이 반려로만 쌓인다(11/6 검색어 수정 이후에도 Instagram
    // 22건 전부 반려로 실측 확인). 10/15엔 "추적 가능하게 반려 행을 남기자"로 바꿨지만,
    // 이제 원인이 재고 부족이라는 게 확인됐으니 같은 반려를 매 사이클 반복 생산하는
    // 대신 이 플랫폼만 조용히 건너뛴다 — 추적은 로그로 남긴다. 다른 텍스트형
    // 플랫폼(threads/facebook 등)은 영향 없이 그대로 발행된다.
    if (missingMedia) {
      log.warn(`[${platform}] 검증 통과한 사진/영상 없음 → 큐에 올리지 않고 건너뜀: ${item.source}`);
      continue;
    }
    const redditSubreddit = platform === 'reddit' ? getRedditSubreddit(item.source, redditConfig, item.category) : null;
    const missingSubreddit = platform === 'reddit' && !redditSubreddit;

    let scheduledAt;
    if (['threads','instagram','facebook'].includes(platform)) {
      const { inventory } = require('./platform_topic_history');
      const plan = inventory(platform, loadQueue(), Date.now());
      if (plan.nextSlot === null) {
        log.ok('[' + platform + '] No free KST delivery slot. Preserving existing reservations.');
        continue;
      }
      scheduledAt = new Date(plan.nextSlot).toISOString();
    } else {
      scheduledAt = withPlatformJitter(baseTime, platform).toISOString();
    }
    let text = applyPlatformLinkRule(platform, curated[platform], item.source);
    if (platform === 'facebook') {
      // 2026-11-18 사용자 결정: 링크를 댓글 대신 본문에 다시 넣는다 — curate.js의
      // facebook 템플릿이 남겨둔 "[LINK]" 자리표시자를 실제 blogUrl로 바꿔치운다.
      // 2026-12-03 사용자 지시: 링크 위치 A/B 테스트 — 본문 링크(body)와 첫 댓글 링크(comment)를
      // 번갈아 쓰고, utm_campaign을 다르게 붙여 GoatCounter Campaigns에서 클릭을 비교한다.
      // 품질게이트는 이미 끝난 캡션을 검사했으므로 여기서 CTA 줄만 바꾼다.
      facebookLinkVariant = nextFacebookLinkVariant();
      facebookBlogUrl = withUtm(rawBlogLink, 'facebook', FB_LINK_CAMPAIGN[facebookLinkVariant]);
      text = facebookLinkVariant === 'comment'
        ? text.replace(/📖\s*Full guide:\s*\[LINK\]/, FB_COMMENT_CTA).replace('[LINK]', '')
        : text.replace('[LINK]', facebookBlogUrl);
      if (media.videoUrl) {
        text = ensureVideoAttribution(text, video);
        if (instagramMusicAttribution) text = `${text}\n\n${instagramMusicAttribution}`;
      }
    } else if (platform === 'instagram' && media.videoUrl) {
      text = ensureVideoAttribution(text, video);
      if (instagramMusicAttribution) text = `${text}\n\n${instagramMusicAttribution}`;
    } else if (platform === 'reddit') {
      text = `${text}\n\n📖 Full article: ${blogUrlByPlatform('reddit')}`;
    }

    if (motion && media.videoUrl) {
      const credits = [...new Set(motion.photos.map(p => p.source))].join(' / ');
      text += '\n\n📷 Photo montage by Land in Korea · ' + credits;
    }
    if ((media.imageUrls || []).length && images.some(isAiImage)) text = `${text}\n\n${AI_IMAGE_LABEL}`;
    if (partner && (media.imageUrls || []).length) text = `${text}\n\n${partner.credit}`;
    if (partnerClip && media.videoUrl === instagramVideo) text = `${text}\n\n${partnerClip.credit}`;

    prepared.push({ platform, text, media, scheduledAt, redditSubreddit, missingSubreddit });
  }

  const englishByPlatform = {};
  prepared.forEach(({ platform, text }) => { englishByPlatform[platform] = text; });
  const translatedByPlatform = await addMultilingual(englishByPlatform);

  for (const { platform, media, scheduledAt, redditSubreddit, missingSubreddit } of prepared) {
    const text = translatedByPlatform[platform] || englishByPlatform[platform];
    // Catch definite editorial failures before they occupy tomorrow's slots.
    // A temporary outage is not a rejection. The mandatory upload review remains.
    if (!isRejected(platform) && videoChannel(platform) && media.videoUrl) {
      try {
        const { reviewTravelVideo } = require('../media/video_storyboard');
        const review = await reviewTravelVideo(media.videoUrl, item.source, text);
        if (!review.pass && (motion || review.rejectedCut)) {
          log.warn('[' + platform + '] Cut rejected before reservation: ' + review.reason);
          continue;
        }
      } catch (err) {
        if (motion) {
          log.warn('[' + platform + '] Photo motion review unavailable. Holding this cut.');
          continue;
        }
        log.warn('[' + platform + '] Precheck unavailable. Upload review remains mandatory.');
      }
    }
    const postData = {
      text,
      imageUrls: media.imageUrls,
      videoUrl: media.videoUrl,
      platforms: [platform],
      scheduledAt,
      sourceImageUrls: motion && media.videoUrl ? motion.photos.map(p => p.url) : images,
      ...(motion && media.videoUrl ? {
        mediaType: 'photo-motion', photoReview: motion.evidence,
        photoCredits: motion.photos.map(({source,author,page}) => ({source,author,page}))
      } : {}),
      sourceVideoUrl: video || null,
      videoAttribution: media.videoUrl && video ? videoSourceName(video) : null
    };

    // 대시보드(dashboard/)의 정보확인/검수 화면이 같은 주제의 8개 플랫폼 초안을
    // 하나의 배치로 묶어 보여주려면 모든 플랫폼에 topic이 있어야 한다.
    postData.topic = item.source;

    if (qualityGate) {
      postData.qualityGate = qualityGate;
      if (qualityGate.pass) postData.approved = true;
    }
    // addPost()의 approved 기본값이 true라서, 재시도까지 거쳐 품질 게이트를 끝내
    // 통과 못한 배치는 approved를 그대로 두면 안 올라가야 할 글이 그냥 올라간다 —
    // status를 명시적으로 rejected로 박아서(대시보드 "반려" 버튼과 동일한 값)
    // claimDuePosts()/enforce-sns-content-rules.js가 이미 걸러내게 한다.
    if (missingSubreddit) {
      postData.status = 'rejected';
      postData.rejectedBy = 'no-subreddit';
      postData.rejectedAt = new Date().toISOString();
      postData.rejectReason = `주제에 설정된 subreddit 없음: ${item.source}`;
    } else if (isRejected(platform)) {
      postData.status = 'rejected';
      postData.rejectedBy = 'auto-quality-gate';
      postData.rejectedAt = new Date().toISOString();
    }

    if (platform === 'reddit' && redditSubreddit) {
      postData.subreddit = redditSubreddit;
    }
    if (platform === 'instagram' && partnerClip && media.videoUrl === instagramVideo) {
      postData.firstComment = partnerClip.firstComment;
    }
    if (platform === 'threads' || platform === 'facebook' || platform === 'pinterest') {
      postData.blogUrl = blogUrlByPlatform(platform);
    }
    if (platform === 'facebook' && facebookLinkVariant) {
      postData.blogUrl = facebookBlogUrl;
      postData.linkVariant = facebookLinkVariant;
      if (facebookLinkVariant === 'comment') postData.firstComment = `📖 Full guide: ${facebookBlogUrl}`;
    }
    if (platform === 'bluesky' || platform === 'mastodon' || platform === 'tumblr') {
      postData.blogUrl = blogUrlByPlatform(platform);
    }

    const queued = addPost(postData);
    const imageCount = (media.imageUrls || []).length;
    const mediaLabel = media.videoUrl
      ? '영상'
      : imageCount > 1 ? `이미지 ${imageCount}장` : imageCount === 1 ? '단일 이미지' : '미디어 없음';
    log.ok(`[${platform}] 큐 등록: ${queued.id} (예약 ${scheduledAt}, ${mediaLabel})`);
  }
};

module.exports = { queueOneTopic, PLATFORMS, IMAGE_CAROUSEL_TARGET, randomFacebookTime, nextFacebookLinkVariant, FB_LINK_CAMPAIGN, FB_COMMENT_CTA };
