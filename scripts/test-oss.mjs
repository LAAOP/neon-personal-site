import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import {
  OSS_CATEGORIES,
  normalizeSlug,
  parseGithubRepoUrl,
  parseOssGallery,
  parseOssTags,
  validateLocalImageUrl,
  validateSafeHttpUrl,
} from '../src/utils/oss.js';
import { renderOssMarkdown } from '../public/js/modules/markdown.js';

// 1x1 合法 PNG（无元数据）
const VALID_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('OSS SSRF defense: parseGithubRepoUrl accepts only strict github.com/owner/repo', () => {
  const ok1 = parseGithubRepoUrl('https://github.com/expressjs/express');
  assert.equal(ok1.owner, 'expressjs');
  assert.equal(ok1.repo, 'express');
  assert.equal(ok1.canonicalUrl, 'https://github.com/expressjs/express');

  const ok2 = parseGithubRepoUrl('https://www.github.com/open-webui/open-webui.git');
  assert.equal(ok2.owner, 'open-webui');
  assert.equal(ok2.repo, 'open-webui');

  const ok3 = parseGithubRepoUrl('https://github.com/facebook/react/tree/main/packages');
  assert.equal(ok3.owner, 'facebook');
  assert.equal(ok3.repo, 'react');

  const badUrls = [
    'http://127.0.0.1:9000/a/b',
    'http://169.254.169.254/latest/meta-data',
    'http://localhost/owner/repo',
    'https://evil.com/a/b',
    'https://github.com.evil.com/owner/repo',
    'https://evil.com/https://github.com/owner/repo',
    'https://user:pass@github.com/owner/repo',
    'https://github.com:8443/owner/repo',
    'https://github.com/../etc/passwd',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://github.com/onlyowner',
    '',
  ];
  for (const u of badUrls) {
    assert.equal(parseGithubRepoUrl(u), null, `should reject SSRF/invalid URL: ${u}`);
  }
});

test('OSS URL & local image path validation blocks javascript:/data:/external cover', () => {
  assert.equal(validateSafeHttpUrl('https://github.com/a/b', { required: true }), 'https://github.com/a/b');
  assert.throws(() => validateSafeHttpUrl('javascript:alert(1)', { required: true }));
  assert.throws(() => validateSafeHttpUrl('data:text/html,<script>alert(1)</script>', { required: true }));
  assert.throws(() => validateSafeHttpUrl('vbscript:msgbox(1)', { required: true }));

  assert.equal(validateLocalImageUrl('/uploads/oss-123.png'), '/uploads/oss-123.png');
  assert.equal(validateLocalImageUrl('/images/hero-1.jpg'), '/images/hero-1.jpg');
  assert.equal(validateLocalImageUrl('/media/works/1/a.webp'), '/media/works/1/a.webp');
  assert.throws(() => validateLocalImageUrl('https://evil.com/x.png'));
  assert.throws(() => validateLocalImageUrl('/uploads/../secret.png'));
  assert.throws(() => validateLocalImageUrl('//evil.com/x.png'));
  assert.throws(() => validateLocalImageUrl('javascript:alert(1)'));

  assert.equal(OSS_CATEGORIES.length, 8);
  assert.equal(normalizeSlug('Open WebUI!'), 'open-webui');
  assert.deepEqual(parseOssTags('#AI, docker, AI, rust').slice(0, 3), ['AI', 'docker', 'rust']);
  assert.equal(parseOssGallery(['/uploads/a.png', '/uploads/b.png']).length, 2);
});

const TMP_OSS_DB = path.resolve(`./data/test-oss-${Date.now()}.db`);

test('OSS image magic validation rejects forged SVG/HTML and passes real PNG', async () => {
  process.env.DB_PATH = TMP_OSS_DB;
  process.env.SESSION_SECRET = 'test-oss-secret-0123456789abcdef';
  process.env.ADMIN_USER = 'admin';
  process.env.ADMIN_PASSWORD = 'oss-test-password-123';
  const { validateAndSanitizeImageBuffer } = await import('../src/utils/security.js');

  const fakeSvg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>', 'utf8');
  assert.throws(() => validateAndSanitizeImageBuffer(fakeSvg));

  const fakeHtml = Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>', 'utf8');
  assert.throws(() => validateAndSanitizeImageBuffer(fakeHtml));

  const validPng = Buffer.from(VALID_PNG_B64, 'base64');
  const sanitized = validateAndSanitizeImageBuffer(validPng);
  assert.equal(sanitized.ext, 'png');
  assert.equal(sanitized.mime, 'image/png');
});

test('OSS Markdown renderer escapes XSS, blocks unsafe URLs/external images, and adds copy button', () => {
  const raw = [
    '# <script>alert(1)</script> 标题',
    '',
    '点击 [恶意链接](javascript:alert(1)) 与 [安全链接](https://github.com/expressjs/express)',
    '',
    '![外链拦截](https://evil.com/x.png)',
    '![站内图](/uploads/oss-demo.png)',
    '',
    '```bash',
    'docker compose up -d',
    '```',
  ].join('\n');

  const html = renderOssMarkdown(raw);
  assert.ok(!html.includes('<script>'), 'raw <script> must be escaped');
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
  assert.ok(!html.includes('href="javascript:'), 'javascript: link must be blocked');
  assert.ok(html.includes('href="https://github.com/expressjs/express" target="_blank" rel="noopener noreferrer"'));
  assert.ok(html.includes('受限图片已拦截'));
  assert.ok(html.includes('<img src="/uploads/oss-demo.png"'));
  assert.ok(html.includes('data-copy-code="1"'));
});

// Node 24 端到端 SQLite + Express API 回归（低版本 Node 自动跳过，CI Node 24 完整运行）
let hasNodeSqlite = false;
try {
  await import('node:sqlite');
  hasNodeSqlite = true;
} catch {
  hasNodeSqlite = false;
}

test(
  'OSS E2E API: CRUD, search/pagination, SSRF, forged SVG, like dedupe, undo & non-admin 403',
  { skip: !hasNodeSqlite },
  async () => {
    const tmpDb = TMP_OSS_DB;
    process.env.DB_PATH = tmpDb;
    process.env.SESSION_SECRET = 'test-oss-secret-0123456789abcdef';
    process.env.ADMIN_USER = 'admin';
    process.env.ADMIN_PASSWORD = 'oss-test-password-123';

    const { default: express } = await import('express');
    const { initDatabase } = await import('../src/db/init.js');
    const { closeDb } = await import('../src/db/index.js');
    const { attachUser } = await import('../src/middleware/auth.js');
    const { default: authRoutes } = await import('../src/routes/auth.js');
    const { default: healthRoutes } = await import('../src/routes/health.js');
    const { default: ossRoutes } = await import('../src/routes/oss.js');

    initDatabase();
    const app = express();
    app.use(express.json({ limit: '8mb' }));
    app.use(attachUser);
    app.use('/api', healthRoutes);
    app.use('/api/auth', authRoutes);
    app.use('/api/oss', ossRoutes);

    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    let uploadedUrl = '';

    try {
      // 1. 管理员登录 & 普通用户注册
      const loginRes = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'oss-test-password-123' }),
      });
      assert.equal(loginRes.status, 200);
      const adminCookie = loginRes.headers.get('set-cookie').split(';')[0];

      const regRes = await fetch(`${base}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'oss_member', nickname: '普通成员', password: 'password123' }),
      });
      assert.equal(regRes.status, 201);
      const userCookie = regRes.headers.get('set-cookie').split(';')[0];

      // 2. 非管理员调用所有写接口与抓取/上传接口均返回 403
      for (const [method, endpoint, body] of [
        ['POST', '/api/oss', { name: 'Forbidden', slug: 'forbidden', repo_url: 'https://github.com/a/b' }],
        ['PUT', '/api/oss/1', { name: 'Forbidden' }],
        ['DELETE', '/api/oss/1', null],
        ['POST', '/api/oss/upload-image', { imageData: `data:image/png;base64,${VALID_PNG_B64}` }],
        ['POST', '/api/oss/fetch-github', { repoUrl: 'https://github.com/expressjs/express' }],
      ]) {
        const res = await fetch(`${base}${endpoint}`, {
          method,
          headers: { 'Content-Type': 'application/json', Cookie: userCookie },
          body: body ? JSON.stringify(body) : undefined,
        });
        assert.equal(res.status, 403, `non-admin ${method} ${endpoint} must return 403`);
      }

      // 3. SSRF 防护拦截（内网 IP 与非 github.com 域名）
      for (const ssrfUrl of ['http://127.0.0.1:9000/admin/secret', 'https://evil.com/a/b']) {
        const ssrfRes = await fetch(`${base}/api/oss/fetch-github`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ repoUrl: ssrfUrl }),
        });
        assert.equal(ssrfRes.status, 400, `SSRF URL should be rejected: ${ssrfUrl}`);
      }

      // 4. 伪造 SVG 图片上传拦截 + 合法 PNG 上传通过
      const fakeImgRes = await fetch(`${base}/api/oss/upload-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          imageData: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}`,
        }),
      });
      assert.equal(fakeImgRes.status, 400);

      const okImgRes = await fetch(`${base}/api/oss/upload-image`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ imageData: `data:image/png;base64,${VALID_PNG_B64}` }),
      });
      assert.equal(okImgRes.status, 201);
      const okImgData = await okImgRes.json();
      assert.match(okImgData.url, /^\/uploads\/oss-\d+-[a-f0-9]+\.png$/);
      uploadedUrl = okImgData.url;

      // 5. 拒绝 javascript: 协议与外链封面，创建 2 个项目用于搜索/分页测试
      const badProtoRes = await fetch(`${base}/api/oss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'Bad', slug: 'bad-proto', repo_url: 'javascript:alert(1)' }),
      });
      assert.equal(badProtoRes.status, 400);

      const create1 = await fetch(`${base}/api/oss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          name: 'Express Demo',
          slug: 'express-demo',
          tagline: '极简高效的 Node.js Web 框架',
          description_md: '## 安装\n```bash\nnpm i express\n```',
          repo_url: 'https://github.com/expressjs/express',
          homepage_url: 'https://expressjs.com',
          cover_url: uploadedUrl,
          gallery: [uploadedUrl],
          category: '开发效率',
          tags: ['nodejs', 'web'],
          language: 'JavaScript',
          license: 'MIT',
          stars_count: 66000,
          featured: 1,
        }),
      });
      assert.equal(create1.status, 201);
      const { project: p1 } = await create1.json();

      const create2 = await fetch(`${base}/api/oss`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          name: 'Open WebUI',
          slug: 'open-webui',
          tagline: '自托管 AI 对话平台',
          repo_url: 'https://github.com/open-webui/open-webui',
          category: 'AI 工具',
          tags: ['llm', 'docker'],
          language: 'TypeScript',
          license: 'MIT',
          stars_count: 84000,
          featured: 0,
        }),
      });
      assert.equal(create2.status, 201);

      // 6. 编辑项目 (PUT)
      const updateRes = await fetch(`${base}/api/oss/${p1.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ tagline: '极简高效的 Node.js 后端基石' }),
      });
      assert.equal(updateRes.status, 200);
      assert.equal((await updateRes.json()).project.tagline, '极简高效的 Node.js 后端基石');

      // 7. 分类 / 标签 / 关键词搜索、分页、名称排序与 featuredTop
      const page1 = await (await fetch(`${base}/api/oss?limit=1&offset=0&sort=stars`)).json();
      assert.equal(page1.total, 2);
      assert.equal(page1.projects.length, 1);
      assert.equal(page1.hasMore, true);
      assert.equal(page1.projects[0].slug, 'open-webui');
      assert.ok(Array.isArray(page1.featuredTop) && page1.featuredTop.length === 2);
      assert.equal(page1.featuredTop[0].slug, 'express-demo');

      const byName = await (await fetch(`${base}/api/oss?sort=name`)).json();
      assert.equal(byName.projects[0].slug, 'express-demo');

      const byTag = await (await fetch(`${base}/api/oss?tag=docker`)).json();
      assert.equal(byTag.total, 1);
      assert.equal(byTag.projects[0].slug, 'open-webui');

      const bySearch = await (await fetch(`${base}/api/oss?q=${encodeURIComponent('基石')}`)).json();
      assert.equal(bySearch.total, 1);
      assert.equal(bySearch.projects[0].slug, 'express-demo');

      // 8. 详情深链 + 按天去重浏览量 + 指纹去重点赞
      const detail1 = await (await fetch(`${base}/api/oss/express-demo`)).json();
      const detail2 = await (await fetch(`${base}/api/oss/express-demo`)).json();
      assert.equal(detail1.project.views, 1);
      assert.equal(detail2.project.views, 1);

      const like1 = await (await fetch(`${base}/api/oss/${p1.id}/like`, { method: 'POST' })).json();
      const like2 = await (await fetch(`${base}/api/oss/${p1.id}/like`, { method: 'POST' })).json();
      assert.equal(like1.likes, 1);
      assert.equal(like1.alreadyLiked, false);
      assert.equal(like2.likes, 1);
      assert.equal(like2.alreadyLiked, true);

      // 9. 软删除 + /api/undo 恢复
      const delRes = await fetch(`${base}/api/oss/${p1.id}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      const delData = await delRes.json();
      assert.equal(delData.undoKind, 'oss');
      assert.equal((await fetch(`${base}/api/oss/express-demo`)).status, 404);

      const undoRes = await fetch(`${base}/api/undo`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ kind: 'oss', id: p1.id }),
      });
      assert.equal(undoRes.status, 200);
      assert.equal((await fetch(`${base}/api/oss/express-demo`)).status, 200);
    } finally {
      server.close();
      closeDb();
      for (const f of [tmpDb, `${tmpDb}-wal`, `${tmpDb}-shm`]) {
        fs.rmSync(f, { force: true });
      }
      if (uploadedUrl.startsWith('/uploads/')) {
        fs.rmSync(path.resolve('./data/uploads', path.basename(uploadedUrl)), { force: true });
      }
    }
  }
);
