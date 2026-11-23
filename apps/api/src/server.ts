import fastifyStatic from '@fastify/static';
import type { LocalStorageDriver, Pool } from '@shiqu/core';
import Fastify, { type FastifyInstance } from 'fastify';
import { hasWebBuild, type ApiConfig } from './config.js';
import { registerHealth } from './routes/health.js';

export interface AppContext {
  config: ApiConfig;
  pool: Pool;
  storage: LocalStorageDriver;
  /** 进程启动时刻，healthz 用来算 uptime */
  startedAt: number;
}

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
    trustProxy: false,
    // JSON body 只用于小请求；文件本体一律走流式，不吃这个上限
    bodyLimit: 1024 * 1024,
  });

  app.addHook('onSend', async (_request, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    return payload;
  });

  await registerHealth(app, ctx);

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
      url.startsWith('/api/') || url === '/healthz' || url.startsWith('/dav') || url.startsWith('/internal/');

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
