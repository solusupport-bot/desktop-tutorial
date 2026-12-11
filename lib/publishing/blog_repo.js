const axios = require('axios');
const log = require('../logger');

// 2026-11-01부터 블로그 원격저장소는 GitLab 하나만 쓴다. 이 파일이 GitHub로 푸시하던 동안
// 자동 글 작성이 인증 오류로 매일 실패했다. BLOG_REPO_PAT은 GitLab 토큰(api 스코프)이어야 한다.
const GITLAB_PROJECT = encodeURIComponent('land-in-korea/land-in-korea-blog');
const GITLAB_API = `https://gitlab.com/api/v4/projects/${GITLAB_PROJECT}/repository`;
const BLOG_BASE_URL = 'https://landinkorea.com';

const authHeaders = () => ({ 'PRIVATE-TOKEN': process.env.BLOG_REPO_PAT });

// recursive: drafts/_pending_review(보류한 글)까지 봐야 한다 — 안 보면 보류한 글을 다시 써 넣어
// 결국 발행된다(2026-12-08 K-ETA 중복글이 이렇게 올라감).
const listSlugsIn = async (dir) => {
  const slugs = [];
  let page = 1;
  while (page) {
    const { data, headers } = await axios.get(`${GITLAB_API}/tree`, {
      headers: authHeaders(),
      params: { path: dir, per_page: 100, page, recursive: true }
    });
    data.filter((f) => f.type === 'blob' && f.name.endsWith('.md') && f.name !== 'README.md').forEach((f) => slugs.push(f.name.replace(/\.md$/, '')));
    page = Number(headers['x-next-page']) || 0;
  }
  return slugs;
};

/**
 * 2026-09-17 실측 버그: data/topic_blog_links.json에 slug만 있고 실제 파일이 없는 "유령 링크"
 * 6개 때문에 새 글이 안 써졌다. 링크 맵만 믿지 말고 실제 파일을 확인한다. 발행 대기 중인 글을
 * 다시 쓰지 않도록 drafts도 함께 본다.
 */
const listExistingSlugs = async () => {
  if (!process.env.BLOG_REPO_PAT) return null;
  try {
    const [posts, drafts] = await Promise.all([listSlugsIn('content/posts'), listSlugsIn('content/drafts')]);
    return new Set([...posts, ...drafts]);
  } catch (err) {
    log.warn(`블로그 저장소 글 목록 조회 실패, 링크 맵만 신뢰합니다: ${err.response?.data?.message || err.message}`);
    return null;
  }
};

// A previous run can save the draft and stop before committing the SNS topic map.
const readMarkdown = async (path) => {
  const url = `${GITLAB_API}/files/${encodeURIComponent(path)}/raw`;
  const response = await axios.get(url, {
    headers: authHeaders(),
    params: { ref: 'main' },
    responseType: 'text',
    validateStatus: (status) => status === 200 || status === 404
  });
  return response.status === 404 ? null : response.data;
};

const comparableMarkdown = (markdown) => markdown
  .replace(/\r\n/g, '\n')
  .replace(/^(---\n(?:(?!---\n)[^\n]*\n)*?)date: \d{4}-\d{2}-\d{2}\n/, '$1date: <queue-date>\n')
  .trimEnd();

/**
 * 글을 content/drafts/에 넣는다. 발행은 GitLab CI의 publish_queue.py가 하루 상한 안에서 맡는다.
 * 애드센스 거절 사유였던 몰아 올리기를 막기 위해 content/posts/에 직접 넣지 않는다.
 */
const pushBlogPost = async ({ slug, markdown }) => {
  if (!process.env.BLOG_REPO_PAT) throw new Error('BLOG_REPO_PAT이 없어 블로그 글을 저장할 수 없습니다.');
  const draftPath = `content/drafts/${slug}.md`;
  const url = `${BLOG_BASE_URL}/posts/${slug}.html`;
  const held = await readMarkdown(`content/drafts/_pending_review/${slug}.md`);
  if (held !== null) {
    log.warn(`검토 보류 중인 글은 다시 등록하지 않습니다: ${slug}`);
    return null;
  }
  for (const path of [`content/posts/${slug}.md`, draftPath]) {
    const saved = await readMarkdown(path);
    if (saved === null) continue;
    if (comparableMarkdown(saved) !== comparableMarkdown(markdown)) {
      log.warn(`같은 slug의 다른 원고가 있어 연결을 보류합니다: ${path}`);
      return null;
    }
    log.ok(`동일 원고가 이미 저장돼 연결을 복구합니다: ${path}`);
    return url;
  }
  const filePath = encodeURIComponent(draftPath);
  await axios.post(
    `${GITLAB_API}/files/${filePath}`,
    { branch: 'main', content: markdown, commit_message: `chore: queue draft ${slug}` },
    { headers: authHeaders() }
  );
  log.ok(`블로그 초안 저장 완료, 다음 발행 실행에서 공개됩니다: ${url}`);
  return url;
};

module.exports = { pushBlogPost, listExistingSlugs, BLOG_BASE_URL };
