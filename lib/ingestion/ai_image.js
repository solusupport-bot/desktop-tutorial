const axios = require('axios');
const log = require('../logger');
const { uploadMediaFile } = require('../publishing/media_host');

// 2026-12-08 사용자 지시: 실사진을 못 구하면 키워드에 맞는 사진을 AI로 만들어 넣는다(블로그 fetch_images.py와 같은 방식).
// Cloudflare Workers AI 무료 한도, 2048px. 글자를 넣으면 가짜 문자가 나와(실측) 글자 없는 장면으로 요청한다.
// 호출부가 media_guard 비전 검수를 그대로 거친다. 실사진이 아니라 캡션에 AI_IMAGE_LABEL을 붙인다.
const MODEL = '@cf/leonardo/lucid-origin';
const AI_IMAGE_LABEL = '📷 AI-generated image';
const isAiImage = (url) => /\/images\/ai-[^/]+\.jpg$/.test(url || '');

const generateAiImage = async (topic, placeKeyword) => {
  const { CLOUDFLARE_API_TOKEN: token, CLOUDFLARE_ACCOUNT_ID: account } = process.env;
  if (!token || !account) return null;
  const subject = placeKeyword ? `${topic} (${placeKeyword})` : topic;
  const prompt = `Realistic travel photograph in South Korea: ${subject}. Korean location and Korean people only, `
    + 'natural light, sharp detail. No visible text, no signs, no lettering, no logos.';
  try {
    const { data } = await axios.post(
      `https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${MODEL}`,
      { prompt, width: 2048, height: 1152, steps: 4 },
      { headers: { Authorization: `Bearer ${token}` }, timeout: 180000 }
    );
    const buffer = Buffer.from(data.result.image, 'base64');
    return await uploadMediaFile(buffer, `images/ai-${Date.now()}.jpg`);
  } catch (err) {
    log.warn(`AI 이미지 생성 실패: ${err.response?.data?.errors?.[0]?.message || err.message}`);
    return null;
  }
};

module.exports = { generateAiImage, isAiImage, AI_IMAGE_LABEL };
