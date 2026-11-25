import {
  copyNode,
  createFolder,
  createLock,
  getNodeByPath,
  isInPrivateTree,
  listActiveLocks,
  lockAppliesTo,
  locksAffecting,
  locksInSubtree,
  moveNode,
  putFile,
  refreshLock,
  releaseLock,
  trashNode,
  validateName,
  writeAudit,
  type DavLock,
  type NodeDto,
} from '@shiqu/core';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import type { FastifyInstance, FastifyReply, FastifyRequest, HTTPMethods } from 'fastify';
import { guessMime } from '@shiqu/core';
import { sendContent } from '../lib/content.js';
import { ApiError } from '../lib/http.js';
import { bucketFor, throttle } from '../lib/throttle.js';
import type { AppContext } from '../server.js';
import { requireDavUser } from './auth.js';
import { parseIfTokens, stripAngle } from './if-header.js';
import { davError, davHref, multistatus, type DavEntry, type DavQuota } from './xml.js';
import { lockResponse, parseLockBody, parsePropPatch, parseTimeout, propPatchResponse } from './xml-body.js';

const DAV_METHODS =
  'OPTIONS, GET, HEAD, PROPFIND, PUT, MKCOL, DELETE, MOVE, COPY, PROPPATCH, LOCK, UNLOCK';

const PROTECTED_PROPS = new Set([
  'resourcetype',
  'getcontentlength',
  'getcontenttype',
  'getetag',
  'getlastmodified',
  'creationdate',
  'lockdiscovery',
  'supportedlock',
  'quotausedbytes',
  'quotaavailablebytes',
]);

/** Fastify 的 header 类型可能是 string[]，统一收敛成 string */
function header(request: FastifyRequest, name: string): string | undefined {
  const value = request.headers[name];
  return typeof value === 'string' ? value : undefined;
}

function method(name: string): HTTPMethods {
  return name as unknown as HTTPMethods;
}

function resolvePath(url: string): string {
  const raw = (url.split('?')[0] ?? '/dav').replace(/^\/dav/, '');
  let decoded: string;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    throw new ApiError(400, 'bad_path', '路径编码错误');
  }
  if (!decoded.startsWith('/')) decoded = `/${decoded}`;
  if (decoded.length > 1 && decoded.endsWith('/')) decoded = decoded.slice(0, -1);
  return decoded.normalize('NFC');
}

function splitPath(davPath: string): { parentPath: string; name: string } {
  const index = davPath.lastIndexOf('/');
  // '/a' 的最后一个 '/' 在 0，父目录就是根；只有 '/' 本身没有名字
  if (index < 0) throw new ApiError(403, 'forbidden', '非法路径');
  const name = davPath.slice(index + 1);
  if (!name) throw new ApiError(403, 'forbidden', '不能对根目录执行这个操作');
  return { parentPath: index === 0 ? '/' : davPath.slice(0, index), name };
}

function normalizeMime(name: string, header: string | undefined): string {
  const raw = header?.split(';')[0]?.trim();
  if (!raw) return guessMime(name);
  if (raw.startsWith('text/') && !header?.includes('charset')) return `${raw}; charset=utf-8`;
  return header ?? raw;
}

async function assertUnlocked(
  ctx: AppContext,
  userId: string,
  nodePath: string,
  ifHeader: string | undefined,
): Promise<void> {
  const [affecting, inside] = await Promise.all([
    locksAffecting(ctx.pool, userId, nodePath),
    locksInSubtree(ctx.pool, userId, nodePath),
  ]);
  const locks = [...new Map([...affecting, ...inside].map((lock) => [lock.token, lock])).values()];
  if (locks.length === 0) return;
  const tokens = parseIfTokens(ifHeader);
  const missing = locks.filter((lock) => !tokens.includes(lock.token));
  if (missing.length > 0) {
    throw new ApiError(423, 'locked', `资源被锁定（${missing[0]!.token}），请求需要带 If 头`);
  }
}

function parseDestination(request: FastifyRequest): string {
  const raw = header(request, 'destination');
  if (!raw) throw new ApiError(400, 'missing_destination', 'MOVE/COPY 需要 Destination 头');

  let url: URL;
  try {
    url = new URL(raw, `http://${request.headers.host ?? 'localhost'}`);
  } catch {
    throw new ApiError(400, 'bad_destination', 'Destination 不是合法 URL');
  }

  const expectedHost = request.headers.host;
  if (expectedHost && url.host !== expectedHost) {
    throw new ApiError(502, 'bad_destination', 'Destination 指向了别的服务');
  }
  if (!url.pathname.startsWith('/dav')) {
    throw new ApiError(502, 'bad_destination', 'Destination 不在 /dav 下');
  }
  return resolvePath(url.pathname);
}

function depthOf(request: FastifyRequest, fallback: '0' | 'infinity' | '1'): '0' | 'infinity' | '1' {
  const depth = String(request.headers.depth ?? fallback).toLowerCase();
  if (depth === '0') return '0';
  if (depth === '1') return '1';
  return 'infinity';
}

export async function registerWebdavRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const quotaOf = (user: { quotaBytes: number; usedBytes: number }): DavQuota => ({
    available: user.quotaBytes - user.usedBytes,
    used: user.usedBytes,
  });

  const audit = (userId: string, action: string, target: string, ip?: string): void => {
    void writeAudit(ctx.pool, { userId, action: `dav_${action}`, target, scope: 'webdav', ip });
  };

  // 私密文件树不通过 WebDAV 暴露（短密码只在 Web 会话里解锁）
  const getDavNode = async (userId: string, davPath: string): Promise<NodeDto | null> => {
    const node = await getNodeByPath(ctx.pool, userId, davPath);
    if (!node) return null;
    if (await isInPrivateTree(ctx.pool, userId, node)) return null;
    return node;
  };

  const requireNode = async (userId: string, davPath: string): Promise<NodeDto> => {
    const node = await getDavNode(userId, davPath);
    if (!node) throw new ApiError(404, 'not_found', '文件不存在');
    return node;
  };

  // ---------------- OPTIONS ----------------
  const optionsHandler = async (_request: FastifyRequest, reply: FastifyReply) => {
    reply.header('dav', '1, 2');
    reply.header('ms-author-via', 'DAV');
    reply.header('allow', DAV_METHODS);
    reply.header('public', DAV_METHODS);
    reply.code(200).send();
  };

  // ---------------- PROPFIND ----------------
  const propfindHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const davPath = resolvePath(request.raw.url ?? '/dav');

    const depth = depthOf(request, 'infinity');
    if (depth === 'infinity') {
      return reply.code(403).type('application/xml; charset=utf-8').send(davError('propfind-finite-depth'));
    }

    const node = await getDavNode(user.id, davPath);
    if (!node) {
      return reply.code(404).type('application/xml; charset=utf-8').send(davError('not-found'));
    }

    const nodes: NodeDto[] = [node];
    if (depth === '1' && node.isDir) {
      // 一条 SQL 查整层，不做 N+1
      const { listChildren } = await import('@shiqu/core');
      nodes.push(...(await listChildren(ctx.pool, user.id, node.id)));
    }

    const activeLocks = await listActiveLocks(ctx.pool, user.id);
    const entries: DavEntry[] = nodes.map((item) => ({
      node: item,
      quota: quotaOf(user),
      locks: activeLocks.filter((lock) => lockAppliesTo(lock, item.path)),
    }));

    return reply.code(207).type('application/xml; charset=utf-8').send(multistatus(entries));
  };

  // ---------------- GET / HEAD ----------------
  const getHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const node = await requireNode(user.id, resolvePath(request.raw.url ?? '/dav'));

    if (node.isDir) {
      reply.header('allow', 'OPTIONS, PROPFIND');
      return reply.code(405).send();
    }
    if (!node.contentHash) throw new ApiError(500, 'missing_hash', '节点缺少内容哈希');

    const limit = ctx.config.downloadLimitBps;
    const throttleFn =
      limit > 0
        ? (stream: NodeJS.ReadableStream) => throttle(stream as never, bucketFor(`user:${user.id}`, limit))
        : undefined;

    return sendContent(
      ctx.storage,
      request,
      reply,
      {
        name: node.name,
        mime: node.mime,
        contentHash: node.contentHash,
        updatedAt: node.updatedAt,
      },
      { throttle: throttleFn },
    );
  };

  // ---------------- PUT ----------------
  const putHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const davPath = resolvePath(request.raw.url ?? '/dav');
    const { parentPath, name } = splitPath(davPath);
    const safeName = validateName(name);

    const parent = await getDavNode(user.id, parentPath);
    if (!parent || !parent.isDir) throw new ApiError(409, 'conflict', '父目录不存在');

    const existing = await getDavNode(user.id, davPath);
    if (existing?.isDir) throw new ApiError(405, 'is_directory', '不能对目录 PUT');

    await assertUnlocked(ctx, user.id, davPath, header(request, 'if'));

    const stagingDir = path.join(ctx.storage.paths.staging, 'dav');
    await mkdir(stagingDir, { recursive: true });
    const stagingFile = path.join(stagingDir, `${randomUUID()}.part`);

    const hash = createHash('sha256');
    let size = 0;
    const out = createWriteStream(stagingFile);
    const body = request.body;

    try {
      if (typeof body === 'string') {
        const buffer = Buffer.from(body, 'utf8');
        size = buffer.length;
        hash.update(buffer);
        out.write(buffer);
      } else if (Buffer.isBuffer(body)) {
        size = body.length;
        hash.update(body);
        out.write(body);
      } else if (body && typeof (body as { pipe?: unknown }).pipe === 'function') {
        for await (const chunk of body as NodeJS.ReadableStream) {
          const buffer = chunk as Buffer;
          size += buffer.length;
          hash.update(buffer);
          if (!out.write(buffer)) await once(out, 'drain');
        }
      }
    } catch (err) {
      out.destroy();
      await rm(stagingFile, { force: true }).catch(() => {});
      throw err;
    }
    await new Promise<void>((resolve, reject) => {
      out.end(() => resolve());
      out.on('error', reject);
    });

    const sha256 = hash.digest('hex');
    const mime = normalizeMime(safeName, header(request, 'content-type'));

    try {
      const result = await putFile(ctx.pool, ctx.storage, {
        userId: user.id,
        parentId: parent.id,
        parentPath: parent.path,
        name: safeName,
        stagingPath: stagingFile,
        size,
        sha256,
        mime,
      });
      audit(user.id, 'put', davPath, request.ip);
      return reply.code(result.created ? 201 : 204).send();
    } catch (err) {
      await rm(stagingFile, { force: true }).catch(() => {});
      throw err;
    }
  };

  // ---------------- MKCOL ----------------
  const mkcolHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const davPath = resolvePath(request.raw.url ?? '/dav');
    const { parentPath, name } = splitPath(davPath);

    const existing = await getDavNode(user.id, davPath);
    if (existing) throw new ApiError(405, 'exists', '已经存在同名条目');

    const length = Number(header(request, 'content-length') ?? '0');
    if (Number.isFinite(length) && length > 0) {
      throw new ApiError(415, 'body_not_allowed', 'MKCOL 不接受请求体');
    }

    const parent = await getDavNode(user.id, parentPath);
    if (!parent || !parent.isDir) throw new ApiError(409, 'conflict', '父目录不存在');

    await assertUnlocked(ctx, user.id, davPath, header(request, 'if'));
    await createFolder(ctx.pool, { userId: user.id, parentId: parent.id, name });
    audit(user.id, 'mkcol', davPath, request.ip);

    return reply.code(201).send();
  };

  // ---------------- DELETE ----------------
  const deleteHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const davPath = resolvePath(request.raw.url ?? '/dav');
    if (davPath === '/') throw new ApiError(403, 'forbidden', '不能删除根目录');

    const node = await requireNode(user.id, davPath);
    await assertUnlocked(ctx, user.id, davPath, header(request, 'if'));
    // 集合一律递归（RFC 4918 §9.6.1），忽略 Depth
    await trashNode(ctx.pool, { userId: user.id, nodeId: node.id });
    audit(user.id, 'delete', davPath, request.ip);

    return reply.code(204).send();
  };

  // ---------------- MOVE ----------------
  const moveHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const sourcePath = resolvePath(request.raw.url ?? '/dav');
    const destPath = parseDestination(request);

    if (sourcePath === '/' || destPath === '/') throw new ApiError(403, 'forbidden', '不能移动根目录');

    const source = await requireNode(user.id, sourcePath);
    if (destPath === sourcePath) throw new ApiError(403, 'forbidden', '源和目标相同');
    if (destPath.startsWith(`${sourcePath}/`)) throw new ApiError(409, 'conflict', '不能移动到自己的子目录');

    const { parentPath, name } = splitPath(destPath);
    const destParent = await getDavNode(user.id, parentPath);
    if (!destParent || !destParent.isDir) throw new ApiError(409, 'conflict', '目标目录不存在');

    await assertUnlocked(ctx, user.id, sourcePath, header(request, 'if'));
    await assertUnlocked(ctx, user.id, destPath, header(request, 'if'));

    const existing = await getDavNode(user.id, destPath);
    if (existing) {
      if (String(header(request, 'overwrite') ?? 'T').toUpperCase() === 'F') {
        throw new ApiError(412, 'precondition_failed', '目标已存在且 Overwrite: F');
      }
      if (existing.id === source.id) throw new ApiError(403, 'forbidden', '源和目标相同');
      await trashNode(ctx.pool, { userId: user.id, nodeId: existing.id });
    }

    await moveNode(ctx.pool, {
      userId: user.id,
      nodeId: source.id,
      parentId: destParent.id,
      name,
    });

    audit(user.id, 'move', `${sourcePath} → ${destPath}`, request.ip);
    return reply.code(existing ? 204 : 201).send();
  };

  // ---------------- COPY ----------------
  const copyHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const sourcePath = resolvePath(request.raw.url ?? '/dav');
    const destPath = parseDestination(request);

    if (sourcePath === '/' || destPath === '/') throw new ApiError(403, 'forbidden', '不能复制根目录');
    if (destPath === sourcePath) throw new ApiError(403, 'forbidden', '源和目标相同');
    if (destPath.startsWith(`${sourcePath}/`)) throw new ApiError(409, 'conflict', '不能复制到自己的子目录');

    const source = await requireNode(user.id, sourcePath);
    const depth = depthOf(request, 'infinity');
    if (source.isDir && depth === '1') throw new ApiError(400, 'bad_depth', '集合的 COPY 只支持 Depth 0 或 infinity');

    const { parentPath, name: destName } = splitPath(destPath);
    const destParent = await getDavNode(user.id, parentPath);
    if (!destParent || !destParent.isDir) throw new ApiError(409, 'conflict', '目标目录不存在');

    await assertUnlocked(ctx, user.id, destPath, header(request, 'if'));

    const existing = await getDavNode(user.id, destPath);
    if (existing) {
      if (String(header(request, 'overwrite') ?? 'T').toUpperCase() === 'F') {
        throw new ApiError(412, 'precondition_failed', '目标已存在且 Overwrite: F');
      }
      if (existing.id === source.id) throw new ApiError(403, 'forbidden', '源和目标相同');
      await trashNode(ctx.pool, { userId: user.id, nodeId: existing.id });
    }

    if (source.isDir && depth === '0') {
      // Depth: 0 只复制集合本身
      await createFolder(ctx.pool, { userId: user.id, parentId: destParent.id, name: destName });
      return reply.code(existing ? 204 : 201).send();
    }

    await copyNode(ctx.pool, ctx.storage, {
      userId: user.id,
      source,
      destParentId: destParent.id,
      destPath,
    });

    audit(user.id, 'copy', `${sourcePath} → ${destPath}`, request.ip);
    return reply.code(existing ? 204 : 201).send();
  };

  // ---------------- PROPPATCH ----------------
  const proppatchHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const davPath = resolvePath(request.raw.url ?? '/dav');
    const node = await requireNode(user.id, davPath);
    await assertUnlocked(ctx, user.id, davPath, header(request, 'if'));

    const xml = typeof request.body === 'string' ? request.body : '';
    const { set, remove } = parsePropPatch(xml);

    const ok: string[] = [];
    const forbidden: string[] = [];
    const patch: Record<string, string | null> = {};

    for (const [key, value] of Object.entries(set)) {
      if (PROTECTED_PROPS.has(key.toLowerCase())) {
        forbidden.push(key);
      } else {
        patch[key] = value;
        ok.push(key);
      }
    }
    for (const key of remove) {
      if (PROTECTED_PROPS.has(key.toLowerCase())) forbidden.push(key);
      else {
        patch[key] = null;
        ok.push(key);
      }
    }

    if (ok.length > 0) {
      await ctx.pool.query(
        `update nodes
            set props = (
              select jsonb_object_agg(key, value)
                from jsonb_each(coalesce(props, '{}'::jsonb) || $2::jsonb)
               where value <> 'null'::jsonb
            )
          where id = $1`,
        [node.id, JSON.stringify(patch)],
      );
    }

    return reply
      .code(207)
      .type('application/xml; charset=utf-8')
      .send(propPatchResponse(davHref(node.path, node.isDir), ok, forbidden));
  };

  // ---------------- LOCK ----------------
  const lockHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const davPath = resolvePath(request.raw.url ?? '/dav');
    const node = await requireNode(user.id, davPath);
    const xml = typeof request.body === 'string' ? request.body : '';

    // 无 body 的 LOCK + If 头 = 刷新
    const refreshTokens = parseIfTokens(header(request, 'if'));
    if (!xml.trim() && refreshTokens.length > 0) {
      const ttl = parseTimeout(header(request, 'timeout'), 1800);
      const refreshed = await refreshLock(ctx.pool, user.id, refreshTokens[0]!, ttl);
      if (!refreshed) throw new ApiError(412, 'lock_not_found', '锁不存在或已过期');
      reply.header('lock-token', `<${refreshed.token}>`);
      return reply.code(200).type('application/xml; charset=utf-8').send(lockResponse(refreshed, davHref(node.path, node.isDir)));
    }

    const conflicts = [
      ...(await locksInSubtree(ctx.pool, user.id, davPath)),
      ...(await locksAffecting(ctx.pool, user.id, davPath)),
    ];
    if (conflicts.length > 0) throw new ApiError(423, 'locked', '资源已被锁定');

    const depth = depthOf(request, 'infinity');
    const ttl = parseTimeout(header(request, 'timeout'), 1800);
    const { owner } = parseLockBody(xml);
    const lock = await createLock(ctx.pool, {
      nodeId: node.id,
      nodePath: davPath,
      depth: depth === 'infinity' ? -1 : 0,
      owner,
      ttlSeconds: ttl,
    });

    reply.header('lock-token', `<${lock.token}>`);
    return reply.code(200).type('application/xml; charset=utf-8').send(lockResponse(lock, davHref(node.path, node.isDir)));
  };

  // ---------------- UNLOCK ----------------
  const unlockHandler = async (request: FastifyRequest, reply: FastifyReply) => {
    const user = requireDavUser(request);
    const raw = request.headers['lock-token'];
    if (typeof raw !== 'string' || !raw.trim()) {
      throw new ApiError(400, 'missing_lock_token', 'UNLOCK 需要 Lock-Token 头');
    }
    const token = stripAngle(raw);
    const removed = await releaseLock(ctx.pool, user.id, token);
    if (!removed) throw new ApiError(409, 'lock_not_found', '锁不存在或已被释放');
    return reply.code(204).send();
  };

  for (const url of ['/dav', '/dav/*']) {
    app.route({ method: method('OPTIONS'), url, handler: optionsHandler });
    app.route({ method: method('PROPFIND'), url, handler: propfindHandler });
    app.route({ method: 'GET', url, handler: getHandler });
    app.route({ method: 'HEAD', url, handler: getHandler });
    app.route({ method: 'PUT', url, handler: putHandler });
    app.route({ method: method('MKCOL'), url, handler: mkcolHandler });
    app.route({ method: 'DELETE', url, handler: deleteHandler });
    app.route({ method: method('MOVE'), url, handler: moveHandler });
    app.route({ method: method('COPY'), url, handler: copyHandler });
    app.route({ method: method('PROPPATCH'), url, handler: proppatchHandler });
    app.route({ method: method('LOCK'), url, handler: lockHandler });
    app.route({ method: method('UNLOCK'), url, handler: unlockHandler });
  }
}
