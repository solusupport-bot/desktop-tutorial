// 2026-12-15 Pexels 월 한도 조기 소진 재발 방지 테스트.
// ① 영상 검색은 맞는 영상을 찾으면 다음 페이지를 부르지 않는다.
// ② 같은 검색어·페이지는 캐시를 재사용해 두 번째 실행에선 Pexels를 부르지 않는다.
// ③ 캐시는 후보 목록만 기억한다 — 이미 쓴 영상(recentUrls)은 캐시에서 나와도 다시 걸러진다.
const assert = require('node:assert/strict');
const { test, beforeEach } = require('node:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const cacheFile = path.join(os.tmpdir(), `pexels-cache-test-${process.pid}.json`);
process.env.PEXELS_CACHE_FILE = cacheFile;
process.env.AI_QUOTA_STATE_FILE = path.join(os.tmpdir(), `quota-test-${process.pid}.json`);

const axiosPath = require.resolve('axios');
const mockAxios = (impl) => {
  const mod = new Module(axiosPath);
  mod.exports = { get: impl };
  require.cache[axiosPath] = mod;
};

const koreaVideo = (id) => ({
  id,
  url: `https://www.pexels.com/video/gyeongbokgung-palace-seoul-south-korea-${id}/`,
  video_files: [{ link: `https://videos.pexels.com/${id}.mp4`, width: 1920, height: 1080, file_type: 'video/mp4' }]
});

const load = () => {
  for (const m of ['./pexels_cache', './pexels_video', '../ai/quota_state']) delete require.cache[require.resolve(m)];
  return require('./pexels_video');
};

beforeEach(() => { try { fs.unlinkSync(cacheFile); } catch { /* none */ } });

test('맞는 영상을 1페이지에서 찾으면 2페이지 이후를 부르지 않는다', async () => {
  const pages = [];
  mockAxios(async (url, opts) => { pages.push(opts.params.page); return { data: { videos: [koreaVideo(1)] } }; });
  const { findKoreaVideo } = load();
  const link = await findKoreaVideo('k', 'Gyeongbokgung Palace', []);
  assert.equal(link, 'https://videos.pexels.com/1.mp4');
  assert.deepEqual(pages, [1]);
});

test('같은 검색은 두 번째 실행에서 캐시를 쓰고 Pexels를 부르지 않는다', async () => {
  let calls = 0;
  mockAxios(async () => { calls += 1; return { data: { videos: [koreaVideo(2)] } }; });
  await load().findKoreaVideo('k', 'Gyeongbokgung Palace', []);
  assert.equal(calls, 1);
  const again = await load().findKoreaVideo('k', 'Gyeongbokgung Palace', []);
  assert.equal(calls, 1, '캐시가 있으면 다시 호출하지 않아야 한다');
  assert.equal(again, 'https://videos.pexels.com/2.mp4');
});

test('한국 신호 없는 영상은 캐시에 저장하지 않지만, 그 페이지가 비어 있지 않았다는 건 기억해 다음 페이지로 넘어간다', async () => {
  const foreign = (id) => ({ id, url: `https://www.pexels.com/video/london-street-${id}/`, video_files: [{ link: `https://videos.pexels.com/${id}.mp4`, width: 1920, height: 1080, file_type: 'video/mp4' }] });
  const pages = [];
  mockAxios(async (url, opts) => {
    pages.push(opts.params.page);
    if (opts.params.page === 1) return { data: { videos: [foreign(10), foreign(11)] } };
    if (opts.params.page === 2) return { data: { videos: [koreaVideo(12)] } };
    return { data: { videos: [] } };
  });
  const first = await load().findKoreaVideo('k', 'Gyeongbokgung Palace', []);
  assert.equal(first, 'https://videos.pexels.com/12.mp4');
  assert.deepEqual(pages, [1, 2]);
  const saved = fs.readFileSync(cacheFile, 'utf8');
  assert.ok(!saved.includes('london-street'), '외국 영상은 저장되지 않아야 한다');
  pages.length = 0;
  const again = await load().findKoreaVideo('k', 'Gyeongbokgung Palace', []);
  assert.equal(again, 'https://videos.pexels.com/12.mp4');
  assert.deepEqual(pages, [], '두 번째엔 1페이지(한국 영상 0개)도 캐시로 건너뛰고 Pexels를 부르지 않는다');
});

test('캐시에서 나온 후보도 이미 쓴 영상이면 다시 걸러진다', async () => {
  mockAxios(async (url, opts) => ({ data: { videos: opts.params.page === 1 ? [koreaVideo(3)] : [] } }));
  await load().findKoreaVideo('k', 'Gyeongbokgung Palace', []);
  const reused = await load().findKoreaVideo('k', 'Gyeongbokgung Palace', ['https://videos.pexels.com/3.mp4']);
  assert.equal(reused, null);
});
