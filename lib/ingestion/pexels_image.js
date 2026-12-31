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
const { OTHER_COUNTRY, pexelsSlug } = require('./topic_match');
const { getTopicPhotographers, recordTopicPhotographer } = require('../scheduler/topic_rotation');

const PEXELS_SEARCH_URL = 'https://api.pexels.com/v1/search';

// 주제별 실제 사진 검색어. korea_travel.js의 SOURCES[].topic과 키를 맞춥니다.
//
// 중요: 각 배열의 i번째 검색어는 korea_travel.js의 해당 주제 content 배열
// i번째 "각도"와 반드시 내용이 맞아야 합니다 (배열 길이도 동일해야 함).
// topic_rotation.js가 같은 seed로 content 각도와 이 검색어를 동시에 고르기
// 때문에, 배열 길이가 다르면 seed%content.length와 seed%query.length가
// 어긋나서 본문과 무관한 이미지가 나올 수 있습니다 (실제로 발생했던 버그:
// "손 제스처/에티켓" 본문에 "한옥마을 풍경" 사진이 붙었던 사례).
// 새 주제를 추가하거나 각도를 늘릴 때는 이 1:1 대응을 반드시 유지하세요.
// 모든 검색어에 반드시 "korea/seoul/korean" 등 한국 신호가 명시적으로 들어가야 합니다.
// (실제로 이 신호가 빠진 검색어들 때문에 외국 느낌의 사진이 섞여 나온 적이 있었습니다.)
// 아래 검색어 자체에도 넣어두지만, fetchTopicImage에서 API 호출 시 " south korea"를
// 한 번 더 강제로 덧붙여 이중 안전장치를 둡니다.
const currentSeason = (month = new Date().getMonth() + 1) =>
  (month >= 3 && month <= 5 ? 'spring' : month >= 6 && month <= 8 ? 'summer' : month >= 9 && month <= 11 ? 'autumn' : 'winter');
// [angle0: 계절별 날씨 특징, angle1: 실내외 온도차/레이어링] — 콘텐츠 각도 수(2)와 길이를 맞춘다.
const SEASON_QUERIES = {
  spring: ['seoul cherry blossom spring street', 'seoul spring light jacket layering'],
  summer: ['seoul summer rain umbrella street', 'seoul summer heat cafe air conditioning'],
  autumn: ['seoul autumn foliage palace', 'seoul autumn coat layering street'],
  winter: ['seoul snow winter city street coat', 'seoul winter padded jacket subway']
};

const TOPIC_QUERIES = {
  "Haeinsa Temple in Hapcheon: the Tripitaka Koreana depositories, the 3,000 won ticket, the winter 5 pm closing, and what you cannot enter": ["haeinsa temple hapcheon gayasan south korea","haeinsa temple janggyeongpanjeon depositories south korea"],
  "Tongyeong Cable Car on Mireuksan: the 9-minute ride, weekday 10 am and weekend 9 am starts, the 50-minute last ticket rule, and the Wednesday closures": ["tongyeong cable car mireuksan south korea","tongyeong harbor hallyeosudo view south korea"],
  "Jeongdongjin Station and Sandglass Park in Gangneung: the sea-side platform, the sunrise train, the free beach, and the once-a-year sandglass turn": ["jeongdongjin station beach gangneung south korea","jeongdongjin sandglass park gangneung south korea"],
  "Gunsan day trip: the Gyeongam-dong Railroad Village, the Modern History Street, the Monday museum closure, and a 4.3 km walking course": ["gunsan modern history street jangmi south korea","gyeongam-dong railroad village gunsan south korea"],
  "Changgyeonggung Palace in Seoul: the 9 pm closing, the 1,000 won ticket, the Monday closure, and the Hyehwa Station approach": ["changgyeonggung palace seoul south korea","changgyeonggung honghwamun gate seoul korea"],
  "Tongin Market lunchbox cafe in Seoul: the 500 won brass coins, the 3 pm sales stop, and the Gyeongbokgung Station walk": ["tongin market seoul south korea","tongin market lunchbox cafe seoul korea"],
  "Manjanggul Lava Tube on Jeju: the 1 km open section, the first-Wednesday closure, 4,000 won tickets, and the 7.6 m lava column": ["manjanggul lava tube jeju south korea","jeju lava tube cave interior korea"],
  "Homigot Sunrise Square in Pohang: the Hand of Harmony, the 1908 lighthouse, free 24-hour entry, and the January 1 sunrise": ["homigot sunrise square pohang south korea","homigot hand of harmony pohang korea"],
  "Seodaemun Prison History Hall in Seoul: the winter 5 pm closing, the 3,000 won ticket, Monday closure, and the Dongnimmun Station walk": ["seodaemun prison history hall seoul south korea","seodaemun independence park red brick prison seoul korea"],
  "Jeongwol Daeboreum 2027 in Korea: the February 21 date, bureom nuts, ogokbap rice, and where moon houses burn": ["daeboreum full moon festival korea","korean five grain rice ogokbap nuts table korea"],
  "Yeosu day trip from Seoul: the KTX to Yeosu-Expo Station, the sea cable car fares, and Odongdo": ["yeosu maritime cable car south korea","odongdo island yeosu breakwater south korea"],
  "Damyang day trip: Juknokwon bamboo forest, Gwanbangjerim, the Metasequoia road, and the Gwangju bus": ["damyang juknokwon bamboo forest south korea","damyang metasequoia lined road south korea"],
  "Gwangju 1913 Songjeong Station Market: the KTX arrival, the market hours, and the second and fourth Monday closure": ["gwangju songjeong station market 1913 south korea","gwangju songjeong traditional market food street south korea"],
  "Udo Island from Jeju: the 15-minute ferry from Seongsan or Jongdal, the 17 km loop, and how to rent wheels": ["udo island jeju south korea coast","udo island jeju bicycle ride south korea"],
  "Donggung Palace and Wolji Pond in Gyeongju: the 10 pm closing, the 9:30 last entry, and the night view": ["donggung palace wolji pond gyeongju night south korea","gyeongju wolji pond pavilion reflection south korea"],
  "Seoullo 7017 in Seoul: the free sky garden, its 1970 overpass origin, and the walk toward Namdaemun Market": ["seoullo 7017 sky garden seoul south korea","seoul station overpass walkway garden night south korea"],
  "Seoul Botanic Park in Magok: winter greenhouse hours and two subway approaches": ["seoul botanic park magok lake garden south korea","seoul botanic park magok modern greenhouse south korea"],
  "Seoul Olympic Park on foot: the 40-minute sculpture walk and the full nine sights route": ["seoul olympic park sculpture walk lone tree south korea","seoul olympic park world peace gate south korea"],
  "Eating alone in Korea: which restaurants refuse solo diners and where honbap works": [
    "person eating alone korean restaurant",
    "korean food table seoul restaurant"
  ],
  "Food delivery apps in Korea: why signing up is harder than ordering": [
    "delivery motorbike seoul street korea",
    "korean fried chicken delivery box"
  ],
  "Renting a car in Korea: when it's smart, when it's a waste, and what the rental desk will ask for": [
    "car driving coastal road jeju korea",
    "korea highway road trip car"
  ],
  "Timing cherry blossoms and fall foliage in Korea without hitting peak crowds": [
    "korea autumn foliage red maple",
    "seoul cherry blossom spring korea"
  ],
  "Learning to read Hangul in a weekend — and why romanized signs still confuse you": [
    "korean hangul signs street seoul",
    "hangul letters korean writing"
  ],
  "Hospital vs. clinic vs. pharmacy in Korea: where to actually go when you get sick": [
    "pharmacy korea seoul street sign",
    "hospital building seoul korea"
  ],
  "Cafes as workspaces in Korea: unspoken rules of study cafes, franchise chains, and 'no-laptop' signs": [
    "laptop cafe seoul korea",
    "cozy cafe interior seoul korea"
  ],
  "Doing laundry in Korea: coin laundromats, the dryer problem, and neighborhood dry cleaners": [
    "laundromat washing machines korea",
    "seoul residential alley korea"
  ],
  "The closed-on-Monday trap: how Korean palaces and museums schedule their days off": [
    "gyeongbokgung palace seoul korea",
    "national museum of korea seoul"
  ],
  "Hiking in Korea like a local: subway-accessible peaks, seasonal trail closures, and the gear culture": [
    "bukhansan mountain hiking seoul korea",
    "korea mountain trail hikers autumn"
  ],
  "Where Koreans actually buy everyday stuff: Daiso vs. Olive Young vs. hypermarkets vs. the traditional market": [
    "korean traditional market seoul",
    "myeongdong shopping street seoul korea"
  ],
  "Chuseok in Korea: free palace days, songpyeon, and how to wish someone a happy holiday": [
    "korean songpyeon rice cakes chuseok",
    "seoul palace visitors hanbok autumn"
  ],
  "Jinju Namgang Yudeung lantern festival: when to go and how to get there from Seoul": [
    "jinju lantern festival river korea night",
    "korean lanterns floating river night"
  ],
  "Hailing a taxi in Korea: Kakao T vs. street taxis vs. airport 'deluxe' cabs": [
    "hand holding phone taxi app Seoul",
    "orange Seoul taxi on street korea"
  ],
  "Why Google Maps fails in Korea and how the road-name address system actually works": [
    "phone map app street Seoul korea",
    "korean road name address sign building"
  ],
  "Seoul subway details nobody tells you: exit numbers, transfer walks, express trains, and the last train": [
    "Seoul subway exit number sign stairs",
    "Seoul subway platform train arriving korea"
  ],
  "Short-term vs. long-term housing in Korea: guesthouse, goshiwon, officetel, and the deposit system": [
    "tiny single room korean goshiwon interior",
    "Seoul officetel apartment buildings korea skyline"
  ],
  "Opening a Korean bank account as a foreigner — and why your ARC and phone number come first": [
    "korean bank branch counter teller seoul",
    "mobile banking payment app phone korea"
  ],
  // 관광지 스포트라이트 6개(2026-08-31 추가) — 한국관광공사 Odii 실사진이 우선이지만
  // (tour_odii_image.js), 실패/타임아웃 시 이 검색어가 없으면 이미지가 아예 0장이 되어
  // Threads/Facebook 이미지 우선 정책이 무너진다(2026-09-01 실측 — Odii 타임아웃 +
  // 이 맵에 항목이 없어 Gyeongbokgung Palace 테스트 발행이 이미지 없이 나감).
  'Gyeongbokgung Palace': [
    'gyeongbokgung palace seoul korea guard ceremony', // angle0: 수문장 교대식/한복 무료입장
    'gyeongbokgung palace seoul korea architecture courtyard' // angle1: 1395년 건립/국립민속박물관
  ],
  'Bukchon Hanok Village': [
    'bukchon hanok village seoul korea alley houses', // angle0: 실거주 주택가/조용히 관람
    'bukchon hanok village seoul korea traditional rooftops' // angle1: 경복궁-창덕궁 사이 도보 연결
  ],
  'N Seoul Tower (Namsan)': [
    'n seoul tower namsan korea skyline view', // angle0: 무료 전망대/유료 전망대 비교
    'namsan seoul korea hiking trail cable car' // angle1: 명동에서 도보 등산로
  ],
  'Myeongdong shopping district': [
    'myeongdong seoul korea shopping street cosmetics', // angle0: 화장품/패션 상점가
    'myeongdong seoul korea street food stalls evening' // angle1: 오후 늦게 열리는 길거리 음식
  ],
  'Busan Haeundae Beach & Gamcheon Culture Village': [
    'haeundae beach busan korea coastline', // angle0: 해운대 해변/여름 성수기
    'gamcheon culture village busan korea colorful houses' // angle1: 감천문화마을 계단/골목
  ],
  'Jeju Island': [
    'jeju island korea hallasan mountain landscape', // angle0: 기차 없음/한라산
    'jeju island korea black sand beach coastline' // angle1: 해안 날씨 변화/렌터카
  ],
  'eSIM & mobile data': [
    'traveler scanning qr code smartphone incheon airport', // angle0: 온라인 구매 후 QR 활성화
    'incheon airport sim card wifi rental counter' // angle1: 공항 실물 유심/포켓와이파이 카운터
  ],
  'T-money transit card': [
    'seoul subway commuter tapping transit card gate', // angle0: 탭 인/아웃 교통 이용
    'korean convenience store cashier counter' // angle1: 편의점 결제/충전
  ],
  'Tax refund (Tax Free) shopping': [
    'incheon airport tax refund kiosk counter', // angle0: 공항 환급 키오스크
    'seoul department store checkout register' // angle1: 매장 즉시환급 계산대
  ],
  'Travel advisories & safety notices': [
    'seoul night market crowded street', // angle0: 소매치기 주의 붐비는 시장
    'korea rainy city street umbrella pedestrians' // angle1: 태풍/폭설 등 기상 변수
  ],
  'Airport transfer options': [
    'incheon airport shuttle bus arrival', // angle0: AREX/리무진버스/택시
    'seoul taxi pickup line airport curb' // angle1: 카카오T 라이드헤일링/심야 택시
  ],
  'First-timer etiquette & common mistakes': [
    'korean restaurant floor seating shoes entrance', // angle0: 팁 문화/신발 벗기/좌식
    'korean friends sharing meal table toast drinks' // angle1: 손짓/술 따르기/식사 매너
  ],
  'Currency & card payments': [
    'seoul atm machine street', // angle0: 카드 결제 사회/해외카드 ATM
    'korea currency exchange counter cash' // angle1: 환전소/원화 결제 선택
  ],
  'Emergency numbers & 24hr pharmacies': [
    'korean hospital emergency entrance building', // angle0: 112/119/국제진료소
    'seoul pharmacy neon sign storefront night' // angle1: 심야 약국
  ],
  'Useful travel apps': [
    'tourist smartphone map seoul street navigation', // angle0: 네이버맵/카카오맵/파파고
    'seoul subway commuter phone platform' // angle1: 실시간 도착정보/환승 안내
  ],
  'Convenience store hacks': [
    'korean convenience store interior shelves', // angle0: 24시간 편의점 다기능
    'korean convenience store coffee counter morning' // angle1: 커피/토스트/상비약
  ],
  // 2026-10-13: 봄·겨울로 고정돼 있어 10월 글에 벚꽃 영상이 붙었다 — 발행 시점 계절로 고른다.
  'Seasonal packing & weather tips': SEASON_QUERIES[currentSeason()],
  'Luggage storage & forwarding services': [
    'korea train station luggage lockers', // angle0: 코인로커/짐 보관 카운터
    'seoul traveler rolling suitcase city street' // angle1: 당일 수하물 배송 서비스
  ],
  // scripts/verify-topic-media-alignment.js가 2026-09-02 실측으로 잡아낸 누락 —
  // 이 주제는 추가된 이후로 계속 이미지 검색어가 없어 이미지 없이(또는 고정
  // 대표 이미지로만) 발행되고 있었다.
  'KTX vs. SRT vs. intercity bus for long-distance travel': [
    'ktx srt high speed train seoul station korea', // angle0: KTX/SRT 역 비교
    'korea intercity express bus terminal' // angle1: 시외/고속버스
  ],
  // 2026-09-11 추가 8개 주제(사용자 요청: "매일 블로그 글이 중복없이 올라가도록") —
  // 위와 동일한 규칙: 배열 순서가 korea_travel.js 해당 주제 content 배열과 1:1 대응.
  'Insadong traditional culture street': [
    'insadong seoul korea traditional tea house alley', // angle0: 전통찻집/한지공예
    'insadong seoul korea pedestrian street craft shops' // angle1: 일요일 차없는거리/쌈지길
  ],
  'Everland vs. Lotte World theme parks': [
    'everland theme park korea rides', // angle0: 에버랜드 야외 놀이공원
    'lotte world seoul korea indoor amusement park' // angle1: 롯데월드 지하철 접근성
  ],
  'Hongdae nightlife and youth culture district': [
    'hongdae seoul korea street performance night', // angle0: 홍대 버스킹/놀이터
    'hongdae seoul korea nightlife bars clubs street' // angle1: 클럽/바 거리
  ],
  'Nami Island and Petite France day trip': [
    'nami island korea tree lined path ferry', // angle0: 남이섬 나무길/페리
    'petite france gapyeong korea colorful village' // angle1: 프티프랑스
  ],
  'Suwon Hwaseong Fortress': [
    'suwon hwaseong fortress korea wall walk', // angle0: 성곽 걷기
    'suwon hwaseong haenggung palace korea' // angle1: 화성행궁
  ],
  'Domestic flights vs. KTX for Jeju and long-distance trips': [
    'gimpo airport korea domestic terminal', // angle0: 김포-제주 국내선
    'ktx train platform seoul station korea' // angle1: KTX vs 항공 비교
  ],
  'Seoul attraction pass comparison': [
    'seoul palace ticket entrance korea tourist', // angle0: 패스 활용 계산
    'seoul tourist attraction pass scan korea' // angle1: 패스 스캔/활성화
  ],
  'Korean public holidays that disrupt travel plans': [
    'seoul highway traffic holiday korea', // angle0: 추석/설날 교통 정체
    'korean traditional market closed holiday' // angle1: 명절 휴업 상점
  ],
  // scripts/verify-topic-media-alignment.js가 2026-09-11 재점검에서 발견한 기존 누락 —
  // 이 4개 주제는 추가된 이후로 계속 이미지 검색어가 없어 이미지 없이(또는 Odii
  // 폴백에만 의존해) 발행되고 있었다.
  'Namdaemun Market': [
    'namdaemun market seoul korea traditional stalls', // angle0: 남대문시장 도매 상가
    'namdaemun market seoul korea street food stalls' // angle1: 길거리 음식/면세
  ],
  'Trash and recycling rules for residents': [
    'korea apartment trash bag official designated', // angle0: 종량제 봉투
    'korea recycling sorting bins apartment building' // angle1: 재활용 분리수거
  ],
  'DMZ and JSA tours': [
    'dmz korea observatory tour third tunnel', // angle0: DMZ 관측소/제3땅굴
    'jsa panmunjom korea joint security area' // angle1: JSA 판문점
  ],
  'Jjimjilbang etiquette': [
    'jjimjilbang korea sauna lounge common area', // angle0: 공용 라운지/사우나
    'jjimjilbang korea locker room check-in counter' // angle1: 체크인/로커
  ],
  'Bus travel inside Korean cities: color codes, tag-off transfers, and why you must flag the bus': [
    'seoul city bus street korea',
    'korea bus stop passengers boarding'
  ],
  'Reserving restaurants and joining waitlists in Korea: Catch Table, Naver booking, and the Tabling tablet': [
    'korea restaurant tablet waitlist counter',
    'seoul restaurant interior dining reservation'
  ],
  'Day-tripping from Seoul by regular train: Mugunghwa, ITX-Saemaeul, and the Gyeongui-Jungang line': [
    'korea train platform station',
    'korean intercity train interior seats'
  ],
  // 2026-10-02에 여기 있던 5개 항목("DMZ/JSA tours" 등)은 사실 철자 변형이 아니라
  // data/topic_bank.json에 내용까지 겹치는 진짜 중복 주제였다(2026-10-08 재확인 —
  // 블로그에 각각 별도 글로 중복 발행까지 된 상태였음). topic_bank.json에서 그
  // 중복 주제 자체를 제거했으므로 여기 검색어 항목도 함께 제거한다. 재발 방지는
  // scripts/generate-topics.js의 근접중복 검사 + scripts/verify-no-duplicate-topics.js.
  // 2026-10-16 실측: 아래 신규 주제들은 이 표에 검색어가 없어서 fetchTopicImages가
  // 주제 제목 원문으로 검색했고("south korea Noraebang etiquette korea"), Pexels가
  // "한국은 맞는데 주제랑 무관"한 사진(국기, 거리, 호텔 외관)만 돌려줘 media_guard
  // 검증에서 전부 탈락 → 인스타그램 발행이 매번 막혔다. 구체적인 장면 검색어를 주면 된다.
  'Tipping in Korea: why you shouldn\'t and what to do instead': [
    'korean restaurant card payment terminal counter',
    'seoul restaurant table bill payment'
  ],
  'Noraebang etiquette: how Korean karaoke actually works for first-timers': [
    'korean karaoke room noraebang interior microphone',
    'karaoke room tambourine seoul korea'
  ],
  'Unmanned kiosk ordering in Korea: why humans are disappearing from the counter': [
    'self order kiosk restaurant korea screen',
    'digital ordering kiosk seoul fast food'
  ],
  'Mobile payments in Korea: Kakao Pay, Naver Pay, and why Apple Pay doesn’t work': [
    'smartphone qr code payment seoul street',
    'mobile phone payment store korea'
  ],
  'Public bathhouse culture in Korea beyond the jjimjilbang: the mogyoktang rules': [
    'korean bathhouse sauna interior tile',
    'korea spa sauna hot tub room'
  ],
  "Korean winter street food: bungeoppang, hotteok, and where the stalls went": [
    'korean bungeoppang fish shaped pastry street stall',
    'korea winter street food hotteok vendor'
  ],
  "Skiing near Seoul without a car: Konjiam, Elysian Gangchon, and shuttle buses": [
    'ski resort slopes korea gyeonggi winter',
    'korea ski resort snowboard lift gangwon'
  ],
  "New Year's Eve in Korea: the Bosingak bell, late subways, and first-sunrise spots": [
    'bosingak bell pavilion jongno seoul night',
    'korea new year sunrise east sea coast jeongdongjin'
  ],
  "Shipping souvenirs home from a Korean post office: EMS, small packets, and sea mail": [
    'korea post office parcel boxes counter',
    'seoul post office building korea post sign'
  ],
  "Gwangjang Market: what to eat, when stalls close, and how to avoid overpaying": [
    'gwangjang market food alley seoul',
    'bindaetteok mung bean pancake korean market'
  ],
  "Changdeokgung Secret Garden: how the timed Huwon tickets actually work": [
    'changdeokgung secret garden huwon pavilion pond',
    'changdeokgung palace seoul autumn garden'
  ],
  "Hwacheon Sancheoneo Ice Festival: ice fishing for trout, dates, and getting there from Seoul": [
    'hwacheon ice fishing festival korea',
    'sancheoneo trout grilled korea festival'
  ],
  "Christmas in Korea: a couples' holiday, light displays, and what stays open on December 25": [
    'christmas couple seoul street lights korea',
    'myeongdong christmas lights department store seoul'
  ],
  "Gyeongju from Seoul: the KTX, the bus to Bulguksa, and which tombs to see first": [
    'gyeongju korea bulguksa temple',
    'gyeongju korea daereungwon royal tombs'
  ],
  "Ttareungyi, Seoul's public bike: buying a pass as a visitor and riding the Han River paths": [
    'seoul public bike ttareungyi docking station',
    'han river seoul cycling path bicycle'
  ],
  "Seoul Winter Festival 2026: Cheonggyecheon lanterns, the Gwanghwamun market, and the Seoul Plaza ice rink": [
    'Seoul Cheonggyecheon lantern festival night',
    'Seoul Plaza ice skating rink city hall winter'
  ],
  "Jeonju Hanok Village from Seoul: KTX vs express bus, the station-to-village bus, and day trip vs hanok stay": [
    'jeonju korea hanok village rooftops',
    'jeonju korea gyeonggijeon shrine'
  ],
  "Templestay in Korea: booking on templestay.com, day vs overnight programs, and 108 bows at Seoul temples": [
    'Jogyesa temple Seoul lotus lanterns',
    'Korean Buddhist temple monk bowing korea'
  ],
  "Seoul City Wall (Hanyangdoseong): the six trail sections, Naksan at night, Baegak rules, and the free wall museum": [
    'Naksan Park Seoul city wall night view',
    'Seoul fortress wall Bugaksan mountain trail korea'
  ],
  "Korean drinking etiquette: soju pouring rules, pojangmacha tents, and year-end hoesik nights": [
    'korean soju pouring two hands seoul',
    'seoul pojangmacha tent street food night korea'
  ],
  "National Museum of Korea: free entry, the galleries to see first, and the Room of Quiet Contemplation": [
    'National Museum of Korea Seoul building',
    'pensive bodhisattva statue National Museum of Korea'
  ],
  "Andong Hahoe Village from Seoul: the KTX-Eum, the bus to the village, and the mask dance schedule": [
    'Hahoe Folk Village Andong Korea thatched houses river bend',
    'Hahoe mask dance Andong Korea talnori performance'
  ],
  "Korean BBQ restaurants: two-portion minimums, who does the grilling, ssam wraps, and the fried rice finish": [
    'Korean BBQ samgyeopsal pork belly grill Seoul restaurant',
    'Korean BBQ ssam lettuce wrap grill Korea restaurant'
  ],
  "Seoraksan National Park from Seoul: the express bus to Sokcho, the cable car, Ulsanbawi, and winter trail rules": [
    'Seoraksan cable car Ulsanbawi rock Korea',
    'Seoraksan winter snow trail Korea'
  ],
  "Seongsu-dong and Seoul Forest: which station to use, how pop-up stores work, and the old factory cafes": [
    'Seoul Forest park Korea Seoul trees',
    'Seongsu-dong red brick cafe Seoul Korea'
  ],
  "Incheon Chinatown day trip: Line 1 to Incheon Station, jjajangmyeon's birthplace, and Songwol-dong Fairy Tale Village": [
    'Incheon Chinatown gate Korea',
    'Songwol-dong fairy tale village Incheon Korea'
  ],
  "Lotte World Tower Seoul Sky: ticket types, timing the sunset, the glass floor, and Seokchon Lake below": [
    'Lotte World Tower Seoul Korea skyscraper',
    'Seokchon Lake Lotte World Tower Seoul Korea'
  ],
  "Seollal 2027 in Korea: holiday dates, what closes, free palace days, and how to say Happy New Year": [
    'Seollal tteokguk hanbok New Year Korea',
    'Gyeongbokgung Palace winter Seollal Korea'
  ],
  "Gangneung day trip from Seoul: the KTX from Seoul Station, Anmok coffee street, Gyeongpo beach, and Ojukheon": [
    'Gangneung Station KTX train Korea',
    'Anmok Beach coffee street Gangneung Korea'
  ],
  "Jagalchi Fish Market and Gukje Market in Busan: ordering raw fish upstairs, BIFF Square snacks, and the Nampo-dong walk": [
    'Jagalchi Fish Market Busan Korea',
    'Gukje Market Nampo-dong Busan Korea'
  ],
  "Dongdaemun Design Plaza and the night fashion malls: which exit, free vs paid exhibitions, and wholesale vs retail hours": [
    'Dongdaemun Design Plaza DDP Seoul Korea',
    'Dongdaemun fashion mall night Seoul Korea'
  ],
  "K-ETA and the e-Arrival Card: what to submit before landing, and what the 2026 waiver means for 2027 trips": [
    'Incheon Airport immigration Korea arrival',
    'Incheon Airport terminal Korea travelers'
  ],
  "Hallasan summit hike: reserving Seongpanak or Gwaneumsa, winter cut-off times, and the trails that need no booking": [
    'Hallasan mountain Jeju Korea hiking trail',
    'Baengnokdam crater lake Hallasan Jeju Korea snow'
  ],
  "Han River picnics in Seoul: ramyeon machines, delivery zones, tent hours, and where the trash goes": [
    'Han River park Seoul Korea picnic',
    'Yeouido Hangang Park Seoul Korea'
  ],
  "Jeju winter tangerine picking: season dates, how farms measure your haul, and which varieties to expect": [
    'Jeju tangerine orchard Korea winter',
    'Hallabong tangerine Jeju Korea fruit'
  ],
  "Garden of Morning Calm light festival: season dates, the Cheongpyeong bus, and why the last bus leaves before closing": [
    'Garden of Morning Calm lights festival Gapyeong Korea winter',
    'Korea winter light garden night illumination hillside'
  ],
  "Starfield Library at COEX Mall: free entry, which subway exit, and how to pair it with Bongeunsa Temple": [
    'Starfield Library COEX Seoul bookshelves atrium',
    'Bongeunsa Temple Gangnam Seoul skyscrapers'
  ],
  "Ikseon-dong hanok alley: Jongno 3-ga exits, cafe hours, and when the lanes empty out": [
    'Ikseon-dong hanok alley Seoul cafes lanterns',
    'Jongno Seoul traditional hanok roofs alley'
  ],
  "Wearing a hanbok to the royal palaces: which five palaces waive admission, rental time limits, and what to wear underneath": [
    'hanbok Gyeongbokgung Palace Seoul visitors traditional dress',
    'hanbok rental shop Seoul traditional costume'
  ],
  "War Memorial of Korea: free entry, Monday closure, the Korean War Room, and the outdoor tank yard near Samgakji": [
    'War Memorial of Korea Yongsan Seoul museum building',
    'War Memorial of Korea outdoor tanks aircraft exhibition Seoul'
  ],
  "Chuncheon day trip from Seoul: the ITX-Cheongchun, the Soyanggang Skywalk, dakgalbi alley, and choosing the right station": [
    'Soyanggang Skywalk Chuncheon Korea glass floor lake',
    'Chuncheon dakgalbi street Korea iron griddle chicken'
  ],
  "Busan Blueline Park: Beach Train vs Sky Capsule fares, which stations to pair, booking windows, and the locker rules": [
    'Haeundae Blueline Park Busan Beach Train coast Korea',
    'Busan Sky Capsule Cheongsapo Mipo Haeundae coastline'
  ],
  "Taebaeksan Snow Festival 2027: free entry, January 31 to February 8 dates, the bus from Dong Seoul, and what to wear": [
    'Taebaeksan Snow Festival Korea snow sculptures Taebaek',
    'Taebaeksan National Park winter snow Korea mountain'
  ],
  "Jongmyo Shrine in Seoul: timed English tours, the 1,000 won ticket, self-guided days, and the Tuesday closure": [
    'Jongmyo Shrine Seoul Korea royal ancestral shrine',
    'Jongmyo Jeongjeon hall courtyard Seoul Joseon UNESCO'
  ],
  "Pyeongchang Trout Festival 2027: January 1 to 31 dates, tent fishing, bare-hand catching, and getting to Jinbu": [
    'Pyeongchang Trout Festival Korea ice fishing Odaecheon',
    'Pyeongchang Jinbu winter festival frozen river Gangwon'
  ],
  "Daegu day trip from Seoul: the KTX, Seomun Market night stalls, Cheongna Hill, and Dongseong-ro": [
    'Daegu Seomun Market Korea traditional market food',
    'Daegu Dongseong-ro Gyesan Cathedral Cheongna Hill Korea'
  ],
  "Sokcho Abai Village: the hand-pulled gaetbae ferry, ojingeo sundae, and the Jungang fish market walk": [
    'Sokcho Abai Village gaetbae ferry Korea',
    'Sokcho Jungang tourist fish market Gangwon Korea'
  ],
  "Incheon Airport transit tour: layover rules, the registration desk, and what a free tour covers": [
    'Incheon International Airport terminal Korea departures hall',
    'Seoul Gyeongbokgung Palace Korea tourists day trip layover'
  ],
  "Noryangjin Fish Market in Seoul: Line 1 vs Line 9 exits, buying downstairs, and the upstairs cooking fees": [
    'Noryangjin Fish Market Seoul seafood stalls Korea',
    'Noryangjin fisheries market Korea fresh fish tanks'
  ],
  "Suncheon Bay Wetland and National Garden from Seoul: opening hours, the 10,000 won tickets, and the evening discount": [
    'Suncheon Bay wetland reeds Korea Suncheonman',
    'Suncheonman National Garden Suncheon Korea garden'
  ],
  "Seonamsa Temple in Suncheon: the Seungseongyo stone bridge, the forest path, and what the World Heritage listing means": [
    'Seonamsa Temple Suncheon Korea stone bridge',
    'Seonamsa temple forest path Suncheon Jogyesan Korea'
  ],
  "Haedong Yonggungsa in Busan: the early opening hours, the 108 stairs, and which bus gets you to the sea temple": [
    'Haedong Yonggungsa seaside temple Busan Korea',
    'Haedong Yonggungsa Gijang Busan temple stairs ocean Korea'
  ],
  "Gwangmyeong Cave near Seoul: the Monday closure, ticket prices, the cool 12 degree temperature, and the bus from the station": [
    'Gwangmyeong Cave Korea underground tunnel lights',
    'Gwangmyeong Cave Gyeonggi Korea cave entrance'
  ],
  "Namhansanseong fortress from Seoul: Line 8 to Sanseong Station, bus 9, the five hiking courses, and the 1636 winter siege": [
    'Namhansanseong fortress wall Gwangju Gyeonggi Korea',
    'Namhansanseong Sueojangdae fortress gate Korea hike'
  ],
  "Seongsan Ilchulbong on Jeju: the winter 6 am opening, the 182 meter climb, ticket price, and New Year sunrise planning": [
    'Seongsan Ilchulbong sunrise peak Jeju Korea',
    'Seongsan Ilchulbong tuff cone Jeju stairs summit crater'
  ],
  "Ganghwa Island day trip from Seoul: Bus 3000 from Sinchon, the Bugeun-ri dolmen, the old town, and the Peace Observatory": [
    'Ganghwa Island Korea dolmen Bugeun-ri',
    'Ganghwa Island Korea old town Anglican church hanok'
  ]  ,
  "Deoksugung Palace in Seoul: the 9 pm closing, the guard ceremony times, the rank stones, and the Seokjojeon English tours": [
    'Deoksugung Palace Seoul Korea stone hall Seokjojeon',
    'Deoksugung Palace Junghwajeon throne hall Seoul Korea courtyard'
  ]  ,
  "Dumulmeori and Semiwon in Yangpyeong: Yangsu Station Exit 1, the free riverside, and the garden fees that sources disagree on": [
    'Dumulmeori Yangpyeong Korea river willow',
    'Semiwon Yangpyeong Korea lotus garden pond'
  ]  ,
  "Korean Folk Village in Yongin: the bus from Gangnam, why hours and prices disagree, and how to check before you go": [
    'Korean Folk Village Yongin Korea thatched hanok',
    'Korean Folk Village Yongin Korea traditional village street'
  ],
  "Camellia Hill on Jeju: the Nov-Feb hours, ticket tiers by age, why guides disagree on prices, and timing your visit before dusk": [
    'Camellia Hill Jeju Korea red camellia flowers',
    'Camellia Hill Jeju Korea botanical garden path winter'
  ],
  "Daejeon day trip from Seoul: the 50-minute KTX, the Seongsimdang bakery lines, and the free Yuseong hot spring foot spa": [
    'Daejeon Korea Seongsimdang bakery bread',
    'Daejeon Korea Yuseong hot spring foot bath'
  ],
  "Heyri Art Village and Paju Book City from Seoul: bus 2200 from Hapjeong, Monday closures, and how to plan the day": [
    'Heyri Art Village Paju Korea gallery building',
    'Paju Book City Korea library bookstore'
  ],
  "Gongju day trip from Seoul: Gongsanseong Fortress, the Muryeong royal tomb area, and why winter closing time is 5 pm": [
    'Gongsanseong Fortress Gongju Korea stone wall',
    'Gongju Songsan-ri royal tombs Korea burial mounds'
  ],
  "National Folk Museum of Korea in Seoul: free entry, the 5 pm winter closing, Tuesday opening, and the Anguk Station walk": ["national folk museum of korea seoul south korea","korean traditional folk museum exhibition seoul korea"],
  "Namsangol Hanok Village in Seoul: free entry, the Monday closure, the 24-hour garden, and the Chungmuro Station Exit 4 walk": ["namsangol hanok village seoul south korea","namsangol hanok garden pavilion seoul korea"],
  "Woljeongsa Temple and its fir forest path in Pyeongchang: free entry, the 1 km walk, the Goblin scenes, and the Jinbu Station route": ["woljeongsa temple fir forest pyeongchang south korea","odaesan woljeongsa fir forest trail winter korea"],
  "Cheonggyecheon stream walk in Seoul: the 5.84 km route, winter lights, rain closures, and which stations to use": ["cheonggyecheon stream seoul south korea","cheonggyecheon lantern festival night seoul korea"]
};

// 검색어에 한국 신호가 있어도 결과 자체는 다른 나라 사진일 수 있어, Pexels가 제공하는
// 사진 설명(alt)에 한국 관련 단어가 있는지 한 번 더 확인합니다.
const KOREA_SIGNAL = /korea|korean|seoul|incheon|busan|hanok|k-pop/i;

// 실제 원본 해상도가 이 값보다 낮으면(저화질 소스) 건너뛰고 다음 후보를 봅니다.
// 2026-10-13 사용자 결정(2번): 한 단계 낮춤 — SNS는 1080px로 표시되므로 눈에 띄는 차이 없음. 이보다 더 낮추지 말 것.
const MIN_ORIGINAL_WIDTH = 2000;

/**
 * 주제에 맞는 실제 고화질 "한국" 사진 한 장을 Pexels에서 검색해 URL을 반환합니다.
 * PEXELS_API_KEY가 없거나 한국임이 확인되는 결과가 없으면 null을 반환합니다
 * (호출부에서 폴백 처리 — 외국 느낌 사진을 억지로 쓰느니 이미지 없이 텍스트만 발행).
 *
 * - seed로 검색어 변형(TOPIC_QUERIES 배열 중 하나)을 골라, 같은 주제라도 매번
 *   다른 구도/피사체의 사진을 시도합니다.
 * - 검색어 자체에 이미 korea/seoul 등을 넣어두지만, API 호출 시 " south korea"를
 *   한 번 더 강제로 붙여 이중으로 한국 관련 결과를 유도합니다.
 * - Pexels가 제공하는 사진 설명(alt)에 KOREA_SIGNAL(korea/seoul/incheon 등)이
 *   있는 사진만 1차로 채택합니다 — 검색어에 korea를 넣어도 실제로는 다른 나라
 *   사진이 섞여 나올 수 있기 때문입니다. 여러 페이지를 다 뒤져도 못 찾으면
 *   이미지 없이 발행하도록 null을 반환합니다(외국 사진을 쓰지 않기 위함).
 * - 가로(landscape) 사진만 사용합니다 — 피드에서 세로 사진보다 잘리지 않고
 *   임팩트 있게 노출됩니다.
 * - photo.width(원본 해상도)가 MIN_ORIGINAL_WIDTH 미만이면 저화질로 보고 건너뜁니다.
 * - src.large2x(최대 약 1880px)를 사용해 SNS 피드의 고DPI 화면에서도 선명하게 보이도록 합니다.
 * - recentUrls에 최근 사용한 이미지 URL 목록을 넘기면, 그 목록에 없는 사진이 나올 때까지
 *   검색 결과 페이지를 바꿔가며 재시도합니다.
 */
// 한 번에 더 많이(6장 -> 15장) 받아와야 실제로 뒤져볼 수 있는 후보 풀이 커집니다 —
// 아래 findKoreaPhoto의 페이지 수 확대와 함께, 사진 반복 문제의 근본 원인(주제당
// 검색어 1~2개가 뒤질 수 있는 후보 자체가 30장뿐이라 금방 바닥남)을 해결합니다.
const PAGE_SIZE = 15;
// 2026-12-15: 같은 검색어·페이지는 7일간 캐시 재사용(lib/ingestion/pexels_cache.js 설명 참고).
// 채택 판정은 아래 findKoreaPhoto가 매번 똑같이 다시 한다.
const searchPexels = async (apiKey, query, page) => {
  const cached = getCached('photo', query, page);
  if (cached) return cached;
  const res = await axios.get(PEXELS_SEARCH_URL, {
    headers: { Authorization: apiKey },
    params: { query, per_page: PAGE_SIZE, page, orientation: 'landscape' },
    timeout: 10000
  });
  const photos = res.data?.photos || [];
  setCached('photo', query, page, photos);
  return photos;
};

/**
 * 임의의 검색어로 "한국임이 확인되는" 고화질 사진을 찾습니다. fetchTopicImage와
 * patch-queue-image.js(수동 교체 스크립트)가 동일한 안전장치를 쓰도록 공용으로 뺐습니다.
 */
// 페이지 수(8) x PAGE_SIZE(15) = 최대 120장까지 뒤져봅니다 — 기존 30장으로는
// 주제 하나에 검색어가 1~2개뿐이라 진짜 후보 풀이 금방 바닥나서(2026-08-29 사용자가
// "자꾸 중복된 사진이 올라온다"고 반복 지적) MAX_RECENT_IMAGES를 아무리 늘려도
// 근본적으로 새 사진이 없었습니다. 검색당 뒤지는 후보 자체를 4배로 늘려 해결합니다.
const MAX_PAGES = 8;

// 2026-08-29: 영상 검색과 같은 이유로 "south korea"를 검색어 맨 앞으로 옮깁니다 —
// Pexels 관련도 순위에서 뒤에 붙은 단어보다 앞에 오는 단어의 신호가 더 강하게 반영됩니다
// (사용자 요청: "관광API=키워드만, 무료이미지=korea+키워드" 공식으로 통일).
const findKoreaPhoto = async (apiKey, rawQuery, recentUrls = [], excludePhotographers = [], onPick, acceptPhoto) => {
  const query = `south korea ${rawQuery}`;
  if (isExhausted('pexels')) return null;

  try {
    // 1차: 사진 설명(alt)에 한국 신호가 명확히 있는 것만 채택 (가장 안전)
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const photos = await searchPexels(apiKey, query, page);
      if (!photos.length) break;
      for (const photo of photos) {
        if (photo.width < MIN_ORIGINAL_WIDTH) continue;
        if (acceptPhoto && !acceptPhoto(photo)) continue;
        if (isUsed(recentUrls, photo.src.large2x)) continue;
        // 같은 작가가 같은 자리에서 찍은 연속 컷(burst)은 ID만 다를 뿐 사람 눈엔 같은 사진이다
        // — 이 주제에 이미 쓴 작가면 건너뛴다(topic_rotation.js 주석 참고).
        if (excludePhotographers.includes(photo.photographer)) continue;
        if (!KOREA_SIGNAL.test(photo.alt || '') && !KOREA_SIGNAL.test(photo.url || '')) continue;
        if (OTHER_COUNTRY.test(`${photo.alt || ''} ${pexelsSlug(photo.url)}`)) continue;
        log.ok(`Pexels 한국 확인 이미지 확보: "${query}" (page ${page}, ${photo.width}px, alt="${photo.alt}") -> ${photo.url}`);
        if (onPick) onPick(photo);
        return photo.src.large2x;
      }
    }

    // 2026-09-13 사용자 지적: "다른 플랫폼 이미지는 한국이 아닌 다른 사진도 올라온다"
    // — 예전엔 여기서 alt에 한국 신호가 없어도 "관련성만으로" 채택하는 완화된 재시도가
    // 있었는데, 이게 바로 외국 사진이 새어 들어오는 통로였다. 이 파일 상단 주석과
    // 함수 설명 자체가 "한국임이 확인 안 되면 이미지 없이 발행"이라고 명시하고 있었는데
    // 코드는 정반대로 동작하고 있었다 — 완화 재시도를 완전히 제거하고, 한국 신호가
    // 확인된 사진만 채택한다. 못 찾으면 null을 반환해 호출부(resolveImages)가 Pixabay ->
    // 고정 대표 이미지 순으로 폴백하게 한다.
  } catch (err) {
    notePexelsQuota(err);
    log.err(`Pexels 이미지 검색 실패: ${err.response?.data?.error || err.message}`);
    return null;
  }

  log.warn(`"${query}"로 이미지를 전혀 찾지 못해 이미지 없이 진행합니다.`);
  return null;
};

// 검색어가 등록 안 된 새 주제도 이미지 0장이 되지 않도록 주제명 앞부분으로 대체한다
// (2026-09-24 실측: 검색어 없는 11개 주제가 전부 이미지 0장 → 스레드/페북/핀터레스트 등록 누락).
const topicQueries = (topic) => TOPIC_QUERIES[topic] || [`${topic.split(/[:—(]/)[0].trim()} korea`];

const fetchTopicImage = async (topic, recentUrls = [], seed = 0) => {
  const apiKey = process.env.PEXELS_API_KEY;
  const variants = topicQueries(topic);

  if (!apiKey) {
    log.warn(`PEXELS_API_KEY가 없어 이미지 검색을 건너뜁니다.`);
    return null;
  }

  const baseQuery = variants[seed % variants.length];
  const excludePhotographers = getTopicPhotographers(topic);
  return findKoreaPhoto(apiKey, baseQuery, recentUrls, excludePhotographers,
    (photo) => recordTopicPhotographer(topic, photo.photographer));
};

/**
 * Threads 캐로셀용으로 한 주제의 서로 다른 검색어 조합에서 최대 count장의
 * 한국 확인 이미지를 가져옵니다. 벤치마킹한 고성과 Threads 게시물들의 공통점 —
 * "1장에 정보를 다 담지 않고 2장째로 넘기게 만드는 구조" — 을 반영해, 첫 장은
 * seed로 고른 각도(훅), 다음 장은 같은 주제의 다른 각도(디테일/결론)로 채웁니다.
 * 확인된 이미지가 count장 미만이면 있는 만큼만 반환합니다(1장이면 캐로셀 대신
 * 단일 이미지로, 0장이면 텍스트만 발행하도록 호출부에서 처리).
 */
const fetchTopicImages = async (topic, recentUrls = [], seed = 0, count = 2, acceptPhoto) => {
  const apiKey = process.env.PEXELS_API_KEY;
  const variants = topicQueries(topic);

  if (!apiKey) {
    log.warn(`PEXELS_API_KEY가 없어 이미지 검색을 건너뜁니다.`);
    return [];
  }

  const images = [];
  const used = [...recentUrls];
  // 이 호출 안에서 여러 장을 뽑을 때도(카드뉴스 등) 방금 고른 작가를 즉시 반영한다 —
  // 아니면 같은 호출 안에서 같은 작가의 burst 컷 두 장이 한 게시물에 같이 들어갈 수 있다.
  const excludePhotographers = getTopicPhotographers(topic);
  for (let i = 0; i < count; i += 1) {
    const query = variants[(seed + i) % variants.length];
    const url = await findKoreaPhoto(apiKey, query, used, excludePhotographers, (photo) => {
      recordTopicPhotographer(topic, photo.photographer);
      if (!excludePhotographers.includes(photo.photographer)) excludePhotographers.push(photo.photographer);
    }, acceptPhoto);
    if (url) {
      images.push(url);
      used.push(url); // 같은 게시글 안에서 두 장이 겹치지 않도록
    }
  }
  return images;
};

module.exports = { fetchTopicImage, fetchTopicImages, findKoreaPhoto, TOPIC_QUERIES, topicQueries };
