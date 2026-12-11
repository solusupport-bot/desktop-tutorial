const BLOG = 'https://landinkorea.com';

const parseOwnUrl = (value) => {
  try {
    const url = new URL(value);
    if (url.origin === BLOG && !url.username && !url.password) return url;
  } catch {}
  return null;
};

const articlePath = (url) => {
  const match = url?.pathname.match(/^\/posts\/([a-z0-9-]+)(?:\.html)?\/?$/);
  return match ? '/posts/' + match[1] : null;
};

// Preserve an explicitly selected article and the campaign assigned at enqueue time.
const resolveGuide = (item, lookup) => {
  if (!item.topic && !item.blogUrl) return { item, check: false };
  const queued = parseOwnUrl(item.blogUrl);
  if (articlePath(queued)) return { item, check: true };
  const isHome = queued && /^\/(?:index\.html)?$/.test(queued.pathname);
  if (!item.topic && queued && !isHome) return { item, check: false };
  if (item.blogUrl && !isHome) return { hold: 'The queued guide URL needs editorial review' };
  const guide = item.topic && parseOwnUrl(lookup(item.topic));
  if (!articlePath(guide)) return { hold: 'Awaiting a matching article URL' };
  if (queued) {
    guide.search = queued.search;
    guide.hash = queued.hash;
  }
  const replace = (value) => value && item.blogUrl ? value.replaceAll(item.blogUrl, guide.href) : value;
  return { item: { ...item, blogUrl: guide.href, text: replace(item.text), firstComment: replace(item.firstComment) }, check: true };
};

// Follow only same-site redirects to the same article. A 200 homepage fallback
// or stale listing must never release a social post. Strip tracking for this probe.
const checkLiveGuide = async (value, request) => {
  const url = parseOwnUrl(value);
  const expected = articlePath(url);
  if (!expected) return false;
  let target = new URL(url.pathname, BLOG);
  for (let redirect = 0; redirect <= 3; redirect++) {
    const response = await request(target.href, {
      timeout: 10000, maxRedirects: 0, maxContentLength: 2000000,
      responseType: 'text', validateStatus: () => true
    });
    if ([301, 302, 303, 307, 308].includes(response.status) && response.headers.location) {
      target = new URL(response.headers.location, target);
      if (articlePath(parseOwnUrl(target.href)) !== expected) return false;
      continue;
    }
    if (response.status !== 200 || !String(response.headers['content-type']).includes('text/html')) return false;
    const links = String(response.data).match(/<link\b[^>]*>/gi) || [];
    const canonical = links.find((tag) => /\brel\s*=\s*["']canonical["']/i.test(tag));
    const href = canonical?.match(/\bhref\s*=\s*["']([^"']+)["']/i)?.[1];
    return articlePath(parseOwnUrl(href)) === expected && /<article\b/i.test(response.data) && /<h1\b/i.test(response.data);
  }
  return false;
};

module.exports = { resolveGuide, checkLiveGuide };
