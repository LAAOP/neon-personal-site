import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config, DEFAULT_ADMIN_PASSWORD, ROOT_DIR } from './config.js';
import { closeDb } from './db/index.js';
import { initDatabase, verifyPassword } from './db/init.js';
import { scheduleDailyBackup } from './db/backup.js';
import { attachUser } from './middleware/auth.js';
import {
  computeAssetVersion,
  createIndexHtmlSender,
  createStaticCompressMiddleware,
  createSwSender,
  resolvePublicCacheControl,
} from './middleware/compress.js';
import authRoutes from './routes/auth.js';
import accountRoutes from './routes/account.js';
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
import playersRoutes from './routes/players.js';
import notificationsRoutes from './routes/notifications.js';
import telemetryRoutes, { flushPendingPageViews, scheduleTelemetryCleanup } from './routes/telemetry.js';
import { gameOgRouter, gardenApiRouter, ossOgRouter, seoFeedRouter } from './routes/growth.js';
import foundryRoutes, { foundryEnabledGuard, foundryJsonErrorHandler } from './routes/foundry.js';
import { syncBuiltinGames } from './utils/arcade.js';

export function createApp({
  attachUserMiddleware = attachUser,
  assetVersion: customAssetVersion,
} = {}) {
  const publicDir = path.join(ROOT_DIR, 'public');
  const indexPath = path.join(publicDir, 'index.html');
  const uploadsDir = path.join(ROOT_DIR, 'data', 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });

  const assetVersion = customAssetVersion || computeAssetVersion(ROOT_DIR, publicDir);
  const sendVersionedIndexHtml = createIndexHtmlSender(indexPath, assetVersion);
  const swPath = path.join(publicDir, 'sw.js');
  const sendVersionedSw = createSwSender(swPath, assetVersion);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.locals.assetVersion = assetVersion;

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
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob:; font-src 'self' data:; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    );
    next();
  });

  // NEON FOUNDRY 底座路由（必须先于全局 8mb json 解析：未配置令牌返回 404、512KB 体限制与 413 提示、站长 Session 鉴权）
  app.use(
    '/api/foundry',
    foundryEnabledGuard,
    express.json({ limit: '512kb' }),
    foundryJsonErrorHandler,
    attachUserMiddleware,
    foundryRoutes
  );

  app.use(express.json({ limit: '8mb' }));

  // 托管用户上传图片目录（静态资源，不经过 attachUser 鉴权与数据库查询）
  app.use(
    '/uploads',
    (_req, res, next) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      next();
    },
    express.static(uploadsDir, { maxAge: '7d' })
  );

  // 仅在需要用户身份的路由挂载 attachUser（避免静态资源触发 HMAC 校验与 SQLite 查询）
  app.use('/api', attachUserMiddleware);
  app.use('/api', healthRoutes);
  app.use('/api/auth', authRoutes);
  app.use('/api/account', accountRoutes);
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
  app.use('/api/players', playersRoutes);
  app.use('/api/notifications', notificationsRoutes);
  app.use('/api/telemetry', telemetryRoutes);
  app.use('/api/garden', gardenApiRouter);

  // 隔离托管游戏厅静态资源（位于 express.static(publicDir) 之前，使用专属安全响应头，不经过 attachUser）
  app.use('/play', arcadePlayRouter);

  // 作品/游戏/开源分享 OG 元数据短链（meta refresh 跳转，零内联脚本）与 RSS / robots / sitemap
  app.use('/w', attachUserMiddleware, worksOgRouter);
  app.use('/g', gameOgRouter);
  app.use('/o', ossOgRouter);
  app.use('/', seoFeedRouter);

  // 带权限校验与 Range 支持的作品媒体输出
  app.use('/media/works', attachUserMiddleware, worksMediaRouter);
  app.use('/media', (_req, res) => {
    res.status(404).end();
  });

  // 首页与 index.html：注入 ?v=ASSET_VERSION、no-cache + ETag + br/gzip，且不经过 attachUser
  app.get(['/', '/index.html'], sendVersionedIndexHtml);
  // Service Worker：注入 ASSET_VERSION、no-cache + Service-Worker-Allowed: /
  app.get('/sw.js', sendVersionedSw);

  // 静态前端资源：先走零依赖文本压缩与缓存中间件，其余（图片/glb/字体/Range 等）交给 express.static
  app.use(createStaticCompressMiddleware(publicDir));
  app.use(
    express.static(publicDir, {
      index: false,
      extensions: ['html'],
      setHeaders: (res, filePath) => {
        const relPosix = path.relative(publicDir, filePath).split(path.sep).join('/');
        res.setHeader('Cache-Control', resolvePublicCacheControl(relPosix, res.req));
      },
    })
  );

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API 接口不存在' });
  });

  // SPA 兜底：不依赖 req.user，直接返回带版本号与压缩的 index.html
  app.get('*', sendVersionedIndexHtml);

  app.use((err, _req, res, _next) => {
    console.error('[ServerError]', err);
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: '上传文件过大，请控制在 5 MB 以内' });
    }
    return res.status(500).json({ error: '服务器内部错误' });
  });

  return app;
}

const isMainEntry =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMainEntry) {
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
  scheduleTelemetryCleanup();

  const app = createApp();
  const server = app.listen(config.port, config.host, () => {
    console.log(
      `[personal-site] running at http://${config.host}:${config.port} (DB: ${config.dbPath}, assetVersion: ${app.locals.assetVersion})`
    );
  });
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;

  function shutdown(signal) {
    console.log(`[personal-site] received ${signal}, shutting down...`);
    try {
      flushPendingPageViews();
    } catch {
      // ignore flush errors during shutdown
    }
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
}
