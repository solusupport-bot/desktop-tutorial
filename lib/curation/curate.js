const { askAIForJSON } = require('../ai/llm');
const { wonAmounts } = require('../scheduler/quality_gate');
const { snsContentQueue } = require('../scheduler/prewritten_content');
const log = require('../logger');
const platformPerformance = require('../../data/platform_performance.json');

// 2026-09-12: "구체적 통계" 요청 — data/platform_performance.json은 아직 실측치가
// 전부 0(측정 안 됨)이라, 여기서 숫자를 지어내면 이 저장소 CLAUDE.md의 "조회수를
// 지어내지 말 것" 규칙을 정면으로 어기게 된다. 그래서 avg_views > 0인 실측 카테고리가
// 생기면 그걸 그대로 인용하고, 아직 없으면 이미 문서화된(지어낸 게 아닌) optimal
// posting time으로 대체한다. weekly-performance-review.js가 실측치를 채우기
// 시작하면 자동으로 실제 숫자가 캡션에 반영된다.
const getThreadsStatLine = () => {
  const threadsPerf = platformPerformance.threads;
  if (!threadsPerf) return null;
  const measured = Object.values(threadsPerf.by_category || {})
    .filter((c) => c.avg_views > 0)
    .sort((a, b) => b.avg_views - a.avg_views)[0];
  // 2026-09-17: optimal_posting_time("우리가 몇 시에 올리는지")을 캡션에 넣던 폴백을
  // 없앴다 — 실측 조회수(avg_views)는 독자에게 "이 계정 팔로우할 만하다"는 사회적
  // 증거로 의미가 있지만, "우리 계정은 몇 시에 올린다"는 여행자에게 아무 쓸모가
  // 없는 운영 정보다. 실제로 quality_gate.js가 이 문장이 낀 캡션을 "주제와 무관한
  // 내부 운영 메모"로 반려하며 발견했다. 측정치가 없으면 그냥 통계 얘기를 안 한다
  // (호출부가 null을 받으면 일반 관찰 문장으로 대체).
  return measured ? `Our own ${measured.category_type} Threads posts here average ${measured.avg_views} views.` : null;
};

// "Land in Korea" — 외국인 인바운드 관광객 대상 영어 콘텐츠.
// 주제 범위는 CARD_DESIGN_SPEC.md 기준: eSIM, T-money(교통카드), 세금환급, 관광경보 등
// 한국 첫 방문/체류에 실질적으로 필요한 실용 정보. 제휴처: Klook, Trip.com, GetYourGuide.
const BRAND_TOPICS = [
  'eSIM & mobile data for Korea',
  'T-money transit card (subway/bus/taxi)',
  'Tax refund (Tax Free) shopping for tourists',
  'Travel advisories & safety notices',
  'Airport transfer options (ICN/GMP)',
  'First-timer etiquette & common mistakes',
  'Crowd forecasts for popular attractions (Korea Tourism Organization live data)'
];

// 2026-09 리서치 근거(Threads/Reels 바이럴 요인 웹 조사): 도달을 가장 잘 견인하는 훅은
// "약속 제시 -> 반전/구체적 사실" 2박자 구조다 — 첫 비트가 궁금증만 만들고(구체적 정보를
// 아직 주지 않음), 두 번째 비트에서 숫자/지명 등 구체적 사실로 반전을 준다. 기존엔 구체적
// 훅 문장으로 바로 시작했는데, 그 앞에 궁금증 유발 문장을 한 단계 추가한다.
const PLATFORM_GUIDE = {
  threads: 'Purpose: turn a real first-timer friction point into a short reply-chain thread — the account '
    + 'posts the hook, then replies to its own post 3-4 more times so the thread reads as a running exchange '
    + '(benchmarked against real high-performing Korea-travel accounts that structure posts this way, shown '
    + 'as "1/2", "1/5" etc. in the app). '
    + 'Format: separate each of these with a blank line (this is required — the publisher splits on blank '
    + 'lines to create the reply chain, one paragraph = one post in the thread): '
    + '(1) a curiosity-gap hook that NAMES the specific situation, place, or moment (who/where/when) while '
    + 'withholding only the exact number or outcome for beat 2 — shape: "<action> at <named place in THIS '
    + 'topic> and <consequence>" — built only from THIS post\'s topic and source facts. Never reuse a hook about '
    + 'a different topic (2026-11-23: a T-money example sentence here was copied onto palace and bathhouse '
    + 'posts). Never a vague teaser with no named situation ("Most tourists '
    + 'get this wrong", "Nobody tells you this", "one simple secret") — the quality gate rejects those as '
    + 'generic even though specifics are allowed to wait for beat 2. '
    + '-> (2) the reveal: the exact number, won amount, or fix that resolves the situation named in (1), as a scroll-stopping fact with a '
    + 'specific number, won amount, or place name -> (3) one practical observation -> (4) one caution or rule '
    + 'of thumb -> (5) a genuine question. Keep it compact because publishing combines it into at most 3 API posts. '
    + 'Benchmarked against real high-performing Korea-travel Threads posts: the reveal beat must lead with a '
    + 'concrete number or a specific place name (a won amount, a station/neighborhood name, a day count) '
    + 'rather than a vague qualifier ("some", "a bit", "nearby") — if the source material has a specific '
    + 'figure or place name, use it there, not paraphrase it away. '
    + 'Never put an external URL in the post. End by telling readers to open the Land in Korea link in the profile. '
    + 'One observation paragraph: {{THREADS_STAT_LINE}} '
    + 'No hashtags, no markdown symbols. Each paragraph under 150 characters.',
  // 2026-11-18 사용자 결정: 링크를 댓글 대신 본문에 다시 넣는다(2026-11-17 "도달
  // 보호" 결정을 되돌림) — queue_topic.js가 이 CTA 줄의 "[LINK]" 자리를 실제
  // blogUrl로 바꿔치기한다.
  facebook: 'Purpose: stand completely on its own as useful native content — deliver real value before anyone '
    + 'needs to click anywhere. '
    + 'Format: exactly 3 short lines, each carrying one concrete fact from the source with a specific number, '
    + 'won amount, or place name (never a vague qualifier like "some" or "nearby"). '
    // 2026-11-29 실측: 페이스북 6건이 전부 품질게이트 반려 — ① 제목에 든 항목(예: "what to eat, when stalls
    // close, how to avoid overpaying")을 3줄 중 일부만 다룸 ② 첫 줄이 약속한 것(의식 시각 등)을 안 줌
    // ③ 반응 유도 줄이 없음. 게이트 기준은 그대로 두고, 그 기준을 캡션 지시에 명시한다.
    + 'Mobile preview: open with one short sentence naming the place and one practical choice the traveler can make. '
    + 'Move lists of route types, prices or exceptions below the opening. Cover only details that help that choice. '
    + 'If line 1 promises something (a time, a '
    + 'price, a trick), lines 2-3 must actually give it. '
    + '-> a 4th line that is an explicit reaction trigger: a specific question readers can answer from their own '
    + 'trip, or a short "save/share this" line tied to THIS topic — never a flat statement. '
    + '-> a 5th line that reads exactly "📖 Full guide: [LINK]" ([LINK] is a literal placeholder — the publisher '
    + 'replaces it with the real blog URL, do not write an actual URL or make one up). 1-2 emojis max, still scannable.',
  instagram: 'Purpose: a visual guide people save and share. First line must work as a video hook read in the '
    + 'first 1-2 seconds. '
    + 'Format: a curiosity-gap hook that NAMES the specific situation/place/moment (not a vague teaser like '
    + '"most people get this wrong") while withholding the exact number/tip for the next line -> the concrete reveal/tip -> a closer that is '
    + 'an explicit reaction trigger: a specific experience question readers can answer, OR a one-line takeaway framed as worth saving '
    + '("Save this for your Korea trip"), OR a send-to-a-friend line — never a flat statement with no call to react -> '
    + '"📖 More tips on the blog — link in bio." -> 5 hashtags using this tiering, never the same 5 on every '
    + 'post: 2 broad-reach tags from #KoreaTravel #VisitKorea #TravelKorea #Seoul, 1 mid tag from #SeoulTrip '
    + '#KoreaTrip #KoreaTourism, and 2 built from THIS post\'s own specific place/topic name '
    + '(e.g. a Bukchon Hanok Village post uses #BukchonHanokVillage and #HanokVillage, not a repeat of the '
    + 'broad tags) — the niche tags are what make the post findable by people searching that exact place or topic.',
  bluesky: 'Purpose: same reply-chain structure as threads, but for an audience that skews toward people who '
    + 'left other platforms and dislike marketing voice — be plain and specific, never breathless. '
    + 'Format: separate each with a blank line (the publisher splits on blank lines to build the reply '
    + 'chain): (1) a curiosity-gap hook that NAMES the specific situation/place/moment (not a vague teaser like '
    + '"most people get this wrong") while withholding the exact number for beat 2 -> (2) the reveal that names exactly what (1) teased, with a specific number, won amount, or place '
    + 'name -> (3) one practical observation -> (4) one caution -> (5) a genuine question. '
    + 'HARD LIMIT: each paragraph must be under 280 characters — Bluesky caps a post at 300 graphemes and '
    + 'anything longer gets split again or truncated. 1-2 hashtags maximum, placed inline where they read '
    + 'naturally. Hashtag tiering: 1 broad tag (#KoreaTravel or #TravelBlog) + 1 tag built from THIS post\'s '
    + 'own specific place/topic name (e.g. #Bukchon, not a repeat of the broad tag) — never the same 2 tags '
    + 'on every post. Do not add a link — the publisher appends the blog URL itself.',
  mastodon: 'Purpose: same reply-chain structure as threads, for a fediverse audience that rewards genuinely '
    + 'useful posts and is hostile to engagement-bait and ad voice. Write like a knowledgeable person sharing '
    + 'something, not like a brand. '
    + 'Format: separate each with a blank line (the publisher splits on blank lines to build the reply '
    + 'chain): (1) a curiosity-gap hook that NAMES the specific situation/place/moment (not a vague teaser like '
    + '"most people get this wrong") while withholding the exact number for beat 2 -> (2) the reveal that names exactly what (1) teased, with a specific number or place name -> '
    + '(3) one practical observation -> (4) one caution -> (5) a genuine question. '
    + 'Keep each paragraph under 450 characters. 3-5 hashtags maximum — on Mastodon hashtag timelines '
    + 'federate across instances and are a real discovery path. Hashtag tiering: 2 broad tags from '
    + '#KoreaTravel #TravelTips #Seoul + 1-2 built from THIS post\'s own specific place/topic name — never '
    + 'the same 3-5 tags on every post; the niche tags are the real federated-timeline discovery path. '
    + 'Place hashtags in final reply for federation preference. Do not add a link — the publisher appends the blog URL.',
  reddit: 'Purpose: seed meaningful discussion in relevant subreddits while avoiding "promotional" flagging. '
    + 'Format: lead with context statement that shows genuine value to the subreddit (not a generic hook) '
    + '-> 2-3 practical points with specific details (won amounts, place names, time estimates) '
    + '-> plant blog link naturally in replies (not in post body — subreddits penalize promotional links in posts). '
    + 'Subreddit strategy: r/korea (primary) + r/travel or r/IWantOut (secondary based on content type). '
    + 'Write like you\'re answering a specific question someone in that community would have, not like you\'re '
    + 'promoting anything. Reddit karma comes from genuine helpfulness, not marketing.',
  pinterest: 'Purpose: drive click-throughs to blog via search engine optimization and visual discovery. '
    + 'Format: keyword-dense description with 2-3 concrete tips (specific won amounts, place names, '
    + 'time estimates, day counts) in numbered format -> blog link and call-to-action. '
    + 'SEO strategy: first line = topic + benefit (e.g. "Korea eSIM costs less than roaming: here\'s how"). '
    + 'Rich Pins preferred (description + image metadata). Alt text required for accessibility + discovery. '
    + 'Board strategy: search 50k+ follower boards in Travel/Korea category, avoid niche boards under 10k followers. '
    + 'Create 2-3 visual variations per blog post (different title crops, accent colors).',
  tumblr: 'Purpose: a single self-contained post (no reply chain, length is not a constraint) for an '
    + 'audience that favors genuinely useful, specific writing over marketing voice and reblogs posts that '
    + 'feel worth saving. '
    + 'Format: a curiosity-gap opening line that states the concrete reveal in the same sentence (do not '
    + 'split hook and reveal across paragraphs like Threads does) -> 2-3 short numbered points with real '
    + 'specifics (a won amount, a place name, a time) -> a one-line closer. '
    + 'Do not include hashtags in the body — Tumblr discovery runs on the tags field the publisher attaches '
    + 'separately (10-20 high-volume tags: #koreatravel, #travelblogs, #southkorea, #tourismkorea, etc. '
    + 'plus 5 niche tags matching content specifics). Tag strategy: reach volume tags first, niche second. '
    + 'Do not add a link — the publisher appends the blog URL.'
};

// 소수점 있는 숫자(예: "99.77%")의 마침표를 문장 구분자로 오인하면 "99. 77%"처럼
// 실제 게시글에 그대로 깨진 채 나간다(2026-08-27 발행된 혼잡도 예측 게시물에서 실제로 발생) —
// 숫자 사이의 마침표는 임시로 치환해뒀다가 분리 후 되돌린다.
const DECIMAL_PLACEHOLDER = '@@DECIMAL@@';
const splitSentences = (text) => {
  const protectedText = text.replace(/(\d)\.(\d)/g, `$1${DECIMAL_PLACEHOLDER}$2`);
  return (protectedText.match(/[^.!?]+[.!?]*/g) || [protectedText])
    .map((s) => s.trim().split(DECIMAL_PLACEHOLDER).join('.'))
    .filter(Boolean);
};

// Phase 2.1 (2026-09-06): Threads question expansion
// Benchmarked against high-performing accounts — top 3 question types:
// 1. Loss/experience-sharing ("Anyone else lose money...") = social proof + cost concern
// 2. Crowdsourced advice ("What would you add...") = engagement from community
// 3. Direct CTA + experience-sharing ("Worth knowing...") = low-friction explicit action
// Rotate by seed to ensure variety across same topics (prevent repetition when same topic repeats).
const THREADS_QUESTIONS = [
  'Anyone else lose money on this mistake?',
  'What would you add for someone landing tomorrow?',
  'Worth knowing before you land? Reply with what surprised you.',
  'Did this trip you up your first time too? Drop a comment.',
  'How much did this actually cost you on your trip?',
  'What surprised you the most when you landed?'
];

const INSTAGRAM_CLOSERS = [
  'Save this — you\'ll regret it if you don\'t.',
  'Comment: which one surprised you the most?',
  'Screenshot this before you land in Korea.',
  'Done any of these? Comment your story below.',
  'Save this guide — trust me on this one.',
  'Which one did you NOT know? Drop a 🇰🇷'
];

const travelTags = (body) => {
  const topics = ['Seoul Forest', 'Seoraksan', 'Andong', 'Hahoe Village', 'Busan', 'Jeju', 'Gyeongju',
    'Incheon', 'Seoul', 'Suwon', 'Gyeongbokgung', 'Hanbok', 'Templestay', 'KTX', 'Korean Food', 'eSIM'];
  const matches = topics.filter(name => new RegExp('\\b' + name + '\\b', 'i').test(body));
  return ['#KoreaTravel', ...matches.slice(0, 3).map(name => '#' + name.replace(/ /g, ''))].join(' ');
};

// 2026-11-19: "약속 -> 반전" 2단 훅의 첫 비트였던 범용 오프닝 문장 목록(PROMISE_OPENERS)을
// 삭제했다. 10/19~11/19 Threads 실측 101건 중 65건이 그 6개 문장으로 시작했고("Everyone
// assumes this works the same as back home. It doesn't." 28회), 그런 글의 조회수 중앙값은
// 47회로 구체적 장소·상황으로 시작한 글(161회)의 1/3이었다. 조회 상위 10건은 전부 구체 장면
// 훅이었다. 첫 줄은 항상 원본의 구체적 문장으로 시작한다 — 범용 문장 뱅크를 다시 만들지 말 것.
// 재사용 차단은 lib/scheduler/quality_gate.js의 checkOpeners가 한다.

// Threads와 같은 이유(IG도 캡션 속 외부 링크는 도달을 억제하는 경향이 있어 bio 링크로
// 유도)로, Instagram도 SNS -> 블로그 유입 순환에서 빠져 있던 CTA를 추가한다(2026-09-02
// 사용자 지적: "마지막 블로그 유입으로 가는것 까지 잘 짜여진 구조로 만들어야된다" —
// 점검해보니 Threads/Facebook은 블로그 CTA가 있었지만 Instagram만 빠져 있었음).
const INSTAGRAM_BLOG_CTA = '📖 More tips on the blog — link in bio.';

const pick = (arr, seed) => arr[seed % arr.length];

// 2026-10-17 사용자 지적("인스타에 올린 영상이 허접함"): 영상 번인 자막이 훅 문단
// 하나만, 그것도 3초만 떴다 — 나머지 27초는 정보 없이 음악만 흐르는 스톡 영상이었다.
// 팔로워 대비 10배 이상 터진 아웃라이어(data/outlier_structure_library.md)는 전부
// 영상 내내 정보를 보여주거나 말한다. 블로그 CTA("link in bio")와 해시태그 줄은
// 캡션에만 있으면 되고 화면에 띄울 필요가 없어 제외하고, 정보 전달 문단(훅/팁/클로저)
// 최대 3줄만 뽑는다 — lib/media/mix_audio.js가 이 줄들을 영상 길이에 맞춰 순서대로
// 나눠 보여준다.
const videoCaptionLines = (text) => (text || '')
  .split('\n\n')
  .map((p) => p.trim())
  .filter((p) => p && !p.startsWith('#') && !/link in bio/i.test(p))
  .slice(0, 3);

// 벤치마킹한 고성과 Threads 게시물들의 공통점: 훅 문장에 구체적 숫자나 지명이
// 있으면(예산, 요금, 역/동네 이름) "저렴한 편" 같은 모호한 표현보다 공유가 잘 됨.
// 처음 두 문장 중 숫자·₩·%·시간이 들어간 문장이 있으면 그걸 훅으로 앞세우고,
// 없으면 억지로 만들지 않고 원래 순서(sentences[0])를 그대로 씁니다.
const HAS_CONCRETE_DETAIL = /\d/;
const pickHookSentence = (sentences) => {
  const candidate = sentences.slice(0, 2).find((s) =>
    HAS_CONCRETE_DETAIL.test(s) && !/^(?:from there|then|after that|it|they|this|that|these|those|there|but|because|so)\b/i.test(s.trim()));
  if (!candidate) return { hook: sentences[0], rest: sentences.slice(1) };
  const rest = sentences.filter((s) => s !== candidate);
  return { hook: candidate, rest };
};

/**
 * GROQ_API_KEY 없이도 같은 원본을 플랫폼 특성에 맞게 서로 다른 구조로 재가공합니다.
 * Threads: 훅 문장 -> 관찰 1~2개 -> 질문형 CTA, 각 문단을 빈 줄로 구분(최대 5조각) —
 * threads.js가 빈 줄 기준으로 잘라 훅=원 게시물, 나머지=답글 체인으로 발행한다
 * (2026-08-31 사용자 요청: 훅+답글1개였던 2단 구조를 답글 체인 최대 5조각으로 확장).
 * 문장이 부족하면 조각 수가 자연히 5개보다 적어질 뿐, 억지로 채우지 않는다.
 * Facebook: 도입 문장 + 번호 목록 + CTA (저장/공유 유도, 스캔하기 쉬운 형태)
 * seed는 같은 주제가 반복될 때 훅/CTA 문구가 겹치지 않도록 회전시키는 값입니다.
 */
const reshapeByTemplate = (rawItem, platform, seed = 0) => {
  const sentences = splitSentences(rawItem.content);

  if (platform === 'threads') {
    const { hook: pickedHook, rest } = pickHookSentence(sentences);
    const hook = pickedHook || rawItem.content;
    const question = pick(THREADS_QUESTIONS, seed);
    // 구체적 훅 -> 관찰 최대 2개(실측/문서화된 통계 1개 포함) -> 질문 = 최대 4조각.
    // 원 게시물(첫 문단)은 답글 체인이 끊겨도 혼자 읽히도록 항상 구체적 hook 문장이다.
    const statLine = getThreadsStatLine();
    const observations = [statLine, ...rest].filter(Boolean).slice(0, 2);
    const parts = [hook, ...observations, question].filter(Boolean);
    return parts.join('\n\n');
  }

  if (platform === 'facebook') {
    // Groq 호출이 막혀 이 템플릿으로 떨어질 때도 PLATFORM_GUIDE.facebook과 같은
    // 형식을 내야 한다 — 숫자/장소명이 있는 문장 우선으로 최대 3줄 + 마지막 줄
    // 고정 "📖 Full guide: [LINK]"(queue_topic.js가 [LINK]를 실제 blogUrl로
    // 바꿔치기한다, 2026-11-18: 본문 링크를 다시 쓰기로 함).
    const concrete = sentences.filter((s) => HAS_CONCRETE_DETAIL.test(s));
    const lines = (concrete.length ? concrete : sentences).slice(0, 3);
    // 2026-11-29: 품질게이트가 반응 유도 줄 없는 페이스북 글을 반려한다 — 템플릿도 질문 한 줄을 넣는다.
    return [...lines, pick(THREADS_QUESTIONS, seed), '📖 Full guide: [LINK]'].filter(Boolean).join('\n\n');
  }

  if (platform === 'instagram') {
    const { hook: pickedHook, rest } = pickHookSentence(sentences);
    const hook = pickedHook || rawItem.content;
    const closer = pick(INSTAGRAM_CLOSERS, seed);
    return [hook, rest[0], closer, INSTAGRAM_BLOG_CTA, travelTags(rawItem.content)].filter(Boolean).join('\n\n');
  }

  if (platform === 'bluesky' || platform === 'mastodon') {
    // 둘 다 답글 체인 구조라 threads와 같은 조각 구성을 쓴다. 다만 threads는 본문에
    // URL을 넣으면 도달이 억제돼서 "링크는 bio에"로 우회하는데, 이 둘은 링크 페널티가
    // 없어 발행 단계(daily-auto-post.js)에서 글 주소를 본문에 직접 붙인다 — 그래서
    // 여기서는 CTA 문구를 넣지 않고 조각만 만든다.
    const { hook: pickedHook, rest } = pickHookSentence(sentences);
    const hook = pickedHook || rawItem.content;
    const observations = rest.slice(0, 2).filter(Boolean);
    const question = pick(THREADS_QUESTIONS, seed);
    return [hook, ...observations, question].filter(Boolean).join('\n\n');
  }

  if (platform === 'tumblr') {
    // Tumblr는 답글 체인이 없는 단일 게시물이라 pinterest/facebook과 같은 번호
    // 매긴 tip 구조를 재사용한다 — 발견 경로가 본문 해시태그가 아니라 게시물의
    // tags 필드(tumblr.js가 별도로 붙인다)라, 본문에 해시태그를 넣지 않는다.
    const intro = sentences[0] || rawItem.content;
    const points = sentences.slice(1, 4);
    const bullets = points.length
      ? points.map((s, i) => `${i + 1}. ${s}`).join('\n')
      : '';
    return [intro, bullets].filter(Boolean).join('\n\n');
  }

  if (platform === 'pinterest') {
    // Pinterest는 검색엔진에 가깝다 — 캡션 형식보다 키워드 밀도가 중요하므로
    // facebook과 같은 번호 매긴 구체적 tip 구조를 그대로 재사용한다.
    const intro = sentences[0] || rawItem.content;
    const points = sentences.slice(1, 4);
    const bullets = points.length
      ? points.map((s, i) => `${i + 1}. ${s}`).join('\n')
      : '';
    return [intro, bullets].filter(Boolean).join('\n\n');
  }

  return rawItem.content.slice(0, 280);
};

// 캐시된(Claude Code 세션에서 사람 검수로 미리 쓴) 캡션은 이미 구체적 첫 문장으로 시작한다 —
// 2026-11-19까지는 여기서 그 앞에 범용 오프닝 문장을 얹었는데, 그게 조회수를 1/3로 깎은
// 원인이었다(위 삭제 기록 참고). 이제는 원문을 그대로 쓰고 Instagram 블로그 CTA만 보장한다.
const finalizeCachedCaption = (platform, text) => {
  // 2026-09-04 실측 버그: 캐시된(미리 써둔) Instagram 캡션 90개 전부에 블로그 CTA가
  // 없었다 — reshapeByTemplate 경로에만 INSTAGRAM_BLOG_CTA를 붙이고 있어서, 캐시를
  // 우선하는 자동 실행(daily-topic.yml)에서는 약 30일치 게시물이 블로그로 가는 길
  // 없이 해시태그로 끝나 있었다. 여기서도 동일하게 보장한다(해시태그 줄 바로 앞에
  // 넣어야 CTA가 해시태그 더미에 묻히지 않는다).
  if (platform !== 'instagram' || /link in bio|landinkorea/i.test(text)) return text;
  const paragraphs = text.split('\n\n');
  const hashtagIndex = paragraphs.findIndex((p) => p.trim().startsWith('#'));
  if (hashtagIndex === -1) return `${text}\n\n${INSTAGRAM_BLOG_CTA}`;
  paragraphs.splice(hashtagIndex, 0, INSTAGRAM_BLOG_CTA);
  return paragraphs.join('\n\n');
};

/**
 * 수집된 원본 항목 하나를 "Land in Korea" 브랜드 톤의 플랫폼별 게시글 초안으로 큐레이션합니다.
 * 우선순위: (1) 미리 써둔 큐(prewritten_content.js — 대화형 세션에서 API 과금 없이 작성해둔 것)
 * -> (2) GROQ_API_KEY가 있으면 Groq 무료 등급 실시간 호출 -> (3) 규칙 기반 템플릿 재가공.
 * 2026-08-30엔 유료 API 이중 과금을 피하려 자동 실행에서 키를 뺐지만, 2026-09-24 무료 Groq로
 * 옮기면서 daily-topic.yml에 다시 넣었다 — 과금이 없으므로 (2)가 자동 실행에서도 돈다.
 */
// 2026-10-13 실측: 금액 대조 게이트가 생긴 첫날 AI가 자료에 없는 금액(지하철 ₩1,200 등)을 계속 지어내
// 재시도를 다 쓰고 주제 3개가 전부 반려됐다 — 쓸 수 있는 금액 목록을 미리 못박아 애초에 못 지어내게 한다.
const moneyRule = (content) => {
  const amounts = [...new Set(wonAmounts(content))];
  return amounts.length
    ? `Only these won amounts may appear, written exactly like this: ${amounts.map((n) => `₩${n.toLocaleString('en-US')}`).join(', ')}. Do not write any other won amount, fare, or price — no estimates, rounding, or "k" shorthand.`
    : 'The source has no won amounts — do not mention any won amount, fare, or price.';
};

const curateContent = async (rawItem, platforms = ['threads', 'facebook', 'instagram'], seed = 0) => {
  // 2026-09-17 실측 버그: seed는 pickNextTopic()이 "지금까지 쓴 전체 게시물 수"
  // (state.history.length)로 매길 뿐 어떤 주제인지와 무관하다 — 반면 이 캐시는
  // "seed 37일 때 쓸 주제는 X일 것"이라는 예상하에 미리 써둔 것이라, topic_bank.json에
  // 새 주제가 추가되거나 순서가 바뀌면(rankByLeastRecentlyUsed) 같은 seed가 가리키는
  // 실제 주제가 달라진다. 그 결과 캐시된 캡션이 완전히 다른 주제로 발행되는 사고가
  // 실제로 발생했다(3배치 21건, "Useful travel apps"에 경복궁 캡션이 붙는 식) — 큐레이션
  // 자체는 멀쩡한데 검수 승인이 막혀 있던 덕에 발행 전에 발견해 반려할 수 있었다.
  // 캐시 항목마다 원래 어떤 주제용이었는지(source)가 이미 저장돼 있으므로, seed가
  // 같아도 주제가 다르면(rawItem.source와 불일치) 캐시를 쓰지 않고 Claude/템플릿으로
  // 폴백한다 — 이러면 seed 재사용 문제 자체가 안전하게 무력화된다.
  const cached = snsContentQueue.get(seed);
  const queued = cached && cached.source === rawItem.source ? cached : null;
  if (cached && !queued) {
    log.warn(`캐시된 콘텐츠(seed=${seed})의 주제("${cached.source}")가 실제 주제("${rawItem.source}")와 달라 사용하지 않습니다.`);
  }
  // 2026-09-04: reddit(먼저 추가) 이후 pinterest까지 추가하면서 캐시 체크가 "모든
  // 플랫폼이 캐시에 있어야" 조건이라, 캐시에 없는 새 플랫폼 하나 때문에 기존
  // threads/facebook/instagram 90개 캐시 전체가 무효화되고 매번 템플릿으로 대체될
  // 뻔했다(실제로 reddit 추가 커밋에서 이미 발생 중이었고, pinterest 테스트 중에야
  // 발견함). sns_content_queue.json에 원본이 없는 플랫폼(reddit, pinterest)은 캐시
  // 필수 목록에서 빼고, facebook 캡션(번호 매긴 구체적 tip 목록)을 재활용한다.
  // 2026-09-05: bluesky/mastodon을 추가하면서 같은 함정을 또 밟을 뻔했다 — 캐시에 없는
  // 플랫폼을 여기 등록하지 않으면 기존 캐시 전체가 무효화된다. 다만 재활용 원본은
  // reddit/pinterest(facebook의 번호 매긴 tip 목록)와 다르다: bluesky/mastodon은 둘 다
  // 답글 체인 구조라 threads 캡션(빈 줄로 구분된 5문단)이 그대로 맞는다.
  // tumblr는 threads/bluesky/mastodon과 달리 답글 체인이 없는 단일 게시물이라
  // facebook의 "구체적 tip 번호 목록" 구조(문단이 이미 하나로 뭉쳐 있음)가 더
  // 잘 맞는다 — threads 원문을 쓰면 문단이 쪼개진 채로 한 게시물에 다 들어가
  // 버려 어색하다.
  const UNCACHED_PLATFORMS = ['reddit', 'pinterest', 'bluesky', 'mastodon', 'tumblr'];
  const CHAIN_PLATFORMS = ['bluesky', 'mastodon'];
  const cacheRequiredPlatforms = platforms.filter((p) => !UNCACHED_PLATFORMS.includes(p));
  if (queued && cacheRequiredPlatforms.every((p) => queued[p])) {
    log.ok(`사전 작성된 콘텐츠 사용 (seed=${seed}, API 호출 없음)`);
    const hooked = {};
    platforms.forEach((p) => {
      if (CHAIN_PLATFORMS.includes(p)) {
        // 답글 체인 플랫폼이라 같은 구조의 threads 캐시 원문을 재활용한다.
        hooked[p] = queued.threads
          ? finalizeCachedCaption(p, queued.threads)
          : (queued.facebook || rawItem.content);
      } else if (UNCACHED_PLATFORMS.includes(p)) {
        hooked[p] = queued.facebook || queued.threads || rawItem.content;
      } else {
        hooked[p] = finalizeCachedCaption(p, queued[p]);
      }
    });
    return hooked;
  }

  const apiKey = process.env.GROQ_API_KEY;

  if (!apiKey) {
    log.warn('GROQ_API_KEY가 없어 규칙 기반(템플릿) 재가공을 수행합니다.');
    const fallback = {};
    platforms.forEach((p) => { fallback[p] = reshapeByTemplate(rawItem, p, seed); });
    return fallback;
  }

  // 2026-09-17 실측 버그(quality_gate.js가 최초로 잡아냄): threads 가이드가 Claude에게
  // "0이면 optimal_posting_time을 인용하라"는 조건 로직을 그대로 던져주니, 실제 숫자
  // 대신 "아직 측정 안 됐다"는 걸 설명하는 메타 문장("Our own Threads views aren't
  // measured yet...")을 캡션에 그대로 써버렸다 — 발행하면 이상해 보일 뻔한 걸 검증기가
  // 막았다. getThreadsStatLine()이 이미 만들어주는 완성된 문장(또는 통계가 전혀 없을 때
  // 뭘 해야 하는지)을 직접 프롬프트에 박아 넣어 Claude가 조건을 스스로 추론하지 않게 한다.
  const threadsStatLine = getThreadsStatLine();
  const threadsStatInstruction = threadsStatLine
    ? `naturally reword this fact into the paragraph, don't quote it verbatim: "${threadsStatLine}"`
    : 'a genuinely useful practical tip — do not mention analytics, view counts, measurement status, or posting times at all (no performance data exists yet)';
  const guide = platforms
    .map((p) => `- ${p}: ${(PLATFORM_GUIDE[p] || 'Write naturally.').replace('{{THREADS_STAT_LINE}}', threadsStatInstruction)}`)
    .join('\n');
  // Keep the same opening brief across quality retries for a given topic.
  const questionFirst = require('node:crypto').createHash('sha256')
    .update(String(rawItem.source)).digest()[0] < 128;
  const prompt = `You run "Land in Korea", an English-language social account helping first-time visitors and foreign residents navigate practical life in Korea. Write platform-specific post drafts based on the source material below.

[Structure — hook, bridge, resolve, CTA]
Every draft should move through these four beats, adapted to each platform's guide below:
1. First line: name the exact destination or service and the travel decision in natural search language. Start with a concrete question or a useful answer. Never invent a personal visit, quote, price or mishap. Preserve exceptions and closure days across all languages.
2. Bridge: one sentence connecting that hook to why the rest is worth reading.
3. Resolve: the actual useful fact(s) from the source material — concrete, specific, no invented numbers.
   The ending MUST pay off exactly what the hook promised: if the hook names a number ("3 mistakes"), deliver exactly that many;
   if it raises a worry or loss, the post must end with the fix; if it flips a common belief, explain why right after the hook.
   Never hook with something the body does not deliver.
4. Reaction close: end with a line that gives people a real reason to react — a specific question they can answer from their
   own experience (drives comments), a one-line takeaway worth saving, or a send-to-a-friend line when the info protects
   someone's money or safety ("Send this to a friend going to Korea" is allowed — 2026-10-13 user decision).
   Never generic bait ("like if you agree", "tag 3 friends", "share this post"). Follow each platform guide's CTA style. Never a bare "learn more".

[Topic lock] Every sentence, especially the hook, must be about this post's topic and its source facts only.
   Do not bring in another topic's object, card, place, or won amount (e.g. no transit-card/T-money line on a palace
   or bathhouse post) — the quality gate rejects off-topic captions and the post is then not published at all.

[Patterns that over-performed for Korea-travel accounts (2026-10 benchmark, 25 outlier reels) — pick the ONE that fits
the source, copy the structure only, never the wording]
A. Warning: hook stops an action the reader is about to take ("Don't <action> yet if <condition from THIS topic>")
   -> close with the one exact thing to do instead + "save this for your trip".
B. Price contrast: hook puts two real won amounts side by side for the same result
   -> options worst-to-best, one line each -> close with "Which one would you pick?".
C. Local's contrarian take: hook flips a common belief in one plain sentence
   -> reasons -> close with "Agree, or did it go differently for you?".
D. "Korea has this / doesn't have this": hook states one surprising rule or amenity
   -> why it exists -> close with "Is it like this where you're from?".
E. Scam or money-loss warning: hook names the risk
   -> how to spot and avoid it -> close with "Send this to a friend going to Korea".
F. Traveler question (Threads-benchmarked, 2026-10-24): hook is phrased as the literal question a confused
   first-timer would ask in the moment, not a declarative statement ("Does your card need activating before
   the subway gate?" / "Is -13°C actually normal for Seoul in January?") -> close by answering it directly, as
   if replying to that exact question -> close with "Did this confuse you too?" or "What would you ask before
   landing?". Real accounts under 600 followers posting genuine first-person questions about Korea travel drew
   10-30x their follower count in replies, more than declarative hooks alone draw (see data/outlier_structure_library.md).
Narrow every hook to who, where, and the exact moment (on the bus, at the airport kiosk) — generic "Korea travel tips" hooks under-performed.
Only use a number, price, or claim that the source material actually supports.
Write like a person sharing something they just learned, not an ad. Vary sentence length and phrasing across platforms — don't repeat the same clause structure in every draft.

[Brand topic focus — stay within these unless the source clearly fits one]
${BRAND_TOPICS.map((t) => `- ${t}`).join('\n')}

[Source material]
Source: ${rawItem.source} / @${rawItem.author}
Content: ${rawItem.content}
Link: never write any URL yourself (no source/reference sites) — the publisher adds the Land in Korea (landinkorea.com) link.

[Money rule — enforced by an exact-match check before publishing]
${moneyRule(rawItem.content)}

[Platform guides]
${guide}

[Reader decision]
For each platform, anchor the post in one concrete decision supported by the source. Explain who should choose which option and why, or give one useful action when there is only one option. Never imply a saving, deadline, local endorsement or product benefit without evidence. Give away the practical answer in the post. Keep existing link and caption rules. For video, avoid promising a demonstration or outcome the source does not show.
${platforms.includes('threads') ? 'Threads only: for beat 1, write one short sentence. ' + (questionFirst
  ? 'Ask a specific traveler question ending in a question mark.'
  : 'State the specific travel situation and constraint as a sentence ending in a period. Do not ask a question in beat 1.') + ' Keep the answer in beat 2 and the closing question separate. This opening instruction takes precedence over the suggested patterns.' : ''}

Respond ONLY with this JSON shape (no explanation, no code fences):
{${platforms.map((p) => `"${p}": "..."`).join(', ')}}`;

  try {
    const parsed = await askAIForJSON(prompt);
    log.ok('AI 큐레이션 완료');
    return parsed;
  } catch (err) {
    log.err(`AI 큐레이션 실패: ${err.message}. 템플릿 재가공으로 대체합니다.`);
    const fallback = {};
    platforms.forEach((p) => { fallback[p] = reshapeByTemplate(rawItem, p, seed); });
    return fallback;
  }
};

// splitSentences/pickHookSentence/pick/INSTAGRAM_CLOSERS/INSTAGRAM_BLOG_CTA는
// lib/media/card_news/content_map.js(카드뉴스 콘텐츠 매핑)가 재사용한다 — 원본 문장을
// 그대로 재배치하는 규칙 기반 로직과 이미 승인된 브랜드 문구 뱅크를 카드뉴스용으로
// 새로 베끼지 않기 위함(원본이 바뀌면 여기도 같이 바뀌도록).
module.exports = {
  curateContent,
  reshapeByTemplate,
  splitSentences,
  pickHookSentence,
  pick,
  INSTAGRAM_CLOSERS,
  INSTAGRAM_BLOG_CTA,
  videoCaptionLines
};
