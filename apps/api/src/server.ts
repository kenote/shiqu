import fastifyStatic from '@fastify/static';
import {
  CookieError,
  ImportError,
  InvalidNameError,
  NodeError,
  ShareError,
  UploadError,
  type LocalStorageDriver,
  type Pool,
} from '@shiqu/core';
import Fastify, { type FastifyError, type FastifyInstance } from 'fastify';
import { hasWebBuild, type ApiConfig } from './config.js';
import { ApiError } from './lib/http.js';
import { registerAuth } from './plugins/auth.js';
import { registerAppPasswordRoutes } from './routes/app-passwords.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerInviteRoutes } from './routes/invites.js';
import { registerPrivateRoutes } from './routes/private.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerContentRoutes } from './routes/content.js';
import { registerCookieRoutes } from './routes/cookies.js';
import { registerHealth } from './routes/health.js';
import { registerMetricsRoute } from './routes/metrics.js';
import { registerNodeRoutes } from './routes/nodes.js';
import { registerDownloadRoutes } from './routes/downloads.js';
import { registerShareRoutes } from './routes/shares.js';
import { registerSystemRoutes } from './routes/system.js';
import { registerDavAuth } from './webdav/auth.js';
import { registerWebdavRoutes } from './webdav/routes.js';
import { registerTreeRoutes } from './routes/tree.js';
import { registerUploadRoutes } from './routes/uploads.js';

export interface AppContext {
  config: ApiConfig;
  pool: Pool;
  storage: LocalStorageDriver;
  /** 进程启动时刻，healthz 用来算 uptime */
  startedAt: number;
}

const UPLOAD_CODE_STATUS: Record<string, number> = {
  not_found: 404,
  expired: 410,
  bad_state: 409,
  chunk_out_of_range: 400,
  chunk_size_mismatch: 400,
  incomplete: 400,
  checksum_mismatch: 400,
  quota_exceeded: 507,
  disk_full: 507,
};

const APP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "frame-src 'self' blob:",
  "worker-src 'self' blob:",
  "child-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "manifest-src 'self'",
].join('; ');

export async function buildApp(ctx: AppContext): Promise<FastifyInstance> {
  const app = Fastify({
    logger: {
      level: ctx.config.logLevel,
      ...(ctx.config.env === 'development'
        ? {
            transport: {
              target: 'pino-pretty',
              options: { translateTime: 'HH:MM:ss', ignore: 'pid,hostname' },
            },
          }
        : {}),
    },
    trustProxy: ctx.config.trustProxy,
    // 自动生成的 HEAD 路由会重写 content-length；文件内容接口要自己控制，见 content.ts
    exposeHeadRoutes: false,
    // 只限制 JSON 之类的普通请求；分片走自定义流式解析器，不受这个值约束
    bodyLimit: 1024 * 1024,
  });

  // Fastify 默认只认标准 HTTP 动词；WebDAV 的动词需要显式登记（它们都在 http.METHODS 里）
  app.addHttpMethod('PROPFIND', { hasBody: false });
  app.addHttpMethod('MKCOL', { hasBody: false });
  app.addHttpMethod('MOVE', { hasBody: false });
  app.addHttpMethod('COPY', { hasBody: false });
  app.addHttpMethod('PROPPATCH', { hasBody: true });
  app.addHttpMethod('LOCK', { hasBody: true });
  app.addHttpMethod('UNLOCK', { hasBody: false });

  app.addHook('onSend', async (request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    // 同源 iframe 要允许（PDF 预览），但页面本身不允许被别的站嵌
    reply.header('x-frame-options', 'SAMEORIGIN');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    if (request.protocol === 'https') {
      reply.header('strict-transport-security', 'max-age=31536000; includeSubDomains');
    }

    // 前端壳 / 静态资源的缓存策略：
    // - index.html（含 SPA 兜底）必须每次回源，否则发版后用户长时间看到旧界面
    // - /assets/ 下是带内容 hash 的产物，可以一年不变
    // - 其余静态文件（favicon 等）短缓存
    const url = request.raw.url ?? '/';
    const apiLike =
      url.startsWith('/api/') ||
      url.startsWith('/dav') ||
      url.startsWith('/healthz') ||
      url.startsWith('/internal/');
    if (!apiLike) {
      const type = String(reply.getHeader('content-type') ?? '');
      if (type.includes('text/html')) {
        reply.header('cache-control', 'no-store');
        reply.header('content-security-policy', APP_CSP);
      } else if (url.startsWith('/assets/')) {
        reply.header('cache-control', 'public, max-age=31536000, immutable');
      } else if (type) {
        reply.header('cache-control', 'public, max-age=3600');
      }
    }

    return payload;
  });

  // 分片请求体是裸字节流：直接把 raw stream 交给 handler，不缓冲
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => {
    done(null, payload);
  });

  // WebDAV 的 XML 体（PROPPATCH / LOCK）按字符串收，限制 256KB
  app.addContentTypeParser(
    ['text/xml', 'application/xml'],
    { parseAs: 'string', bodyLimit: 256 * 1024 },
    (_request, body, done) => done(null, body),
  );

  // 其余类型一律当裸流（WebDAV PUT 会用各种 Content-Type）
  app.addContentTypeParser('*', (_request, payload, done) => {
    done(null, payload);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    if (error instanceof ApiError) {
      return reply.code(error.status).send({ error: error.code, message: error.message, detail: error.detail });
    }
    if (error instanceof UploadError) {
      const status = UPLOAD_CODE_STATUS[error.code] ?? 400;
      return reply
        .code(status)
        .send({ error: error.code, message: error.message, detail: error.detail });
    }
    if (error instanceof ImportError) {
      const status = error.code === 'name_taken' ? 409 : error.code === 'parent_not_found' ? 404 : 400;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof CookieError) {
      return reply.code(error.code === 'too_large' ? 413 : 400).send({ error: error.code, message: error.message });
    }
    if (error instanceof NodeError) {
      const status =
        error.code === 'not_found'
          ? 404
          : error.code === 'name_taken' ||
                error.code === 'cycle' ||
                error.code === 'restore_conflict' ||
                error.code === 'in_share'
            ? 409
            : 400;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof ShareError) {
      const status = error.code === 'not_found' ? 404 : error.code === 'in_share' ? 409 : 400;
      return reply.code(status).send({ error: error.code, message: error.message });
    }
    if (error instanceof InvalidNameError) {
      return reply.code(400).send({ error: 'invalid_name', message: error.message });
    }
    if ((error as { code?: string }).code === '23505') {
      return reply.code(409).send({ error: 'conflict', message: '同名文件已存在' });
    }
    if ((error as { statusCode?: number }).statusCode === 400) {
      return reply.code(400).send({ error: 'bad_request', message: error.message });
    }

    request.log.error({ err: error }, '未处理的错误');
    return reply.code(500).send({ error: 'internal', message: '服务器内部错误' });
  });

  await registerAuth(app, ctx);
  await registerDavAuth(app, ctx);
  await registerHealth(app, ctx);
  await registerMetricsRoute(app, ctx);
  await registerAuthRoutes(app, ctx);
  await registerAdminRoutes(app, ctx);
  await registerInviteRoutes(app, ctx);
  await registerPrivateRoutes(app, ctx);
  await registerAppPasswordRoutes(app, ctx);
  await registerCookieRoutes(app, ctx);
  await registerSystemRoutes(app, ctx);
  await registerNodeRoutes(app, ctx);
  await registerUploadRoutes(app, ctx);
  await registerTreeRoutes(app, ctx);
  await registerShareRoutes(app, ctx);
  await registerDownloadRoutes(app, ctx);
  await registerWebdavRoutes(app, ctx);
  await registerContentRoutes(app, ctx);

  const web = hasWebBuild(ctx.config.webDir);
  if (web) {
    await app.register(fastifyStatic, {
      root: ctx.config.webDir,
      wildcard: false,
      index: ['index.html'],
      maxAge: '1h',
    });
    app.log.info({ webDir: ctx.config.webDir }, '前端静态资源已挂载');
  } else {
    app.log.warn({ webDir: ctx.config.webDir }, '未找到前端构建产物，只提供 API');
  }

  // SPA 兜底：非 /api、非 /dav 的 GET 一律回 index.html
  app.setNotFoundHandler((request, reply) => {
    const url = request.raw.url ?? '/';
    const isApi =
      url.startsWith('/api/') ||
      url === '/healthz' ||
      url.startsWith('/dav') ||
      url.startsWith('/internal/');

    if (isApi) {
      return reply.code(404).send({
        error: 'not_found',
        message: `没有这个接口：${request.method} ${url}`,
      });
    }
    if (web) return reply.sendFile('index.html');
    return reply
      .code(404)
      .type('text/plain; charset=utf-8')
      .send('石渠 API 已启动，但前端未构建：pnpm --filter @shiqu/web build\n');
  });

  return app;
}
