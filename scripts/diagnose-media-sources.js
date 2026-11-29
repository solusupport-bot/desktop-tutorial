// 읽기 전용 진단 (발행·큐 변경 없음). 2026-11-29: Cloudflare 비전 "빈 응답"과 Pexels 429 원인 확인용.
require('dotenv').config();
const axios = require('axios');

const IMG = 'https://images.pexels.com/photos/26594659/pexels-photo-26594659.jpeg?auto=compress&cs=tinysrgb&w=940';
const PROMPT = 'Is this photo taken in South Korea? Reply ONLY with JSON: {"korea":true|false,"what":"<short description>"}';

const pexels = async () => {
  const key = process.env.PEXELS_API_KEY;
  if (!key) return console.log('PEXELS: 키 없음');
  try {
    const r = await axios.get('https://api.pexels.com/v1/search?query=seoul&per_page=1', { headers: { Authorization: key } });
    console.log('PEXELS status', r.status, pick(r.headers));
  } catch (e) {
    console.log('PEXELS status', e.response && e.response.status, pick((e.response || {}).headers || {}), JSON.stringify((e.response || {}).data || '').slice(0, 200));
  }
};
const pick = (h) => Object.fromEntries(Object.entries(h).filter(([k]) => /ratelimit|retry/i.test(k)));

const cf = async () => {
  const token = process.env.CLOUDFLARE_API_TOKEN; const acct = process.env.CLOUDFLARE_ACCOUNT_ID;
  const img = await axios.get(IMG, { responseType: 'arraybuffer' });
  const uri = `data:image/jpeg;base64,${Buffer.from(img.data).toString('base64')}`;
  const msg = [{ role: 'user', content: [{ type: 'text', text: PROMPT }, { type: 'image_url', image_url: { url: uri } }] }];
  const variants = {
    'gemma max400': ['@cf/google/gemma-4-26b-a4b-it', { messages: msg, max_tokens: 400 }],
    'gemma max1500': ['@cf/google/gemma-4-26b-a4b-it', { messages: msg, max_tokens: 1500 }],
    'gemma nothink': ['@cf/google/gemma-4-26b-a4b-it', { messages: msg, max_tokens: 400, chat_template_kwargs: { enable_thinking: false } }],
    'moondream': ['@cf/moondream/moondream3.1-9B-A2B', { image: uri, task: 'query', question: PROMPT }]
  };
  for (const [name, [model, body]] of Object.entries(variants)) {
    try {
      const r = await axios.post(`https://api.cloudflare.com/client/v4/accounts/${acct}/ai/run/${model}`, body, { headers: { Authorization: `Bearer ${token}` }, timeout: 120000 });
      console.log(`CF ${name}:`, JSON.stringify(r.data.result).slice(0, 700));
    } catch (e) {
      console.log(`CF ${name} ERROR:`, JSON.stringify((e.response || {}).data || e.message).slice(0, 300));
    }
  }
};

const unsplash = async () => {
  const key = process.env.UNSPLASH_ACCESS_KEY;
  console.log('UNSPLASH key present:', Boolean(key), 'TOUR key present:', Boolean(process.env.TOUR_AUDIO_GUIDE_API_KEY));
  if (!key) return;
  try {
    const r = await axios.get('https://api.unsplash.com/search/photos?query=seoul&per_page=1', { headers: { Authorization: `Client-ID ${key}` } });
    console.log('UNSPLASH status', r.status, 'remaining', r.headers['x-ratelimit-remaining'], 'total', r.data.total);
  } catch (e) { console.log('UNSPLASH ERROR', e.response && e.response.status); }
};

(async () => { await pexels(); await unsplash(); })();
