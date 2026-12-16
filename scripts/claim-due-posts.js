#!/usr/bin/env node
require('dotenv').config();
const log = require('../lib/logger');
const { claimDuePosts } = require('../lib/scheduler/run');


// One manual recovery batch. The normal publisher still verifies each live
// article, video storyboard, cover, cooldown and confirmed platform receipt.
if (process.env.GITHUB_EVENT_NAME === 'workflow_dispatch' && Date.now() < Date.parse('2026-12-17T00:00:00Z')) {
  const { loadQueue, saveQueue } = require('../lib/scheduler/queue');
  const { recentTopicsFor, inventory, TARGETS } = require('../lib/scheduler/platform_topic_history');
  const { getBlogLinkForTopic, withUtm } = require('../lib/ingestion/topic_blog_links');
  const holds = require('../data/editorial_holds.json');
  const queue = loadQueue();
  const candidates = [
  {
    "platform": "instagram",
    "source": "7f49db08-30ec-450a-a597-dcd4bd23c7b0",
    "caption": "Spotting a blue bus in Seoul? Blue routes connect different parts of the city. Check the route number and direction before you board. Save our Seoul bus guide through the link in bio.\n\n🇯🇵 ソウルの青いバスは市内の主要エリアを結びます。乗る前に番号と行き先を確認しましょう。\n\n🇨🇳 首尔的蓝色公交车连接市内主要区域。上车前先看线路编号和方向。\n\n🇹🇼 首爾的藍色巴士連接市內主要地區。上車前先確認路線編號和方向。"
  },
  {
    "platform": "facebook",
    "source": "fae1c96f-bff9-4b1b-be19-27a00ac64931",
    "caption": "Walking through Insadong in Seoul? Look beyond the main shopping street and follow a side alley to see smaller shops and galleries. Save this walk for your next visit.\n\n🇯🇵 仁寺洞では大通りから路地に入ると、小さな店やギャラリーに出会えます。\n\n🇨🇳 逛仁寺洞时，拐进小巷看看小店和画廊。\n\n🇹🇼 逛仁寺洞時，不妨走進小巷看看小店和畫廊。"
  },
  {
    "platform": "instagram",
    "source": "94365da7-3796-47cb-922b-635d1139ceb9",
    "caption": "At a Korean coin laundry, check the capacity printed on the washer before you load it. Look for a separate dryer and check whether detergent is included. Our laundry guide is in the link in bio.\n\n🇯🇵 洗濯機の容量と乾燥機の場所、洗剤が含まれるかを確認しましょう。\n\n🇨🇳 洗衣前先确认洗衣机容量、烘干机位置和是否含洗涤剂。\n\n🇹🇼 洗衣前先確認洗衣機容量、乾衣機位置和是否包含洗衣劑。"
  },
  {
    "platform": "facebook",
    "source": "97e08ce3-0919-42c8-8e4d-8dc7c45a400b",
    "caption": "A local train can take you beyond Seoul. For Chuncheon, check the destination on the Gyeongchun Line platform and distinguish local trains from the separately ticketed ITX-Cheongchun.\n\n🇯🇵 春川へは京春線の行き先を確認。ITX青春は別の乗車券が必要です。\n\n🇨🇳 前往春川请确认京春线列车终点，ITX青春列车需要另购票。\n\n🇹🇼 前往春川請確認京春線列車終點，ITX青春列車需要另購票。"
  }
];
  const added = new Set();
  for (const {platform,source,caption} of candidates) {
    if (added.has(platform) || inventory(platform,queue).coverage >= TARGETS[platform]) continue;
    const src = queue.find(row => row.id === source);
    if (!src?.approved || !src.qualityGate?.pass || src.status !== 'published' || !src.sourceVideoUrl ||
        !src.videoUrl?.startsWith('https://landinkorea.com/sns-media/videos/') ||
        holds.posts[source] || holds.videos[src.videoUrl] ||
        recentTopicsFor(platform,{queue}).has(src.topic) ||
        queue.some(r => r.videoUrl === src.videoUrl && (r.platforms.includes(platform) ||
          Object.values(r.results || {}).some(v => v?.rejectedCut === src.videoUrl)))) continue;
    const guide = getBlogLinkForTopic(src.topic);
    const music = src.text.match(/🎵.*/)?.[0];
    if (!music || !guide.startsWith('https://landinkorea.com/posts/')) continue;
    const now = new Date().toISOString();
    queue.push({
      id:require('crypto').randomUUID(), recoverySource:source, platforms:[platform],
      topic:src.topic, text:caption+'\n\n🎬 Video source: '+src.videoAttribution+'\n'+music,
      blogUrl:withUtm(guide, platform), ...(platform === 'facebook' ? {linkVariant:'body'} : {}),
      videoUrl:src.videoUrl, sourceVideoUrl:src.sourceVideoUrl, videoAttribution:src.videoAttribution,
      status:'pending', results:{}, approved:true, createdAt:now, scheduledAt:now
    });
    added.add(platform);
  }
  if (added.size) saveQueue(queue);
}

const claimed = claimDuePosts();
log.ok(claimed ? '예약 발행 대상을 claim 처리했습니다 (변경사항 있음).' : 'claim할 예약 게시글이 없습니다.');
process.exit(0);
