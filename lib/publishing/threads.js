const axios = require('axios');
const log = require('../logger');
const { setLastError } = require('./last_error');

// Meta 공식 Threads Posts 문서의 현재 Graph API 호스트를 사용합니다.
const THREADS_API_BASE = 'https://graph.threads.com/v1.0';
const THREADS_HEADERS = {
  'Content-Type': 'application/x-www-form-urlencoded'
};

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const createItemContainer = async ({ userId, accessToken, imageUrl, text, isCarouselItem }) => {
  const form = new URLSearchParams({
    media_type: 'IMAGE',
    image_url: imageUrl,
    access_token: accessToken
  });
  if (isCarouselItem) form.set('is_carousel_item', 'true');
  if (text && !isCarouselItem) form.set('text', text);

  const res = await axios.post(
    `${THREADS_API_BASE}/${userId}/threads`,
    form.toString(),
    { headers: THREADS_HEADERS, timeout: 15000 }
  );
  const id = res.data?.id;
  if (!id) throw new Error('미디어 컨테이너 생성 실패');
  return id;
};

/**
 * 캐로셀 아이템 컨테이너를 만들자마자 바로 CAROUSEL 래퍼에 참조하면
 * "Invalid parameter" 오류가 난다 — Instagram과 마찬가지로 Threads도
 * 이미지 처리가 끝나 status가 FINISHED가 될 때까지 기다려야 한다.
 */
const waitForThreadsContainer = async (creationId, accessToken, maxAttempts = 10) => {
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const res = await axios.get(`${THREADS_API_BASE}/${creationId}`, {
      params: { fields: 'status,error_message', access_token: accessToken },
      timeout: 15000
    });
    const status = res.data?.status;
    if (status === 'FINISHED') return;
    if (['ERROR', 'EXPIRED'].includes(status)) {
      throw new Error(`미디어 컨테이너 처리 실패 (${status}): ${res.data?.error_message || ''}`);
    }
    if (attempt < maxAttempts) await wait(3000);
  }
  throw new Error('미디어 컨테이너 처리 시간 초과');
};

// 한 게시물 안에 담을 최대 조각 수(훅 1개 + 답글 최대 4개) — 벤치마킹한 고성과 계정들의
// 답글 체인 구조(훅 -> 포인트 여러 개 -> 마무리 질문)를 참고해 2단(훅/디테일)보다
// 늘렸다(2026-08-31 사용자 요청: "~5개 정도로 만들어서 답글 식으로 정리해줘").
// 2026-11-16: 번역(일/중간체/중번체) 3조각을 위해 +3 — curate/translate.js가 영어 쪽을
// 먼저 기존 한도(3)로 압축한 뒤 번역 문단 3개를 붙이므로, 합쳐도 항상 이 한도 안에 든다.
const MAX_THREAD_PARTS = 6;

/**
 * 본문을 빈 줄(문단) 기준으로 최대 MAX_THREAD_PARTS 조각으로 나눕니다. 첫 조각이
 * 원 게시물(훅)이 되고, 나머지는 순서대로 답글 체인이 됩니다.
 * curate.js의 Threads 포맷은 보통 "훅 -> 관찰 -> 관찰 -> 주의사항 -> 질문"을 빈 줄로
 * 구분하지만, Claude나 사람이 항상 그렇게 쓴다는 보장이 없다 — 실제로 빈 줄 없이 한 줄바꿈만
 * 쓴 게시물이 나와 답글이 조용히 스킵된 적이 있음(2026-08-29). 빈 줄(\n\n)을 먼저
 * 찾고, 없으면 줄바꿈(\n) 기준으로 나눈다. 문단이 MAX_THREAD_PARTS개를 넘으면 마지막
 * 조각에 나머지를 모두 합쳐 개수를 맞춘다. 그마저 나눌 게 없으면(한 줄짜리 게시물)
 * 훅=전체, 답글 없음.
 */
const capParts = (parts, maxParts) => {
  if (parts.length <= maxParts) return parts;
  if (maxParts === 1) return [parts.join(' ').slice(0, 480)];
  if (maxParts === 2) return [parts[0], parts.slice(1).join(' ').slice(0, 480)];
  const middle = parts.slice(1, -1).join(' ').slice(0, 480).trim();
  return [parts[0], middle, parts.at(-1)].filter(Boolean);
};

// 2026-11-24 실측: 번역이 붙은 조각이 500자를 넘어 "Param text must be at most 500 characters long"으로
// 같은 글이 4번 연속 실패 → api_safety 연속 오류 보호가 스레드 발행 전체를 6시간씩 막아 11/21 이후
// 스레드가 한 건도 안 나갔다. 첫·마지막 조각과 영상 본문엔 길이 검사가 아예 없었다.
// 모든 조각을 문장 경계에서 PART_LIMIT 이하로 맞춘다(Threads 한도 500, 여유 10).
const PART_LIMIT = 490;
const clampPart = (part) => {
  const chars = [...String(part || '')];
  if (chars.length <= PART_LIMIT) return String(part || '');
  const head = chars.slice(0, PART_LIMIT).join('');
  const sentenceEnd = Math.max(...['. ', '! ', '? ', '。', '！', '？', '\n'].map((m) => head.lastIndexOf(m)));
  if (sentenceEnd > PART_LIMIT * 0.5) return head.slice(0, sentenceEnd + 1).trim();
  const space = head.lastIndexOf(' ');
  return `${(space > PART_LIMIT * 0.5 ? head.slice(0, space) : chars.slice(0, PART_LIMIT - 1).join('')).trim()}…`;
};

// Some queued drafts contain counters such as "2/2 … 3/3 … 4/4" after paragraphs
// are merged. Remove consecutive counters only at sentence or paragraph starts.
const removeThreadCounters = (text) => {
  const pattern = /(^|\n[ \t]*|[.!?][ \t]+)([1-9])\/\2[ \t]+(?!(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b)(?=[A-Z])/g;
  const matches = [...text.matchAll(pattern)];
  const counters = new Set();
  for (let i = 1; i < matches.length; i += 1) {
    if (Number(matches[i][2]) === Number(matches[i - 1][2]) + 1) {
      counters.add(matches[i - 1].index);
      counters.add(matches[i].index);
    }
  }
  return text.replace(pattern, (match, boundary, _number, offset) =>
    counters.has(offset) ? boundary : match);
};

const splitIntoThreadParts = (text, maxParts = MAX_THREAD_PARTS) => {
  const byParagraph = text.split(/\n\n+/).map((p) => p.trim()).filter(Boolean);
  if (byParagraph.length > 1) return capParts(byParagraph, maxParts).map(clampPart);

  const byLine = text.split(/\n+/).map((p) => p.trim()).filter(Boolean);
  if (byLine.length > 1) return capParts(byLine, maxParts).map(clampPart);

  return [clampPart(text.trim())];
};

// 🌐 본문 맨 끝 언어 안내 한 줄 (2026-11-22 사용자 결정 "B"): 본문엔 영어만 보이고 번역은
// 답글로 내려가 있어 일본어·중국어 사용자가 그냥 넘긴다는 지적. 본문에 4개 언어를 다 넣으면
// 훅이 약해 보이고, 맨 앞에 두면 첫 줄 규칙(장소·상황으로 시작)과 품질게이트의 "30일 내 같은
// 첫 줄 반려"에 걸리므로 맨 끝에 둔다. 실제로 답글에 있는 언어만 표시하고, 500자 제한을 넘으면
// 붙이지 않는다. 이 줄을 본문 맨 앞으로 옮기지 말 것.
const LANGUAGE_HINTS = [['🇯🇵', '🇯🇵 日本語'], ['🇨🇳', '🇨🇳 简体'], ['🇹🇼', '🇹🇼 繁體']];
const THREADS_TEXT_LIMIT = 500;
const addLanguageHint = (hook, replyParts) => {
  if (!hook) return hook;
  const present = LANGUAGE_HINTS.filter(([flag]) => replyParts.some((p) => p.trim().startsWith(flag)));
  if (!present.length) return hook;
  const withHint = `${hook}\n\n${present.map(([, label]) => label).join(' · ')} ↓`;
  return [...withHint].length <= THREADS_TEXT_LIMIT ? withHint : hook;
};

// 2026-11-09 사용자 요청: 본문/프로필 링크 CTA만으로는 클릭까지 가는 길이 멀어
// 유입이 거의 없었다(조회 2만/유입 10건대) — 페이스북처럼 실제 URL을 직접 보여주되,
// 본문엔 안 넣고(도달 저하 우려, content_rules.js) 답글 체인 맨 끝에 한 번만 붙인다.
// 매번 같은 문구를 쓰면 그 자체가 반복 패턴으로 스팸 신호가 될 수 있어(계정 보호
// 원칙) 문구를 몇 가지로 돌려쓴다.
const LINK_REPLY_VARIANTS = [
  '📖 Full guide (map, costs, timing) here:',
  '📖 Everything in one place:',
  "📖 Here's the full breakdown:",
  '📖 Full post, no login needed:'
];
// Measure the delivered English opening, including cached and fallback copy.
// Leave custom campaigns and editorial links untouched.
const measureOpening = (url, hook) => {
  try {
    const u = new URL(url);
    if (u.origin !== 'https://landinkorea.com' || u.username || u.password ||
        !/^\/posts\/[a-z0-9-]+(?:\.html)?\/?$/.test(u.pathname) ||
        u.searchParams.get('utm_source') !== 'threads' ||
        u.searchParams.get('utm_campaign') !== 'auto_post' ||
        u.searchParams.has('utm_content')) return null;
    const first = String(hook || '').trim().split(/\n/)[0];
    const end = first.match(/[?!.](?=\s|$)/)?.[0];
    if (end !== '?' && end !== '.') return null;
    const variant = end === '?' ? 'question_v1' : 'situation_v1';
    u.searchParams.set('utm_content', variant);
    return { variant, url: u.href };
  } catch { return null; }
};

const buildLinkReplyText = (blogUrl) =>
  `${LINK_REPLY_VARIANTS[Math.floor(Math.random() * LINK_REPLY_VARIANTS.length)]} ${blogUrl}`;

const publishTextReply = async ({ userId, accessToken, text, replyToId }) => {
  const form = new URLSearchParams({
    media_type: 'TEXT',
    text,
    reply_to_id: replyToId,
    access_token: accessToken
  });
  const res = await axios.post(`${THREADS_API_BASE}/${userId}/threads`, form.toString(), { headers: THREADS_HEADERS, timeout: 15000 });
  const creationId = res.data?.id;
  if (!creationId) throw new Error('답글 컨테이너 생성 실패');
  await waitForThreadsContainer(creationId, accessToken);

  const publishForm = new URLSearchParams({ creation_id: creationId, access_token: accessToken });
  const publishRes = await axios.post(`${THREADS_API_BASE}/${userId}/threads_publish`, publishForm.toString(), { headers: THREADS_HEADERS, timeout: 15000 });
  if (!publishRes.data?.id) throw new Error('Missing reply ID');
  return publishRes.data.id;
};

/**
 * Threads 공식 API로 텍스트/단일 이미지/캐로셀(2장 이상) 게시글을 발행합니다.
 * API는 form-urlencoded 본문과 access_token 매개변수를 요구합니다.
 *
 * imageUrls(2장 이상)가 있으면 캐로셀로 발행합니다 — 벤치마킹한 고성과
 * Threads 게시물들의 공통 구조(1장에 정보를 다 안 담고 2장째로 스와이프하게
 * 만드는 것)를 반영한 것으로, 스와이프 자체가 체류시간/상호작용 신호가 됩니다.
 * imageUrls가 1장뿐이면 단일 이미지로, 없으면 텍스트 전용으로 자동 대체합니다.
 *
 * 텍스트(영상 캡션 제외 — videoUrl일 땐 분리하지 않음)에 문단이 2개 이상이면
 * 첫 문단(훅)만 원 게시물로 올리고, 나머지는 순서대로 답글 체인(최대 4개, 총 5조각)으로
 * 따로 발행합니다 — 답글 하나씩 눌러보게 만들어 체류시간과 상호작용 기회를 늘리는
 * 구조입니다(2026-08-29 최초 요청, 2026-08-31 훅+답글1개 -> 훅+답글 최대4개로 확장).
 */
const publishToThreads = async ({ text, imageUrl, imageUrls, videoUrl, blogUrl, onReceipt }) => {
  const accessToken = process.env.THREADS_ACCESS_TOKEN;
  const userId = process.env.THREADS_USER_ID;
  const images = (imageUrls && imageUrls.length > 0) ? imageUrls : (imageUrl ? [imageUrl] : []);
  // 영상 캡션은 나누지 않는다(영상 자체가 이미 체류시간을 만들어주고, 캡션에 굳이
  // 답글 구조를 강제할 필요가 없다) — 이미지/캐로셀/텍스트 전용일 때만 분리한다.
  const caption = removeThreadCounters(text || '');
  const parts = videoUrl ? [clampPart(caption)] : splitIntoThreadParts(caption);
  const [rawHook, ...replyParts] = parts;
  const hook = addLanguageHint(rawHook, replyParts);

  if (!accessToken || !userId) {
    log.warn('THREADS_ACCESS_TOKEN 또는 THREADS_USER_ID가 없습니다. 모의 발행을 수행합니다.');
    log.ok(`[Threads 모의 발행${videoUrl ? ' / 영상' : images.length > 1 ? ` / 캐로셀 ${images.length}장` : ''}]\n${text.slice(0, 150)}...`);
    return { id: 'mock_threads_media_id' };
  }

  try {
    let creationId;

    if (videoUrl) {
      const videoForm = new URLSearchParams({
        media_type: 'VIDEO',
        video_url: videoUrl,
        access_token: accessToken
      });
      if (hook) videoForm.set('text', hook);
      const videoRes = await axios.post(
        `${THREADS_API_BASE}/${userId}/threads`,
        videoForm.toString(),
        { headers: THREADS_HEADERS, timeout: 15000 }
      );
      creationId = videoRes.data?.id;
      if (!creationId) throw new Error('영상 컨테이너 생성 실패');
      // 실제 테스트에서 Instagram Reels는 같은 영상 처리에 ~80초가 걸렸다 —
      // Threads도 이미지(20회x3초=60초)보다 훨씬 오래 걸릴 수 있어 60회x3초=180초로 늘림.
      await waitForThreadsContainer(creationId, accessToken, 60);
    } else if (images.length > 1) {
      const itemIds = [];
      for (const url of images) {
        const itemId = await createItemContainer({ userId, accessToken, imageUrl: url, isCarouselItem: true });
        await waitForThreadsContainer(itemId, accessToken);
        itemIds.push(itemId);
      }

      const carouselForm = new URLSearchParams({
        media_type: 'CAROUSEL',
        children: itemIds.join(','),
        access_token: accessToken
      });
      if (hook) carouselForm.set('text', hook);

      const carouselRes = await axios.post(
        `${THREADS_API_BASE}/${userId}/threads`,
        carouselForm.toString(),
        { headers: THREADS_HEADERS, timeout: 15000 }
      );
      creationId = carouselRes.data?.id;
      if (!creationId) throw new Error('캐로셀 컨테이너 생성 실패');
      await waitForThreadsContainer(creationId, accessToken);
    } else if (images.length === 1) {
      creationId = await createItemContainer({ userId, accessToken, imageUrl: images[0], text: hook, isCarouselItem: false });
      await waitForThreadsContainer(creationId, accessToken);
    } else {
      const containerForm = new URLSearchParams({ media_type: 'TEXT', access_token: accessToken });
      if (hook) containerForm.set('text', hook);
      const containerRes = await axios.post(
        `${THREADS_API_BASE}/${userId}/threads`,
        containerForm.toString(),
        { headers: THREADS_HEADERS, timeout: 15000 }
      );
      creationId = containerRes.data?.id;
      if (!creationId) throw new Error('미디어 컨테이너 생성 실패');
      // 이미지/영상 컨테이너처럼 여기도 생성 직후 바로 publish하면 "리소스를 찾을 수
      // 없음"(code=24, subcode=4279009)이 날 수 있다 — 이미지가 하나도 없는 실용 팁이
      // 아닌 주제(이미지 소스가 실패한 경우)가 텍스트 전용으로 떨어질 때 실측으로 확인됨
      // (2026-09-01, Gyeongbokgung Palace 테스트 발행). 이미지/영상과 동일하게 대기한다.
      await waitForThreadsContainer(creationId, accessToken);
    }

    const publishForm = new URLSearchParams({
      creation_id: creationId,
      access_token: accessToken
    });
    // 2026-09-13/14 실측: waitForThreadsContainer가 status===FINISHED를 확인한
    // 직후에도 threads_publish를 바로 호출하면 "The requested resource does not
    // exist (code=24, subcode=4279009)"가 난다 — 답글 체인에는 이미 이 레이스에
    // 대한 재시도가 있었는데(아래), 정작 원 게시물 publish에는 없어서 캐로셀/이미지/
    // 영상 게시물이 컨테이너 생성까지는 성공하고도 최종 발행 단계에서 반복적으로
    // 실패하고 있었다. 답글과 동일한 패턴(짧은 간격 재시도)을 여기에도 적용한다.
    let publishRes;
    let publishErr;
    for (const delayMs of [0, 3000, 5000]) {
      if (delayMs) await wait(delayMs);
      try {
        publishRes = await axios.post(
          `${THREADS_API_BASE}/${userId}/threads_publish`,
          publishForm.toString(),
          { headers: THREADS_HEADERS, timeout: 15000 }
        );
        publishErr = null;
        break;
      } catch (err) {
        publishErr = err;
        const apiError = err.response?.data?.error;
        const resourceNotReady = apiError?.code === 24 || apiError?.error_subcode === 4279009;
        if (!resourceNotReady) break;
      }
    }
    if (publishErr) throw publishErr;

    log.ok(`Threads 발행 완료 (Media ID: ${publishRes.data?.id}${videoUrl ? ', 영상' : images.length > 1 ? `, 캐로셀 ${images.length}장` : ''})`);

    // 답글은 별도 게시물이라 실패해도 원 게시물 발행 자체는 이미 성공한 것 —
    // 답글 실패로 전체를 실패 처리하지 않고 경고만 남긴다.
    // 발행 직후 곧바로 reply_to_id로 답글을 달면 "리소스를 찾을 수 없음"(code=24,
    // subcode=4279009)이 나는 걸 실측 확인함 — 방금 만든 게시물이 Threads 서버에
    // 답글 가능한 상태로 완전히 반영되기 전이라 그런 것으로 보여, 대기 후 재시도한다.
    // 답글 체인이 4개로 늘면서(2026-08-31) 체인 중 아무 하나가 이 레이스에 걸릴
    // 확률도 그만큼 늘어 실측으로 4/5번째 답글에서 재현됨(2026-09-01, Bukchon
    // Hanok Village 테스트 발행) — 재시도를 1회에서 2회(총 3번 시도)로 늘렸다.
    // 답글은 이전 답글에 순서대로 이어 달아 체인을 만든다 — 중간에 하나가 끝내
    // 실패하면 그 다음부터 이어 달 대상이 없어지므로 체인을 중단한다.
    //
    // 참여 속도(velocity) 시딩(2026-09-02, 리서치 근거: Threads 알고리즘은 초반 참여
    // 속도를 도달의 1순위 요인으로 취급하고, 답글 전체가 30초 안에 몰아서 올라오면
    // 실시간 대화처럼 보이지 않아 팔로워가 다시 들어와 볼 이유가 없다) — 첫 답글
    // 직후 빠른 신호 → 이후 점진적 간격으로 알림/피드 반복 노출(2026-09-06 최적화:
    // 초반 engagement velocity 강화 — 30초, 2분, 5분, 7분 간격으로 조정).
    const REPLY_SPACING_SEQUENCE = [30 * 1000, 2 * 60 * 1000, 5 * 60 * 1000, 7 * 60 * 1000];
    // 2026-11-18 실측 버그: i=0(첫 답글)만 이 대기 없이 바로 시도했다 — 링크 답글은
    // 발행 직후 REPLY_SPACING_SEQUENCE[0](30초)을 먼저 기다리고 나서야 3/5/8초 재시도에
    // 들어가는데, 첫 본문 답글은 곧바로 3/5/8초(최대 16초)만 기다렸다. 원 게시물이 Threads
    // 서버에 답글 가능한 상태로 반영되는 데 16초로 부족한 경우가 많아 code=24/subcode=4279009가
    // 계속 나고, 그 즉시 전체 답글 체인(관찰/질문/번역)이 중단된 뒤 링크 답글만 남는 패턴이
    // 반복됐다(실제 발행 확인: 훅 + 링크 답글만 달리고 중간 체인이 통째로 빠짐). 모든 답글이
    // 링크 답글과 동일한 최소 대기를 갖게 한다.
    const remember = (delta) => {
      if (typeof onReceipt !== 'function' || !publishRes.data.id) return;
      try { onReceipt({id: publishRes.data.id, expectedReplies: replyParts.length, ...delta}); }
      catch { log.warn('Could not checkpoint Threads receipt. Do not resend automatically.'); }
    };
    remember({replyIds: [], repliesPending: true});
    const opening = measureOpening(blogUrl, rawHook);
    let linkReplyId = null;
    if (blogUrl) {
      await wait(REPLY_SPACING_SEQUENCE[0]);
      const linkReplyText = opening ? '📖 Read the Land in Korea guide: ' + opening.url : buildLinkReplyText(blogUrl);
      for (const delayMs of [3000, 5000, 8000]) {
        await wait(delayMs);
        try {
          linkReplyId = await publishTextReply({ userId, accessToken, text: linkReplyText, replyToId: publishRes.data.id });
          remember({linkReplyId});
          log.ok(`Threads 링크 답글 발행 완료 (Media ID: ${linkReplyId})`);
          break;
        } catch (err) {
          const apiError = err.response?.data?.error;
          const resourceNotReady = apiError?.code === 24 || apiError?.error_subcode === 4279009;
          if (!resourceNotReady) {
            const message = apiError ? `${apiError.message} (code=${apiError.code}, subcode=${apiError.error_subcode})` : err.message;
            log.warn(`Threads 링크 답글 발행 실패: ${message}`);
            break;
          }
        }
      }
    }

    const replyIds = [];
    let previousId = publishRes.data.id;
    for (let i = 0; i < replyParts.length; i += 1) {
      await wait(REPLY_SPACING_SEQUENCE[Math.min(i, REPLY_SPACING_SEQUENCE.length - 1)]);
      let lastErr;
      let replyId;
      for (const delayMs of [3000, 5000, 8000]) {
        await wait(delayMs);
        try {
          replyId = await publishTextReply({ userId, accessToken, text: replyParts[i], replyToId: previousId });
          log.ok(`Threads 답글(${i + 2}/${parts.length}) 발행 완료 (Media ID: ${replyId})`);
          lastErr = null;
          break;
        } catch (err) {
          lastErr = err;
          const apiError = err.response?.data?.error;
          const resourceNotReady = apiError?.code === 24 || apiError?.error_subcode === 4279009;
          if (!resourceNotReady) break;
        }
      }
      // 2026-11-22 실측: 현금 게시물이 영어+일본어(1/2)만 달리고 중국어 간체·번체 답글이
      // 통째로 빠졌다 — 답글 하나가 레이스가 아닌 오류로 실패하면 체인 전체를 break했기 때문.
      // 명시적인 resource-not-ready 거절에만 60초 뒤 추가 시도를 허용한다.
      // 타임아웃/연결 오류/누락된 ID는 이미 전송됐을 수 있으므로 실제 게시 확인 전
      // 같은 조각을 재전송하지 않는다. 다른 조각은 마지막 확인된 ID에 이어 간다.
      const lastApiError = lastErr?.response?.data?.error;
      if (lastErr && (lastApiError?.code === 24 || lastApiError?.error_subcode === 4279009)) {
        await wait(60 * 1000);
        try {
          replyId = await publishTextReply({ userId, accessToken, text: replyParts[i], replyToId: previousId });
          log.ok(`Threads 답글(${i + 2}/${parts.length}) 재시도 발행 완료 (Media ID: ${replyId})`);
          lastErr = null;
        } catch (err) {
          lastErr = err;
        }
      }
      if (lastErr) {
        const apiError = lastErr.response?.data?.error;
        const message = apiError ? `${apiError.message} (code=${apiError.code}, subcode=${apiError.error_subcode})` : lastErr.message;
        log.warn(`Threads 답글(${i + 2}/${parts.length}) 발행 실패 — 이 조각만 건너뛰고 다음 답글 계속: ${message}`);
        continue;
      }
      replyIds.push({part: i + 2, id: replyId});
      remember({replyIds: [...replyIds]});
      previousId = replyId;
    }

    return blogUrl ? {
      ...publishRes.data, linkReplyId, replyIds, expectedReplies: replyParts.length,
      ...(opening ? { openingVariant: opening.variant } : {}),
      ...(linkReplyId ? { guideUrl: opening?.url || blogUrl } : {})
    } : publishRes.data;
  } catch (err) {
    const apiError = err.response?.data?.error;
    const message = apiError ? `${apiError.message} (type=${apiError.type}, code=${apiError.code}, subcode=${apiError.error_subcode}, trace=${apiError.fbtrace_id})` : err.message;
    log.err(`Threads 발행 실패: ${message}`);
    setLastError('threads', err);
    return null;
  }
};

module.exports = { publishToThreads, publishTextReply, addLanguageHint, splitIntoThreadParts, clampPart };
