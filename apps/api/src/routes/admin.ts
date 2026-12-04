import {
  createInvite,
  createUser,
  deleteAuditLogs,
  deleteUserData,
  findUserByEmail,
  findUserById,
  isOwner,
  listAuditAll,
  listInvites,
  revokeInvite,
  setPassword,
  setQuota,
  UserDataError,
  writeAudit,
  type InviteRow,
} from '@shiqu/core';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { passwordProblem } from '../lib/password-policy.js';
import { requireUser } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GB = 1024 ** 3;

interface AdminUserRow {
  id: string;
  email: string;
  is_owner: boolean;
  disabled_at: Date | null;
  quota_bytes: string;
  used_bytes: string;
  created_at: Date;
  last_login_at: Date | null;
  share_count: number;
}

export async function registerAdminRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const requireOwner = async (request: FastifyRequest): Promise<{ id: string; email: string }> => {
    const user = requireUser(request);
    if (!(await isOwner(ctx.pool, user.id))) {
      throw new ApiError(403, 'forbidden', '只有系统所有者可以管理用户');
    }
    return user;
  };

  const inviteDto = (invite: InviteRow) => ({
    id: invite.id,
    creatorEmail: invite.creatorEmail ?? null,
    quotaBytes: invite.quotaBytes ?? ctx.config.defaultQuotaBytes,
    maxUses: invite.maxUses,
    usedCount: invite.usedCount,
    expiresAt: invite.expiresAt.toISOString(),
    revokedAt: invite.revokedAt ? invite.revokedAt.toISOString() : null,
    createdAt: invite.createdAt.toISOString(),
    lastUsedAt: invite.lastUsedAt ? invite.lastUsedAt.toISOString() : null,
    status: invite.revokedAt
      ? 'revoked'
      : invite.expiresAt.getTime() <= Date.now()
        ? 'expired'
        : invite.usedCount >= invite.maxUses
          ? 'used'
          : 'active',
  });

  app.get('/api/v1/admin/users', async (request) => {
    await requireOwner(request);
    const { rows } = await ctx.pool.query<AdminUserRow>(
      `select u.id, u.email, u.is_owner, u.disabled_at, u.quota_bytes, u.used_bytes, u.created_at,
              (select max(a.at) from audit_log a where a.user_id = u.id and a.action = 'login') as last_login_at,
              (select count(*)::int from shares s where s.user_id = u.id and s.revoked_at is null) as share_count
         from users u
        order by u.created_at asc`,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        email: row.email,
        isOwner: row.is_owner,
        disabled: row.disabled_at !== null,
        quotaBytes: Number(row.quota_bytes),
        usedBytes: Number(row.used_bytes),
        createdAt: row.created_at.toISOString(),
        lastLoginAt: row.last_login_at ? row.last_login_at.toISOString() : null,
        shareCount: row.share_count,
      })),
    };
  });

  app.get('/api/v1/admin/audit', async (request) => {
    await requireOwner(request);
    const query = request.query as { limit?: string; offset?: string; userId?: string; action?: string; q?: string } | undefined;
    const limit = Number(query?.limit ?? '50');
    const offset = Number(query?.offset ?? '0');
    const userId = query?.userId ? assertUuid(query.userId, 'userId') : null;
    const action = query?.action && /^[a-z0-9_]{1,64}$/.test(query.action) ? query.action : null;
    const q = typeof query?.q === 'string' && query.q.trim() ? query.q.trim().slice(0, 100) : null;
    const result = await listAuditAll(ctx.pool, {
      userId,
      action,
      q,
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return { ...result, limit: Math.min(Math.max(Number.isFinite(limit) ? limit : 50, 1), 200), offset: Math.max(Number.isFinite(offset) ? offset : 0, 0) };
  });

  app.delete('/api/v1/admin/audit', async (request) => {
    const owner = await requireOwner(request);
    const body = request.body as
      | { userId?: unknown; action?: unknown; before?: unknown }
      | undefined;
    const userId =
      typeof body?.userId === 'string' && body.userId ? assertUuid(body.userId, 'userId') : null;
    const action =
      typeof body?.action === 'string' && body.action && /^[a-z0-9_]{1,64}$/.test(body.action)
        ? body.action
        : null;
    let before: Date | null = null;
    if (typeof body?.before === 'string' && body.before.trim()) {
      const parsed = new Date(body.before);
      if (Number.isNaN(parsed.getTime())) {
        throw new ApiError(400, 'bad_request', '截止时间格式不正确');
      }
      before = parsed;
    }
    const deleted = await deleteAuditLogs(ctx.pool, { userId, action, before });
    if (deleted > 0) {
      void writeAudit(ctx.pool, {
        userId: owner.id,
        action: 'audit_cleanup',
        target: `删除 ${deleted} 条日志`,
        scope: 'admin',
        ip: request.ip,
      });
    }
    return { deleted };
  });

  app.post('/api/v1/admin/users', async (request, reply) => {
    const owner = await requireOwner(request);
    const body = request.body as { email?: unknown; password?: unknown; quotaBytes?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    const problem = passwordProblem(password);
    if (problem) throw new ApiError(400, 'weak_password', problem);
    if (await findUserByEmail(ctx.pool, email)) {
      throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
    }

    let quotaBytes = ctx.config.defaultQuotaBytes;
    if (body?.quotaBytes !== undefined) {
      quotaBytes = Number(body.quotaBytes);
      if (!Number.isSafeInteger(quotaBytes) || quotaBytes < GB) {
        throw new ApiError(400, 'bad_request', '配额必须是 ≥1GB 的整数');
      }
      const usage = await ctx.storage.diskUsage();
      if (quotaBytes > usage.totalBytes) {
        throw new ApiError(400, 'too_large', '配额不能超过磁盘总容量');
      }
    }

    const created = await createUser(ctx.pool, { email, password, quotaBytes });
    void writeAudit(ctx.pool, {
      userId: owner.id,
      action: 'user_create',
      target: email,
      scope: 'admin',
      ip: request.ip,
    });
    reply.code(201);
    return { user: { id: created.id, email } };
  });

  app.patch('/api/v1/admin/users/:id', async (request) => {
    const owner = await requireOwner(request);
    const { id } = request.params as { id: string };
    const targetId = assertUuid(id, 'id');
    const target = await findUserById(ctx.pool, targetId);
    if (!target) throw new ApiError(404, 'not_found', '用户不存在');
    if (target.id === owner.id || (await isOwner(ctx.pool, target.id))) {
      throw new ApiError(403, 'owner_protected', '系统所有者账号请在「账号与密码」里修改');
    }

    const body = request.body as
      | { quotaBytes?: unknown; disabled?: unknown; password?: unknown }
      | undefined;
    const wantsQuota = body?.quotaBytes !== undefined;
    const wantsDisabled = body?.disabled !== undefined;
    const wantsPassword = body?.password !== undefined;
    if (!wantsQuota && !wantsDisabled && !wantsPassword) {
      throw new ApiError(400, 'bad_request', '没有要修改的字段');
    }

    if (wantsQuota) {
      const quotaBytes = Number(body?.quotaBytes);
      if (!Number.isSafeInteger(quotaBytes) || quotaBytes < GB) {
        throw new ApiError(400, 'bad_request', '配额必须是 ≥1GB 的整数');
      }
      if (quotaBytes < target.usedBytes) {
        throw new ApiError(409, 'below_usage', `该用户已用 ${target.usedBytes} 字节，配额不能更小`);
      }
      const usage = await ctx.storage.diskUsage();
      if (quotaBytes > usage.totalBytes) {
        throw new ApiError(400, 'too_large', '配额不能超过磁盘总容量');
      }
      await setQuota(ctx.pool, target.id, quotaBytes);
      void writeAudit(ctx.pool, {
        userId: owner.id,
        action: 'user_quota_change',
        target: target.email,
        scope: 'admin',
        ip: request.ip,
      });
    }

    if (wantsDisabled) {
      if (typeof body?.disabled !== 'boolean') {
        throw new ApiError(400, 'bad_request', 'disabled 必须是布尔值');
      }
      await ctx.pool.query('update users set disabled_at = $2 where id = $1', [
        target.id,
        body.disabled ? new Date() : null,
      ]);
      if (body.disabled) {
        // 禁用即踢掉所有会话，并撤销这个用户的公开分享，避免禁用后链接还在外泄
        await ctx.pool.query('delete from sessions where user_id = $1', [target.id]);
        await ctx.pool.query(
          'update shares set revoked_at = now() where user_id = $1 and revoked_at is null',
          [target.id],
        );
      }
      void writeAudit(ctx.pool, {
        userId: owner.id,
        action: body.disabled ? 'user_disable' : 'user_enable',
        target: target.email,
        scope: 'admin',
        ip: request.ip,
      });
    }

    if (wantsPassword) {
      const password = typeof body?.password === 'string' ? body.password : '';
      const problem = passwordProblem(password);
      if (problem) throw new ApiError(400, 'weak_password', problem);
      await setPassword(ctx.pool, target.id, password);
      void writeAudit(ctx.pool, {
        userId: owner.id,
        action: 'user_password_reset',
        target: target.email,
        scope: 'admin',
        ip: request.ip,
      });
    }

    return { ok: true };
  });


  app.get('/api/v1/admin/invites', async (request) => {
    await requireOwner(request);
    const invites = await listInvites(ctx.pool);
    return { items: invites.map(inviteDto) };
  });

  app.post('/api/v1/admin/invites', async (request, reply) => {
    const owner = await requireOwner(request);
    const body = request.body as
      | { quotaBytes?: unknown; maxUses?: unknown; expiresInDays?: unknown }
      | undefined;

    const maxUses = body?.maxUses === undefined ? 1 : Number(body.maxUses);
    if (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 100) {
      throw new ApiError(400, 'bad_request', '可注册人数必须是 1–100 的整数');
    }
    const expiresInDays = body?.expiresInDays === undefined ? 7 : Number(body.expiresInDays);
    if (!Number.isInteger(expiresInDays) || expiresInDays < 1 || expiresInDays > 30) {
      throw new ApiError(400, 'bad_request', '有效期必须是 1–30 天');
    }
    let quotaBytes: number | null = null;
    if (body?.quotaBytes !== undefined) {
      quotaBytes = Number(body.quotaBytes);
      if (!Number.isSafeInteger(quotaBytes) || quotaBytes < GB) {
        throw new ApiError(400, 'bad_request', '配额必须是 ≥1GB 的整数');
      }
      const usage = await ctx.storage.diskUsage();
      if (quotaBytes > usage.totalBytes) {
        throw new ApiError(400, 'too_large', '配额不能超过磁盘总容量');
      }
    }

    const { token, invite } = await createInvite(ctx.pool, {
      createdBy: owner.id,
      quotaBytes,
      maxUses,
      expiresInDays,
    });
    void writeAudit(ctx.pool, {
      userId: owner.id,
      action: 'invite_create',
      target: `${maxUses} 人 / ${expiresInDays} 天`,
      scope: 'admin',
      ip: request.ip,
    });
    reply.code(201);
    return { token, invite: inviteDto(invite) };
  });

  app.delete('/api/v1/admin/invites/:id', async (request) => {
    const owner = await requireOwner(request);
    const { id } = request.params as { id: string };
    const inviteId = assertUuid(id, 'id');
    if (!(await revokeInvite(ctx.pool, inviteId))) {
      throw new ApiError(404, 'not_found', '邀请不存在或已撤销');
    }
    void writeAudit(ctx.pool, {
      userId: owner.id,
      action: 'invite_revoke',
      target: inviteId,
      scope: 'admin',
      ip: request.ip,
    });
    return { ok: true };
  });

  app.delete('/api/v1/admin/users/:id', async (request) => {
    const owner = await requireOwner(request);
    const { id } = request.params as { id: string };
    const targetId = assertUuid(id, 'id');
    const target = await findUserById(ctx.pool, targetId);
    if (!target) throw new ApiError(404, 'not_found', '用户不存在');

    try {
      const result = await deleteUserData(ctx.pool, ctx.storage, targetId);
      void writeAudit(ctx.pool, {
        userId: owner.id,
        action: 'user_delete',
        target: `${target.email}（${result.removedNodes} 个节点）`,
        scope: 'admin',
        ip: request.ip,
      });
      return result;
    } catch (err) {
      if (err instanceof UserDataError) {
        const status =
          err.code === 'owner_protected' ? 403 : err.code === 'active_tasks' ? 409 : 404;
        throw new ApiError(status, err.code, err.message);
      }
      throw err;
    }
  });
}
