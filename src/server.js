import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { config, DEFAULT_ADMIN_PASSWORD, ROOT_DIR } from './config.js';
import { closeDb } from './db/index.js';
import { initDatabase, verifyPassword } from './db/init.js';
import { scheduleDailyBackup } from './db/backup.js';
import { attachUser } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import profileRoutes from './routes/profile.js';
import slidesRoutes from './routes/slides.js';
import todosRoutes from './routes/todos.js';
import sparksRoutes from './routes/sparks.js';
import chatRoutes from './routes/chat.js';
import trpgRoutes from './routes/trpg.js';
import guestbookRoutes from './routes/guestbook.js';
import healthRoutes from './routes/health.js';
import worksRoutes, { scheduleWorksCleanup, worksMediaRouter, worksOgRouter } from './routes/works.js';
import arcadeRoutes, { arcadePlayRouter } from './routes/arcade.js';
import ossRoutes from './routes/oss.js';
import loungeRoutes from './routes/lounge.js';
import { syncBuiltinGames } from './utils/arcade.js';

const db = initDatabase();
const adminAccount = db
  .prepare("SELECT username, password_hash FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1")
  .get();
if (adminAccount && verifyPassword(DEFAULT_ADMIN_PASSWORD, adminAccount.password_hash)) {
  console.warn(
    `\n[SECURITY WARNING] ⚠ 管理员账号 (${adminAccount.username}) 仍在使用默认密码 (${DEFAULT_ADMIN_PASSWORD})，存在高危安全风险！请立即登录后在个人账号中心修改密码。\n`
  );
}
syncBuiltinGames(db);
scheduleDailyBackup();
scheduleWorksCleanup();

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy);

app.use(express.json({ limit: '8mb' }));
app.use(attachUser);

// 安全响应头与 CSP（遵循评审 5.3 P0 & P2）
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (config.hstsEnabled) {
    res.setHeader('Strict-Transport-Security', 'max-age=15552000');
  }
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
  );
  next();
});

// 托管用户上传图片目录
const uploadsDir = path.join(ROOT_DIR, 'data', 'uploads');
fs.mkdirSync(uploadsDir, { recursive: true });
app.use(
  '/uploads',
  (_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  },
  express.static(uploadsDir, { maxAge: '7d' })
);

// API 路由
app.use('/api', healthRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/profile', profileRoutes);
app.use('/api/slides', slidesRoutes);
app.use('/api/todos', todosRoutes);
app.use('/api/sparks', sparksRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/trpg', trpgRoutes);
app.use('/api/guestbook', guestbookRoutes);
app.use('/api/works', worksRoutes);
app.use('/api/arcade', arcadeRoutes);
app.use('/api/oss', ossRoutes);
app.use('/api/lounge', loungeRoutes);

// 隔离托管游戏厅静态资源（位于 express.static(publicDir) 之前，使用专属安全响应头）
app.use('/play', arcadePlayRouter);

// 作品分享 OG 元数据短链（meta refresh 跳转至 /#works/:id，零内联脚本）
app.use('/w', worksOgRouter);

// 带权限校验与 Range 支持的作品媒体输出
app.use('/media/works', worksMediaRouter);
app.use('/media', (_req, res) => {
  res.status(404).end();
});

// 静态前端资源
const publicDir = path.join(ROOT_DIR, 'public');
app.use(express.static(publicDir, { extensions: ['html'] }));

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API 接口不存在' });
});

app.get('*', (_req, res) => {
  res.sendFile(path.join(publicDir, 'index.html'));
});

app.use((err, _req, res, _next) => {
  console.error('[ServerError]', err);
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: '上传文件过大，请控制在 5 MB 以内' });
  }
  return res.status(500).json({ error: '服务器内部错误' });
});

const server = app.listen(config.port, config.host, () => {
  console.log(
    `[personal-site] running at http://${config.host}:${config.port} (DB: ${config.dbPath})`
  );
});
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

function shutdown(signal) {
  console.log(`[personal-site] received ${signal}, shutting down...`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => {
    closeDb();
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
