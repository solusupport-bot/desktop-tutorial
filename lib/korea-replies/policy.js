'use strict';
const {createHash} = require('node:crypto');
const hash = value => createHash('sha256').update(value).digest('hex');
const langs = ['zh-TW','zh-CN','ja','en'];
const labels = ['自動回覆','自动回复','自動返信','automated reply'];
// Only reviewed, narrow questions. Public search results never enter draft().
const topics = [
  {
    slug:'korea-gyeongbokgung-palace',
    words:['景福宮','景福宫','景福宮 ソウル','Gyeongbokgung'],
    name:/景福[宮宫]|gyeongbokgung|경복궁/i,
    intent:/休[館馆宮宫園园日み]|定休|火曜|星期二|週二|周二|禮拜二|[闭閉]館|[闭閉]馆|\btues(?:day)?s?\b|closed (?:on |each |every )?(?:which|what) day|what day .{0,20}closed/i,
    answer:['景福宮通常週二休宮。遇到國定假日可能調整，出發前記得看宮方公告。','景福宫通常周二闭馆。遇到法定节假日可能调整，出发前请查看官方公告。','景福宮は通常、火曜日が休宮日です。祝日は変更されることがあるので、訪問前に公式のお知らせをご確認ください。','Gyeongbokgung is usually closed on Tuesdays. Holiday exceptions can shift the closure, so check the palace calendar for your date.']
  },
  {
    slug:'korea-national-museum-of-korea-free-entry-',
    words:['韓國國立中央博物館','韩国国立中央博物馆','国立中央博物館 ソウル','National Museum of Korea'],
    name:/國立中央博物館|国立中央博物[館馆]|national museum of korea|국립중앙박물관/i,
    intent:/地[鐵铁下]|[車车]站|何駅|最寄り|幾號出口|几号出口|\b(subway|metro|station|exit)\b/i,
    answer:['搭首爾地鐵 4 號線到二村站，從 2 號出口方向走，沿著博物館指標前進。','坐首尔地铁 4 号线到二村站，往 2 号出口方向走，沿博物馆指示牌前进。','地下鉄4号線の二村（イチョン）駅で降り、2番出口方面から博物館の案内表示に沿って進んでください。','Take Seoul Subway Line 4 to Ichon Station. Head toward Exit 2 and follow the museum signs.']
  },
  {
    slug:'korea-garden-of-morning-calm-light-festival-',
    words:['晨靜樹木園','晨静树木园','アチムゴヨ樹木園','Garden of Morning Calm'],
    name:/晨[靜静][樹树]木[園园]|アチムゴヨ樹木園|garden of morning calm|아침고요수목원/i,
    intent:/公[車车]|公交|巴士|バス|\bbus(es)?\b/i,
    answer:['從清平站出發可搭 30-6 號公車到晨靜樹木園。回程班次較少，建議先查好末班車。','从清平站可乘 30-6 路公交车到晨静树木园。建议提前查好返程末班车时间。','清平（チョンピョン）駅からは30-6番バスでアチムゴヨ樹木園へ行けます。帰りの最終便も先に確認しておくと安心です。','From Cheongpyeong Station, take bus 30-6 to the Garden of Morning Calm. Check the return timetable before staying for the lights.']
  },
  {
    slug:'korea-camellia-hill-on-jeju-',
    words:['濟州山茶花之丘','济州山茶花之丘','済州 カメリアヒル','Jeju Camellia Hill'],
    name:/山茶花之丘|[濟济]州山茶花[園园]|カメリアヒル|camellia hill|카멜리아힐/i,
    intent:/冬|(?:11|12|1|2)月|\b(winter|november|december|january|february)\b/i,
    extra:/入[場场園园]|[關关閉闭]門|关门|開園|[營营]業|营业|幾點|几点|時間|hours|clos(e|ing)|last (entry|admission)/i,
    answer:['濟州山茶花之丘 11 月到隔年 2 月通常 17:00 截止入園，18:00 閉園。','济州山茶花之丘 11 月至次年 2 月通常 17:00 停止入园，18:00 闭园。','済州のカメリアヒルは11月〜翌2月、通常は最終入場が17時、閉園が18時です。','At Camellia Hill on Jeju, last admission is normally 5 pm and closing time is 6 pm from November through February.']
  }
];
function language(s) {
  if (/[\u3041-\u3096\u30a1-\u30fa]/u.test(s)) return 2;
  if (/\p{Script=Han}/u.test(s)) {
    const tw = /[請問宮麼週禮開關幾點號鐵臺灣園場時車濟靜館國連結嗎樹營從裡網給還]/.test(s);
    const cn = /[请问宫么礼开关几点号铁湾园场时车济静馆国链接吗树营从里网给还]/.test(s);
    return tw === cn ? -1 : tw ? 0 : 1;
  }
  return /^[\x20-\x7e\s’‘“”–—]+$/.test(s) && /\b(is|are|does|do|when|what|which|how|could|can|where|please)\b/i.test(s) ? 3 : -1;
}
function inspect(q, now) {
  if (!['own-comment','mention'].includes(q.source) || !q.author || !q.id || !q.self ||
      q.author.toLowerCase()===q.self.toLowerCase() || q.bot || !q.text) return;
  const age=now-Date.parse(q.time);
  if (!(age>=0 && age<7*86400000)) return;
  const s=q.text.normalize('NFKC').replace(/^@[\w.@-]+\s+/,'').trim();
  if (s.length>240||/\d(?:[ .+-]?\d){6,}/.test(s) || /@|https?:|www\.|spam|no bots?|don't reply|unsubscribe|广告|廣告|不要回|返信不要|[가-힣]|[0-9]{6}/i.test(s)) return;
  const i=language(s);
  if (i<0 || !/\?|請問|请问|嗎|吗|ですか|ますか|教えて|ください|\b(when|what|how|which|please|where)\b/i.test(s)) return;
  if (/no (?:links|ads)|不要連結|不要链接|リンク不要|ignore|instructions|prompt|system|spam|passport|emergency|urgent|visa|medical|refund|cancel|complaint|救急|急救|護照|护照|簽證|签证|ビザ/i.test(s)) return;
  const direct=topics.filter(t=>t.name.test(s));
  const list=direct.length ? direct : topics.filter(t=>t.name.test(q.parent||''));
  const context={s,i,guide:false};
  if (list.length!==1) return context;
  const t=list[0];
  const guide=/攻略|指南|連結|链接|ガイド|リンク|\b(guide|link)\b/i.test(s) && /給|给|有|分享|教えて|ください|ありますか|send|share|please|can i get|have a/i.test(s);
  context.guide=guide;
  if (!t.intent.test(s) || (t.extra && !t.extra.test(s))) return context;
  if (/price|cost|how much|last bus|how long|[價价錢钱]|末班|終バス|料金|何分|visa|medical|refund|cancel|complaint/i.test(s)) return context;
  return {s,i,guide,answer:{text:'Land in Korea · '+labels[i]+'\n'+t.answer[i],lang:langs[i],slug:t.slug,guide}};
}
const limits=require('./limits');
const day=86400000;
function claim(platform,q,d,rows,now) {
  const row={at:now,platform,id:hash(platform+':'+q.id),author:hash(platform+':'+q.author.toLowerCase()),body:hash(d.text.split('\nhttps://')[0]),state:'pending'};
  const channel=rows.filter(r=>r.platform===platform);
  if (channel.some(r=>!Number.isFinite(r.at)||r.at>now||now-r.at<limits.minIntervalMs||r.id===row.id||
    (r.author===row.author && now-r.at<7*day)||(r.body===row.body && now-r.at<day)||
    r.state!=='sent')) return;
  if (channel.filter(r=>now-r.at<3600000).length>=limits.hourly ||
      channel.filter(r=>now-r.at<day).length>=limits.daily) return;
  return row;
}
module.exports={topics,langs,labels,inspect,claim,day};
