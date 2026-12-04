import {
  changePassword,
  CodeError,
  consumeCode,
  consumeCodes,
  createPasskey,
  createSession,
  deletePasskey,
  destroySession,
  findUserByEmail,
  findUserById,
  getPasskeyByCredentialId,
  isOwner,
  issueCode,
  listAudit,
  listPasskeys,
  markPasskeyUsed,
  reservedUploadBytes,
  saveChallenge,
  setEmail,
  setPassword,
  takeChallenge,
  verifyPassword,
  writeAudit,
} from '@shiqu/core';
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
  type AuthenticationResponseJSON,
  type RegistrationResponseJSON,
} from '@simplewebauthn/server';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { ApiError, assertUuid } from '../lib/http.js';
import { createMailer } from '../lib/mailer.js';
import { codeMail, requestLanguage } from '../lib/mail-templates.js';
import { passwordProblem } from '../lib/password-policy.js';
import { requireUser, SESSION_COOKIE } from '../plugins/auth.js';
import type { AppContext } from '../server.js';

const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 5;
const PASSKEY_LIMIT = 10;
const RESET_WINDOW_MS = 10 * 60 * 1000;
const MAX_RESET_ATTEMPTS = 10;
const resetAttempts = new Map<string, { count: number; resetAt: number }>();

function guardReset(ip: string): void {
  const now = Date.now();
  const record = resetAttempts.get(ip);
  if (!record || record.resetAt < now) {
    resetAttempts.set(ip, { count: 1, resetAt: now + RESET_WINDOW_MS });
    return;
  }
  if (record.count >= MAX_RESET_ATTEMPTS) {
    throw new ApiError(429, 'too_many_attempts', '尝试次数过多，请稍后再试');
  }
  record.count += 1;
}

/** WebAuthn 的 RP ID / origin：默认按访问域名推导，反代多域名时才需要显式配置 */
function webAuthnContext(request: FastifyRequest, ctx: AppContext): { rpID: string; origin: string } {
  const rpID = ctx.config.webauthnRpId ?? request.hostname;
  const origin = ctx.config.webauthnOrigin ?? `${request.protocol}://${request.headers.host ?? request.hostname}`;
  return { rpID, origin };
}

interface FailureRecord {
  count: number;
  resetAt: number;
}

const failures = new Map<string, FailureRecord>();

function clientKey(request: FastifyRequest, email: string): string {
  return `${request.ip}|${email.toLowerCase()}`;
}

function assertNotLocked(key: string): void {
  const record = failures.get(key);
  if (!record) return;
  if (record.resetAt < Date.now()) {
    failures.delete(key);
    return;
  }
  if (record.count >= MAX_FAILURES) {
    const seconds = Math.ceil((record.resetAt - Date.now()) / 1000);
    throw new ApiError(429, 'too_many_attempts', `尝试过于频繁，请 ${seconds} 秒后再试`);
  }
}

function recordFailure(key: string): void {
  const now = Date.now();
  const record = failures.get(key);
  if (!record || record.resetAt < now) {
    failures.set(key, { count: 1, resetAt: now + WINDOW_MS });
    return;
  }
  record.count += 1;
}

function sessionPayload(
  user: { id: string; email: string; quotaBytes: number; usedBytes: number },
  reserved: number,
  isOwnerAccount: boolean,
  smtpConfigured: boolean,
) {
  return {
    id: user.id,
    email: user.email,
    quotaBytes: user.quotaBytes,
    usedBytes: user.usedBytes,
    reservedBytes: reserved,
    isOwner: isOwnerAccount,
    smtpConfigured,
  };
}

export async function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): Promise<void> {
  const mailer = createMailer({
    host: ctx.config.smtpHost,
    port: ctx.config.smtpPort,
    secure: ctx.config.smtpSecure,
    user: ctx.config.smtpUser,
    pass: ctx.config.smtpPass,
    from: ctx.config.smtpFrom,
  });

  /** 密码登录和通行密钥登录共用的会话落地逻辑 */
  const startSession = async (
    request: FastifyRequest,
    reply: FastifyReply,
    user: { id: string; email: string; quotaBytes: number; usedBytes: number },
  ) => {
    const session = await createSession(ctx.pool, user.id, ctx.config.sessionTtlDays, {
      ua: request.headers['user-agent'] ?? null,
      ip: request.ip,
    });

    reply.setCookie(SESSION_COOKIE, session.token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      // 阶段 A 没有 TLS，Secure 由 COOKIE_SECURE 控制；上 Caddy 后置 true
      secure: ctx.config.cookieSecure,
      maxAge: ctx.config.sessionTtlDays * 24 * 60 * 60,
    });

    const reserved = await reservedUploadBytes(ctx.pool, user.id);
    const owner = await isOwner(ctx.pool, user.id);
    return {
      user: sessionPayload(user, reserved, owner, mailer.configured),
      expiresAt: session.expiresAt.toISOString(),
    };
  };

  app.post('/api/v1/auth/login', async (request, reply) => {
    const body = request.body as { email?: unknown; password?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const password = typeof body?.password === 'string' ? body.password : '';

    if (!email || !password) {
      throw new ApiError(400, 'bad_request', '邮箱和密码都必填');
    }

    const key = clientKey(request, email);
    assertNotLocked(key);

    const user = await findUserByEmail(ctx.pool, email);
    const ok = user ? await verifyPassword(password, user.passwordHash) : false;

    if (!user || !ok) {
      recordFailure(key);
      void writeAudit(ctx.pool, {
        action: 'login_failed',
        target: email,
        scope: 'web',
        ip: request.ip,
        ua: request.headers['user-agent'] ?? null,
      });
      throw new ApiError(401, 'invalid_credentials', '邮箱或密码错误');
    }

    if (user.disabledAt) {
      throw new ApiError(403, 'account_disabled', '账号已被禁用，请联系管理员');
    }

    failures.delete(key);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'login',
      scope: 'web',
      ip: request.ip,
      ua: request.headers['user-agent'] ?? null,
    });

    return startSession(request, reply, user);
  });


  // 忘记密码：未登录也能用。无论邮箱是否存在都返回同一句话，避免枚举账号。
  app.post('/api/v1/auth/password/forgot', async (request) => {
    guardReset(request.ip);
    const body = request.body as { email?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    if (!email || email.length > 254) {
      throw new ApiError(400, 'bad_email', '请输入邮箱');
    }
    if (!mailer.configured) {
      throw new ApiError(503, 'smtp_not_configured', '邮件服务未配置，请联系管理员重置密码');
    }

    const user = await findUserByEmail(ctx.pool, email);
    if (user && !user.disabledAt) {
      try {
        const code = await issueCode(ctx.pool, user.id, 'password_reset', user.email);
        const mail = codeMail(requestLanguage(request), 'reset', code);
        await mailer.send(user.email, mail.subject, mail.text);
      } catch (err) {
        if (err instanceof CodeError) throw new ApiError(429, err.code, err.message);
        request.log.error({ err }, '发送重置密码验证码失败');
        throw new ApiError(502, 'mail_failed', '验证码发送失败，请稍后再试');
      }
    }

    return { ok: true, message: '如果这个邮箱已注册，验证码会在几分钟内送达' };
  });

  app.post('/api/v1/auth/password/reset', async (request) => {
    guardReset(request.ip);
    const body = request.body as
      | { email?: unknown; code?: unknown; newPassword?: unknown }
      | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';

    if (!email || !code) {
      throw new ApiError(400, 'bad_request', '邮箱和验证码都必填');
    }
    const problem = passwordProblem(newPassword);
    if (problem) throw new ApiError(400, 'weak_password', problem);

    const user = await findUserByEmail(ctx.pool, email);
    if (!user || user.disabledAt) {
      throw new ApiError(400, 'bad_code', '验证码不正确或已过期');
    }

    try {
      const failed = await consumeCodes(ctx.pool, user.id, [
        { purpose: 'password_reset', code, target: user.email },
      ]);
      if (failed !== null) throw new ApiError(400, 'bad_code', '验证码不正确或已过期');
    } catch (err) {
      if (err instanceof CodeError) {
        const status = err.code === 'too_many' ? 429 : 400;
        throw new ApiError(status, err.code, err.message);
      }
      throw err;
    }

    await setPassword(ctx.pool, user.id, newPassword);
    resetAttempts.delete(request.ip);
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'password_reset',
      target: user.email,
      scope: 'web',
      ip: request.ip,
      ua: request.headers['user-agent'] ?? null,
    });

    return { ok: true };
  });

  app.post('/api/v1/auth/logout', async (request, reply) => {
    const token = request.sessionToken;
    if (token) await destroySession(ctx.pool, token);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    reply.code(204);
    return null;
  });

  app.patch('/api/v1/auth/email', async (request) => {
    const user = requireUser(request);
    const body = request.body as
      | { email?: unknown; currentPassword?: unknown; oldCode?: unknown; newCode?: unknown }
      | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const oldCode = typeof body?.oldCode === 'string' ? body.oldCode.trim() : '';
    const newCode = typeof body?.newCode === 'string' ? body.newCode.trim() : '';

    if (!email) throw new ApiError(400, 'bad_request', '新邮箱必填');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    if (email.toLowerCase() === user.email.toLowerCase()) {
      throw new ApiError(400, 'bad_request', '新邮箱和当前邮箱相同');
    }
    // 先查占用，免得验证码验完了才发现邮箱被占
    if (await findUserByEmail(ctx.pool, email)) {
      throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
    }

    if (mailer.configured) {
      // 配了 SMTP：不用密码，原邮箱 + 新邮箱各一个验证码
      if (!oldCode || !newCode) {
        throw new ApiError(400, 'bad_request', '需要原邮箱和新邮箱的验证码');
      }
      let failed: number | null;
      try {
        failed = await consumeCodes(ctx.pool, user.id, [
          { purpose: 'email_old', code: oldCode, target: user.email },
          { purpose: 'email_new', code: newCode, target: email },
        ]);
      } catch (err) {
        if (err instanceof CodeError) throw new ApiError(400, err.code, err.message);
        throw err;
      }
      if (failed === 0) throw new ApiError(400, 'bad_code', '原邮箱验证码不正确');
      if (failed === 1) throw new ApiError(400, 'bad_code', '新邮箱验证码不正确');
    } else {
      // 没配 SMTP：所有账号都用当前密码
      if (!currentPassword) throw new ApiError(400, 'bad_request', '未配置 SMTP，需要当前密码');
      const account = await findUserByEmail(ctx.pool, user.email);
      if (!account || !(await verifyPassword(currentPassword, account.passwordHash))) {
        throw new ApiError(401, 'bad_current_password', '当前密码不正确');
      }
    }

    try {
      await setEmail(ctx.pool, user.id, email);
    } catch (err) {
      if ((err as { code?: string }).code === '23505') {
        throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
      }
      throw err;
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'email_change',
      target: email,
      scope: 'web',
      ip: request.ip,
    });

    return { email };
  });

  // 改邮箱的验证码：原邮箱一个、新邮箱一个，两个都通过才能改
  app.post('/api/v1/auth/email/code', async (request) => {
    const user = requireUser(request);
    const body = request.body as { email?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';

    if (!mailer.configured) {
      throw new ApiError(400, 'smtp_not_configured', '未配置 SMTP，改邮箱请用当前密码');
    }
    if (!email) throw new ApiError(400, 'bad_request', '新邮箱必填');
    if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new ApiError(400, 'bad_email', '邮箱格式不正确');
    }
    if (email.toLowerCase() === user.email.toLowerCase()) {
      throw new ApiError(400, 'bad_request', '新邮箱和当前邮箱相同');
    }
    if (await findUserByEmail(ctx.pool, email)) {
      throw new ApiError(409, 'email_taken', '这个邮箱已经被占用');
    }

    let oldCode: string;
    let newCode: string;
    try {
      oldCode = await issueCode(ctx.pool, user.id, 'email_old', user.email);
      newCode = await issueCode(ctx.pool, user.id, 'email_new', email);
    } catch (err) {
      if (err instanceof CodeError) throw new ApiError(429, err.code, err.message);
      throw err;
    }

    try {
      const language = requestLanguage(request);
      const oldMail = codeMail(language, 'email_old', oldCode, user.email);
      const newMail = codeMail(language, 'email_new', newCode, email);
      await mailer.send(user.email, oldMail.subject, oldMail.text);
      await mailer.send(email, newMail.subject, newMail.text);
    } catch (err) {
      request.log.error({ err, target: email }, 'send email change code failed');
      throw new ApiError(502, 'mail_failed', '验证码邮件发送失败，请检查 SMTP 配置或稍后重试');
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'auth_code_sent',
      target: 'email_change',
      scope: 'smtp',
      ip: request.ip,
    });

    return { ok: true, delivery: 'smtp' as const };
  });

  // ---------------- 通行密钥（Passkey / WebAuthn） ----------------
  app.post('/api/v1/auth/passkeys/options', async (request) => {
    const user = requireUser(request);
    const existing = await listPasskeys(ctx.pool, user.id);
    if (existing.length >= PASSKEY_LIMIT) {
      throw new ApiError(400, 'too_many_passkeys', `最多添加 ${PASSKEY_LIMIT} 个通行密钥`);
    }

    const { rpID } = webAuthnContext(request, ctx);
    const options = await generateRegistrationOptions({
      rpName: '石渠',
      rpID,
      userName: user.email,
      userDisplayName: user.email,
      userID: new TextEncoder().encode(user.id),
      attestationType: 'none',
      excludeCredentials: existing.map((item) => ({
        id: item.credentialId,
        transports: item.transports as never,
      })),
      authenticatorSelection: { residentKey: 'preferred', userVerification: 'preferred' },
    });

    const challengeId = await saveChallenge(ctx.pool, {
      userId: user.id,
      kind: 'registration',
      challenge: options.challenge,
    });
    return { challengeId, options };
  });

  app.post('/api/v1/auth/passkeys', async (request) => {
    const user = requireUser(request);
    const body = request.body as
      | { challengeId?: unknown; response?: unknown; name?: unknown }
      | undefined;
    const challengeId = typeof body?.challengeId === 'string' ? body.challengeId : '';
    const response = body?.response as RegistrationResponseJSON | undefined;
    if (!challengeId || !response || typeof response !== 'object' || typeof response.id !== 'string') {
      throw new ApiError(400, 'bad_request', '注册响应不完整');
    }

    const challenge = await takeChallenge(ctx.pool, challengeId, 'registration');
    if (!challenge || challenge.userId !== user.id) {
      throw new ApiError(400, 'challenge_expired', '注册会话已过期，请重新添加');
    }
    if (await getPasskeyByCredentialId(ctx.pool, response.id)) {
      throw new ApiError(409, 'passkey_exists', '这个通行密钥已经添加过了');
    }

    const { rpID, origin } = webAuthnContext(request, ctx);
    let verification;
    try {
      verification = await verifyRegistrationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        requireUserVerification: false,
      });
    } catch (err) {
      request.log.warn({ err }, 'passkey registration failed');
      throw new ApiError(400, 'passkey_failed', '通行密钥注册失败，请重试');
    }
    if (!verification.verified) throw new ApiError(400, 'passkey_failed', '通行密钥注册失败，请重试');

    const { credential, credentialDeviceType, credentialBackedUp } = verification.registrationInfo;
    const name =
      typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 40) : '通行密钥';
    const created = await createPasskey(ctx.pool, {
      userId: user.id,
      credentialId: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      transports: (credential.transports ?? []) as string[],
      name,
      deviceType: credentialDeviceType,
      backedUp: credentialBackedUp,
    });
    if (!created) throw new ApiError(409, 'passkey_exists', '这个通行密钥已经添加过了');

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'passkey_create',
      target: name,
      scope: 'web',
      ip: request.ip,
    });
    return { passkey: created };
  });

  app.get('/api/v1/auth/passkeys', async (request) => {
    const user = requireUser(request);
    return { items: await listPasskeys(ctx.pool, user.id) };
  });

  app.delete('/api/v1/auth/passkeys/:id', async (request, reply) => {
    const user = requireUser(request);
    const { id } = request.params as { id: string };
    if (!(await deletePasskey(ctx.pool, user.id, assertUuid(id, 'id')))) {
      throw new ApiError(404, 'not_found', '找不到这个通行密钥');
    }
    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'passkey_delete',
      target: id,
      scope: 'web',
      ip: request.ip,
    });
    reply.code(204);
    return null;
  });

  // 登录不需要会话：/api/v1/auth/login/* 在 auth 插件里已经放行
  app.post('/api/v1/auth/login/passkey/options', async (request) => {
    const body = request.body as { email?: unknown } | undefined;
    const email = typeof body?.email === 'string' ? body.email.trim() : '';
    const { rpID } = webAuthnContext(request, ctx);

    let allowCredentials: { id: string; transports?: never }[] | undefined;
    let userId: string | null = null;
    if (email) {
      const account = await findUserByEmail(ctx.pool, email);
      const keys = account ? await listPasskeys(ctx.pool, account.id) : [];
      if (!account || keys.length === 0) {
        throw new ApiError(400, 'no_passkey', '这个邮箱还没有添加通行密钥');
      }
      allowCredentials = keys.map((item) => ({
        id: item.credentialId,
        transports: item.transports as never,
      }));
      userId = account.id;
    }

    const options = await generateAuthenticationOptions({
      rpID,
      allowCredentials,
      userVerification: 'preferred',
    });
    const challengeId = await saveChallenge(ctx.pool, {
      userId,
      kind: 'authentication',
      challenge: options.challenge,
    });
    return { challengeId, options };
  });

  app.post('/api/v1/auth/login/passkey', async (request, reply) => {
    const body = request.body as { challengeId?: unknown; response?: unknown } | undefined;
    const challengeId = typeof body?.challengeId === 'string' ? body.challengeId : '';
    const response = body?.response as AuthenticationResponseJSON | undefined;
    if (!challengeId || !response || typeof response !== 'object' || typeof response.id !== 'string') {
      throw new ApiError(400, 'bad_request', '登录响应不完整');
    }

    const challenge = await takeChallenge(ctx.pool, challengeId, 'authentication');
    if (!challenge) throw new ApiError(400, 'challenge_expired', '登录会话已过期，请重试');

    const passkey = await getPasskeyByCredentialId(ctx.pool, response.id);
    if (!passkey) throw new ApiError(401, 'passkey_failed', '通行密钥验证失败');
    if (challenge.userId && challenge.userId !== passkey.userId) {
      throw new ApiError(401, 'passkey_failed', '通行密钥验证失败');
    }

    const { rpID, origin } = webAuthnContext(request, ctx);
    let verification;
    try {
      verification = await verifyAuthenticationResponse({
        response,
        expectedChallenge: challenge.challenge,
        expectedOrigin: origin,
        expectedRPID: rpID,
        credential: {
          id: passkey.credentialId,
          publicKey: passkey.publicKey,
          counter: passkey.counter,
          transports: passkey.transports as never,
        },
        requireUserVerification: false,
      });
    } catch (err) {
      request.log.warn({ err }, 'passkey login failed');
      throw new ApiError(401, 'passkey_failed', '通行密钥验证失败，请重试');
    }
    if (!verification.verified) {
      throw new ApiError(401, 'passkey_failed', '通行密钥验证失败，请重试');
    }

    await markPasskeyUsed(ctx.pool, passkey.id, verification.authenticationInfo.newCounter);

    const account = await findUserById(ctx.pool, passkey.userId);
    if (!account) throw new ApiError(401, 'passkey_failed', '通行密钥验证失败');
    if (account.disabledAt) {
      throw new ApiError(403, 'account_disabled', '账号已被禁用，请联系管理员');
    }

    void writeAudit(ctx.pool, {
      userId: account.id,
      action: 'passkey_login',
      scope: 'passkey',
      ip: request.ip,
      ua: request.headers['user-agent'] ?? null,
    });

    return startSession(request, reply, account);
  });

  app.post('/api/v1/auth/password', async (request) => {
    const user = requireUser(request);
    const body = request.body as
      | { currentPassword?: unknown; newPassword?: unknown; code?: unknown }
      | undefined;
    const currentPassword = typeof body?.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body?.newPassword === 'string' ? body.newPassword : '';
    const code = typeof body?.code === 'string' ? body.code.trim() : '';

    const problem = passwordProblem(newPassword);
    if (problem) throw new ApiError(400, 'weak_password', problem);

    const account = await findUserByEmail(ctx.pool, user.email);
    if (!account) throw new ApiError(401, 'unauthenticated', '账号不存在');
    if (await verifyPassword(newPassword, account.passwordHash)) {
      throw new ApiError(400, 'bad_password', '新密码不能和当前密码相同');
    }

    if (mailer.configured) {
      // 配了 SMTP：邮箱验证码，不用当前密码
      if (!code) throw new ApiError(400, 'bad_request', '需要邮箱验证码');
      try {
        const ok = await consumeCode(ctx.pool, user.id, 'password', code);
        if (!ok) throw new ApiError(400, 'bad_code', '验证码不正确');
      } catch (err) {
        if (err instanceof CodeError) throw new ApiError(400, err.code, err.message);
        throw err;
      }
      await setPassword(ctx.pool, user.id, newPassword, request.sessionToken);
    } else {
      // 没配 SMTP：当前密码
      if (!currentPassword) throw new ApiError(400, 'bad_request', '未配置 SMTP，需要当前密码');
      const result = await changePassword(
        ctx.pool,
        user.id,
        currentPassword,
        newPassword,
        request.sessionToken,
      );
      if (result !== 'ok') throw new ApiError(401, 'bad_current_password', '当前密码不正确');
    }

    void writeAudit(ctx.pool, {
      userId: user.id,
      action: 'password_change',
      scope: 'web',
      ip: request.ip,
    });

    return { ok: true };
  });

  app.get('/api/v1/audit', async (request) => {
    const user = requireUser(request);
    const query = request.query as { limit?: string } | undefined;
    const limit = Number(query?.limit ?? '50');
    return { items: await listAudit(ctx.pool, user.id, Number.isFinite(limit) ? limit : 50) };
  });

  app.get('/api/v1/auth/me', async (request) => {
    const user = requireUser(request);
    const reserved = await reservedUploadBytes(ctx.pool, user.id);
    const owner = await isOwner(ctx.pool, user.id);
    return { user: sessionPayload(user, reserved, owner, mailer.configured) };
  });

  // 改密码验证码：配置了 SMTP 才能用（未配置时用当前密码）；改邮箱走 /auth/email/code
  app.post('/api/v1/auth/code', async (request) => {
    const user = requireUser(request);
    const body = request.body as { purpose?: unknown } | undefined;
    const purpose = body?.purpose === 'password' ? 'password' : null;
    if (!purpose) throw new ApiError(400, 'bad_request', 'purpose 只能是 password');
    if (!mailer.configured) {
      throw new ApiError(400, 'smtp_not_configured', '未配置 SMTP，改密码请用当前密码');
    }

    try {
      const code = await issueCode(ctx.pool, user.id, purpose);
      const mail = codeMail(requestLanguage(request), 'password', code);
      const delivery = await mailer.send(user.email, mail.subject, mail.text);
      void writeAudit(ctx.pool, {
        userId: user.id,
        action: 'auth_code_sent',
        target: purpose,
        scope: delivery,
        ip: request.ip,
      });
      return { ok: true, delivery, hint: delivery === 'log' ? '未配置 SMTP，验证码已写入服务端日志' : undefined };
    } catch (err) {
      if (err instanceof CodeError) throw new ApiError(429, err.code, err.message);
      throw err;
    }
  });
}
