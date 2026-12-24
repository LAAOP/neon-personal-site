import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DB = path.join(SITE_ROOT, 'data', `test-works-${process.pid}-${Date.now()}.db`);
const ADMIN_PASSWORD = 'works-test-password-123';

// 1x1 合法 PNG（无元数据）
const VALID_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const VALID_PNG = Buffer.from(VALID_PNG_B64, 'base64');

// 必须在动态导入 src/** 之前注入临时 DB，确保绝不污染 data/site.db
process.env.DB_PATH = TMP_DB;
process.env.SESSION_SECRET = 'test-works-secret-0123456789abcdef';
process.env.ADMIN_USER = 'admin';
process.env.ADMIN_PASSWORD = ADMIN_PASSWORD;

let server;
let base;
let adminCookie;
let userCookie;
let worksDataDir;
let initialFiles = new Set();
let initialDirs = new Set();
let hadWorksDataDir = false;
let mainAsset;
let privateAsset;
let workA;
let workB;
let workC;
let workP;
let closeDb;

function snapshotTree(dir) {
  const files = new Set();
  const dirs = new Set();
  if (!fs.existsSync(dir)) return { files, dirs };
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      dirs.add(full);
      const sub = snapshotTree(full);
      for (const f of sub.files) files.add(f);
      for (const d of sub.dirs) dirs.add(d);
    } else if (ent.isFile()) {
      files.add(full);
    }
  }
  return { files, dirs };
}

async function api(pathname, { method = 'GET', cookie, body, headers = {} } = {}) {
  const res = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // 非 JSON 响应（如 HTML / 二进制）
  }
  return { status: res.status, headers: res.headers, text, json };
}

async function uploadBinary({ buffer, filename, cookie, kind = 'image', role = 'main' }) {
  const res = await fetch(`${base}/api/works/upload?kind=${kind}&role=${role}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': filename,
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: buffer,
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // ignore
  }
  return { status: res.status, headers: res.headers, text, json };
}

before(async () => {
  const { default: express } = await import('express');
  const { initDatabase } = await import('../src/db/init.js');
  ({ closeDb } = await import('../src/db/index.js'));
  const { attachUser } = await import('../src/middleware/auth.js');
  const { default: authRoutes } = await import('../src/routes/auth.js');
  const { default: healthRoutes } = await import('../src/routes/health.js');
  const {
    default: worksRoutes,
    worksMediaRouter,
    worksOgRouter,
    WORKS_DATA_DIR,
  } = await import('../src/routes/works.js');

  worksDataDir = WORKS_DATA_DIR;
  hadWorksDataDir = fs.existsSync(worksDataDir);
  const snap = snapshotTree(worksDataDir);
  initialFiles = snap.files;
  initialDirs = snap.dirs;

  initDatabase();

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '8mb' }));
  app.use(attachUser);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );
    next();
  });

  // 与 src/server.js 完全一致的三个路由挂载方式
  app.use('/api', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/works', worksRoutes);
  app.use('/w', worksOgRouter);
  app.use('/media/works', worksMediaRouter);
  app.use('/media', (_req, res) => res.status(404).end());

  server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  base = `http://127.0.0.1:${server.address().port}`;

  const login = await api('/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: ADMIN_PASSWORD },
  });
  assert.equal(login.status, 200, `admin login failed: ${login.text}`);
  adminCookie = login.headers.get('set-cookie').split(';')[0];

  const reg = await api('/api/auth/register', {
    method: 'POST',
    body: {
      username: `works_member_${process.pid}`,
      nickname: '普通访客',
      password: 'password123',
    },
  });
  assert.equal(reg.status, 201, `member register failed: ${reg.text}`);
  userCookie = reg.headers.get('set-cookie').split(';')[0];

});

after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
  if (closeDb) {
    closeDb();
    closeDb = null;
  }
  // 仅删除测试期间新增的上传资产与临时目录，不动既有数据
  if (worksDataDir) {
    const current = snapshotTree(worksDataDir);
    for (const file of current.files) {
      if (!initialFiles.has(file)) fs.rmSync(file, { force: true });
    }
    for (const dir of [...current.dirs].sort((a, b) => b.length - a.length)) {
      if (!initialDirs.has(dir) && fs.existsSync(dir) && fs.readdirSync(dir).length === 0) {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
    if (!hadWorksDataDir && fs.existsSync(worksDataDir) && fs.readdirSync(worksDataDir).length === 0) {
      fs.rmSync(worksDataDir, { recursive: true, force: true });
    }
  }
  for (const f of [TMP_DB, `${TMP_DB}-wal`, `${TMP_DB}-shm`]) {
    fs.rmSync(f, { force: true });
  }
});

test('1. 权限边界：非管理员调用上传/创建/删除作品全部 403', async () => {
  for (const cookie of [userCookie, null]) {
    const label = cookie ? 'logged-in non-admin' : 'anonymous';
    const up = await uploadBinary({
      buffer: VALID_PNG,
      filename: 'forbidden.png',
      cookie,
    });
    assert.equal(up.status, 403, `${label} upload must be 403`);

    const create = await api('/api/works', {
      method: 'POST',
      cookie,
      body: { kind: 'image', title: 'Forbidden Work' },
    });
    assert.equal(create.status, 403, `${label} create must be 403`);

    const del = await api('/api/works/1', { method: 'DELETE', cookie });
    assert.equal(del.status, 403, `${label} delete must be 403`);
  }
});

test('2. 流式二进制上传安全红线：拒绝伪造 SVG/HTML/脚本，合法 PNG 落盘', async () => {
  const forgedCases = [
    {
      filename: 'evil.svg',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>'),
    },
    {
      filename: 'disguised.png',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
    },
    {
      filename: 'page.html',
      buffer: Buffer.from('<!DOCTYPE html><html><script>alert(1)</script></html>'),
    },
    {
      filename: 'payload.js',
      buffer: Buffer.from('alert(document.cookie);'),
    },
    {
      filename: 'runner.sh',
      buffer: Buffer.from('#!/bin/bash\necho pwned\n'),
    },
    {
      filename: 'elf.png',
      buffer: Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0, 0, 0, 0, 0, 0, 0, 0]),
    },
  ];
  for (const c of forgedCases) {
    const res = await uploadBinary({ buffer: c.buffer, filename: c.filename, cookie: adminCookie });
    assert.equal(res.status, 415, `forged upload must be rejected: ${c.filename}`);
  }
  assert.equal(
    snapshotTree(worksDataDir).files.size,
    initialFiles.size,
    'rejected uploads must not leave any files on disk'
  );

  const ok = await uploadBinary({
    buffer: VALID_PNG,
    filename: 'works-regression.png',
    cookie: adminCookie,
  });
  assert.equal(ok.status, 201, `valid PNG upload failed: ${ok.text}`);
  assert.equal(ok.json.mime, 'image/png');
  assert.equal(ok.json.sizeBytes, VALID_PNG.length);
  assert.equal(ok.json.originalName, 'works-regression.png');
  assert.equal(ok.json.width, 1);
  assert.equal(ok.json.height, 1);
  assert.match(ok.json.storageName, /^\d{4}\/(?:0[1-9]|1[0-2])\/[0-9a-f]{16,32}\.png$/);
  const absPath = path.join(worksDataDir, ok.json.storageName);
  assert.ok(fs.existsSync(absPath), 'uploaded PNG must be persisted to disk');
  assert.deepEqual(fs.readFileSync(absPath), VALID_PNG);
  mainAsset = ok.json;
});

test('3. 成果展示 CRUD、精选排序、点赞指纹去重与软删 /api/undo 恢复', async () => {
  const createA = await api('/api/works', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      kind: 'image',
      title: 'Works 回归作品 A',
      summary: '最小 PNG 资产回归',
      tags: ['回归', 'png'],
      ai_tool: 'TestSuite',
      gen_meta: { prompt: 'regression' },
      featured: false,
      sort_order: 20,
      allow_download: true,
      visibility: 'public',
      assets: [
        {
          role: 'main',
          storageName: mainAsset.storageName,
          originalName: mainAsset.originalName,
          mime: mainAsset.mime,
        },
      ],
    },
  });
  assert.equal(createA.status, 201, `create A failed: ${createA.text}`);
  workA = createA.json.work;
  assert.equal(workA.assets.length, 1);
  assert.match(workA.assets[0].url, /^\/media\/works\/\d+\//);
  assert.ok(workA.cover_url.startsWith('/media/works/'), 'auto cover should be derived from image asset');

  const createB = await api('/api/works', {
    method: 'POST',
    cookie: adminCookie,
    body: { kind: 'image', title: 'Works 回归作品 B', featured: true, sort_order: 10 },
  });
  assert.equal(createB.status, 201);
  workB = createB.json.work;

  const createC = await api('/api/works', {
    method: 'POST',
    cookie: adminCookie,
    body: { kind: 'script', title: 'Works 回归作品 C', body_md: '# 测试剧本', featured: true, sort_order: 1 },
  });
  assert.equal(createC.status, 201);
  workC = createC.json.work;

  const upd = await api(`/api/works/${workA.id}`, {
    method: 'PUT',
    cookie: adminCookie,
    body: { title: 'Works 回归作品 A（已编辑）', summary: '更新后的摘要' },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.json.work.title, 'Works 回归作品 A（已编辑）');
  assert.equal(upd.json.work.summary, '更新后的摘要');

  const byTag = await api('/api/works?tag=%E5%9B%9E%E5%BD%92');
  assert.equal(byTag.status, 200);
  assert.deepEqual(byTag.json.works.map((w) => w.id), [workA.id]);

  // featured 优先，其次 sort_order 升序
  const featuredPage = await api('/api/works?sort=featured&limit=1');
  assert.equal(featuredPage.status, 200);
  assert.equal(featuredPage.json.works[0].id, workC.id);
  assert.equal(featuredPage.json.hasMore, true);
  assert.ok(featuredPage.json.nextCursor);
  const featuredNext = await api(
    `/api/works?sort=featured&limit=1&cursor=${encodeURIComponent(featuredPage.json.nextCursor)}`
  );
  assert.equal(featuredNext.json.works[0].id, workB.id);

  const reorder = await api('/api/works/reorder', {
    method: 'PUT',
    cookie: adminCookie,
    body: { ids: [workB.id, workC.id, workA.id] },
  });
  assert.equal(reorder.status, 200);
  assert.equal(reorder.json.count, 3);
  const featuredAll = await api('/api/works?sort=featured&limit=60');
  // featured 优先，且精选内部按 reorder 写入的 sort_order 升序
  assert.deepEqual(
    featuredAll.json.works.map((w) => w.id),
    [workB.id, workC.id, workA.id]
  );

  // 指纹去重点赞（User-Agent 参与指纹计算）
  const fp1 = { 'User-Agent': 'works-regression-fp-1' };
  const fp2 = { 'User-Agent': 'works-regression-fp-2' };
  const like1 = await api(`/api/works/${workA.id}/like`, { method: 'POST', headers: fp1 });
  assert.equal(like1.status, 200);
  assert.equal(like1.json.likes, 1);
  assert.equal(like1.json.alreadyLiked, false);

  const likeDup = await api(`/api/works/${workA.id}/like`, { method: 'POST', headers: fp1 });
  assert.equal(likeDup.status, 409);
  assert.equal(likeDup.json.likes, 1);
  assert.equal(likeDup.json.alreadyLiked, true);

  const like2 = await api(`/api/works/${workA.id}/like`, { method: 'POST', headers: fp2 });
  assert.equal(like2.status, 200);
  assert.equal(like2.json.likes, 2);

  const detail1 = await api(`/api/works/${workA.id}`, { headers: fp1 });
  const detail1Again = await api(`/api/works/${workA.id}`, { headers: fp1 });
  assert.equal(detail1.json.work.likes, 2);
  assert.equal(detail1.json.work.liked_by_me, true);
  assert.equal(detail1.json.work.views, 1);
  assert.equal(detail1Again.json.work.views, 1, 'views must be deduped by fingerprint + day');
  const detailOther = await api(`/api/works/${workA.id}`, { headers: { 'User-Agent': 'works-regression-fp-3' } });
  assert.equal(detailOther.json.work.liked_by_me, false);

  // 软删除 -> 不可见 -> /api/undo 恢复
  const del = await api(`/api/works/${workB.id}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(del.status, 200);
  assert.equal(del.json.undoKind, 'work');
  assert.equal(del.json.undoId, workB.id);
  assert.equal((await api(`/api/works/${workB.id}`)).status, 404);
  assert.equal((await api(`/w/${workB.id}`)).status, 404);

  const undo = await api('/api/undo', {
    method: 'POST',
    cookie: adminCookie,
    body: { kind: 'work', id: workB.id },
  });
  assert.equal(undo.status, 200);
  assert.equal(undo.json.ok, true);
  assert.equal((await api(`/api/works/${workB.id}`)).status, 200);

  // 非管理员不得撤销作品软删
  const delC = await api(`/api/works/${workC.id}`, { method: 'DELETE', cookie: adminCookie });
  assert.equal(delC.status, 200);
  const badUndo = await api('/api/undo', {
    method: 'POST',
    cookie: userCookie,
    body: { kind: 'work', id: workC.id },
  });
  assert.equal(badUndo.status, 400);
  const restoreC = await api('/api/undo', {
    method: 'POST',
    cookie: adminCookie,
    body: { kind: 'work', id: workC.id },
  });
  assert.equal(restoreC.status, 200);
});

test('4. 媒体分发与 HTTP Range 206，私有作品对访客严格拦截', async () => {
  const assetId = workA.assets[0].id;
  const mediaPath = workA.assets[0].url;

  const full = await fetch(`${base}${mediaPath}`);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'image/png');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), VALID_PNG);

  const partial = await fetch(`${base}${mediaPath}`, { headers: { Range: 'bytes=0-15' } });
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), `bytes 0-15/${VALID_PNG.length}`);
  assert.equal(partial.headers.get('content-length'), '16');
  assert.deepEqual(Buffer.from(await partial.arrayBuffer()), VALID_PNG.subarray(0, 16));

  const privUpload = await uploadBinary({
    buffer: VALID_PNG,
    filename: 'private.png',
    cookie: adminCookie,
  });
  assert.equal(privUpload.status, 201, `private asset upload failed: ${privUpload.text}`);
  privateAsset = privUpload.json;

  const createP = await api('/api/works', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      kind: 'image',
      title: 'Works 私有作品 P',
      visibility: 'private',
      assets: [
        {
          role: 'main',
          storageName: privateAsset.storageName,
          originalName: privateAsset.originalName,
          mime: privateAsset.mime,
        },
      ],
    },
  });
  assert.equal(createP.status, 201, `create private work failed: ${createP.text}`);
  workP = createP.json.work;
  const privAssetId = workP.assets[0].id;
  const privMediaPath = workP.assets[0].url;

  for (const cookie of [null, userCookie]) {
    const label = cookie ? 'non-admin' : 'anonymous';
    const media = await fetch(`${base}${privMediaPath}`, {
      headers: cookie ? { Cookie: cookie } : {},
    });
    assert.ok([403, 404].includes(media.status), `${label} private media must be blocked`);
    assert.equal((await api(`/api/works/${workP.id}`, { cookie })).status, 404);
    assert.equal((await api(`/w/${workP.id}`, { cookie })).status, 404);
  }

  const guestList = await api('/api/works?limit=60');
  assert.equal(
    guestList.json.works.some((w) => w.id === workP.id),
    false,
    'private work must not leak in guest listing'
  );

  const adminMedia = await fetch(`${base}${privMediaPath}`, { headers: { Cookie: adminCookie } });
  assert.equal(adminMedia.status, 200, 'admin should still read private media');
  assert.deepEqual(Buffer.from(await adminMedia.arrayBuffer()), VALID_PNG);
});

test('5. 分享短链 GET /w/:id 返回安全 HTML（OG + meta refresh，零内联 script）', async () => {
  const res = await api(`/w/${workA.id}`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(res.headers.get('content-security-policy') || '', /script-src 'self'/);
  assert.ok(res.text.includes('<meta property="og:type" content="article" />'));
  assert.ok(res.text.includes('<meta property="og:title"'));
  assert.ok(res.text.includes('<meta property="og:description"'));
  assert.ok(res.text.includes(`<meta property="og:url" content="${base}/w/${workA.id}" />`));
  assert.ok(res.text.includes(`${base}/media/works/`), 'og:image should point to the work cover');
  assert.ok(res.text.includes(`<meta http-equiv="refresh" content="0;url=/#works/${workA.id}" />`));
  assert.ok(!/<script[\s>]/i.test(res.text), 'share HTML must not contain any inline <script>');

  // 恶意标题也必须被 HTML 转义，不能注入内联脚本
  const hostile = await api('/api/works', {
    method: 'POST',
    cookie: adminCookie,
    body: {
      kind: 'script',
      title: '<script>alert("xss")</script> 注入测试',
      summary: '" onmouseover="alert(1)',
      visibility: 'unlisted',
    },
  });
  assert.equal(hostile.status, 201, `hostile work creation failed: ${hostile.text}`);
  const hostileHtml = await api(`/w/${hostile.json.work.id}`);
  assert.equal(hostileHtml.status, 200);
  assert.ok(hostileHtml.text.includes('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;'));
  assert.ok(!/<script[\s>]/i.test(hostileHtml.text), 'hostile title must not produce inline <script>');
  assert.ok(!hostileHtml.text.includes('onmouseover="alert(1)"'));

  assert.equal((await api('/w/99999999')).status, 404);
  assert.equal((await api(`/w/${workP.id}`)).status, 404);
});
