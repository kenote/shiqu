import path from 'node:path';

export type LogLevel = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace' | 'silent';

export interface AppConfig {
  env: 'development' | 'production' | 'test';
  version: string;
  host: string;
  port: number;
  databaseUrl: string;
  storageRoot: string;
  logLevel: LogLevel;
  /** 启动时自动跑迁移；容器里默认开，本地调试可关 */
  autoMigrate: boolean;
  /** staging 孤儿判定时长 */
  stagingTtlHours: number;
  /** GC 轮询间隔 */
  gcIntervalMs: number;
  /** 磁盘水位告警阈值（%） */
  storageWarnPercent: number;
  /** 磁盘水位拒绝写入阈值（%） */
  storageCriticalPercent: number;
  /** 上传分片大小（字节） */
  uploadChunkSize: number;
  /** 上传会话有效期（小时） */
  uploadTtlHours: number;
  /** 登录会话有效期（天） */
  sessionTtlDays: number;
  /** aria2 JSON-RPC 地址（容器内网） */
  aria2RpcUrl: string;
  aria2RpcSecret: string;
  /** downloader 控制面（yt-dlp / 缩略图） */
  ytdlpControlUrl: string;
  internalToken: string;
  /** 单用户下载限速（字节/秒），0 = 不限 */
  downloadLimitBps: number;
  /** /metrics 的访问 token，空则不校验（只建议内网） */
  metricsToken: string;
  /** 回收站保留天数 */
  trashRetentionDays: number;
  /** 视频站默认画质：1080 / 720 / 480 / best */
  videoQuality: string;
  /** 离线下载并发上限 */
  downloadGlobalLimit: number;
  downloadUserLimit: number;
  /** 磁力任务等待元数据的上限（秒） */
  downloadMetadataTimeoutSeconds: number;
  /** 分享提取码的 pepper */
  appSecret: string;
  /** 反代后面才开：让 Fastify 读 X-Forwarded-For */
  trustProxy: boolean;
  /** 上 TLS 后 cookie 必须带 Secure */
  cookieSecure: boolean;
  /** SMTP（用于邮箱验证码；不配则验证码写到日志） */
  smtpHost?: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser?: string;
  smtpPass?: string;
  smtpFrom?: string;
  /** Passkey/WebAuthn：不填则按请求 Host 推导（rpID=域名，origin=协议+域名） */
  webauthnRpId?: string;
  webauthnOrigin?: string;
  /** cookies 加密密钥（建议与 APP_SECRET 分开） */
  cookieSecret: string;
  /** 新用户默认配额（字节） */
  defaultQuotaBytes: number;
  /** 首次启动自动建管理员（可选） */
  adminEmail?: string;
  adminPassword?: string;
}

export class ConfigError extends Error {
  override name = 'ConfigError';
}

const LOG_LEVELS = new Set<LogLevel>(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']);

function readInt(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
  { min = 0, max = Number.MAX_SAFE_INTEGER }: { min?: number; max?: number } = {},
): number {
  const raw = env[key];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max) {
    throw new ConfigError(`${key} 必须是 ${min}..${max} 之间的整数，实际是 ${JSON.stringify(raw)}`);
  }
  return value;
}

function readBool(env: NodeJS.ProcessEnv, key: string, fallback: boolean): boolean {
  const raw = env[key]?.trim().toLowerCase();
  if (raw === undefined || raw === '') return fallback;
  if (['1', 'true', 'yes', 'on'].includes(raw)) return true;
  if (['0', 'false', 'no', 'off'].includes(raw)) return false;
  throw new ConfigError(`${key} 不是合法布尔值：${JSON.stringify(env[key])}`);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = (env.NODE_ENV ?? 'development').toLowerCase();
  if (nodeEnv !== 'development' && nodeEnv !== 'production' && nodeEnv !== 'test') {
    throw new ConfigError(`NODE_ENV 只接受 development|production|test，实际是 ${nodeEnv}`);
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) throw new ConfigError('DATABASE_URL 必填，例如 postgres://pan:***@localhost:5432/shiqu');

  const logLevelRaw = (env.LOG_LEVEL ?? 'info').toLowerCase() as LogLevel;
  if (!LOG_LEVELS.has(logLevelRaw)) {
    throw new ConfigError(`LOG_LEVEL 非法：${env.LOG_LEVEL}`);
  }

  // 生产默认 /data（容器里只挂这一个卷），开发默认仓库内 .data
  const defaultRoot = nodeEnv === 'production' ? '/data' : path.resolve(process.cwd(), '.data');

  return {
    env: nodeEnv,
    version: env.SHIQ_VERSION?.trim() || '0.1.0-dev',
    host: env.HOST?.trim() || '0.0.0.0',
    port: readInt(env, 'PORT', 8080, { min: 1, max: 65535 }),
    databaseUrl,
    storageRoot: path.resolve(env.STORAGE_ROOT?.trim() || defaultRoot),
    logLevel: logLevelRaw,
    autoMigrate: readBool(env, 'AUTO_MIGRATE', true),
    stagingTtlHours: readInt(env, 'STAGING_TTL_HOURS', 24, { min: 1, max: 24 * 30 }),
    gcIntervalMs: readInt(env, 'GC_INTERVAL_MS', 60 * 60 * 1000, { min: 5_000, max: 24 * 60 * 60 * 1000 }),
    storageWarnPercent: readInt(env, 'STORAGE_WARN_PERCENT', 85, { min: 1, max: 100 }),
    storageCriticalPercent: readInt(env, 'STORAGE_CRITICAL_PERCENT', 95, { min: 1, max: 100 }),
    uploadChunkSize: readInt(env, 'UPLOAD_CHUNK_SIZE', 8 * 1024 * 1024, { min: 256 * 1024, max: 64 * 1024 * 1024 }),
    uploadTtlHours: readInt(env, 'UPLOAD_TTL_HOURS', 24, { min: 1, max: 24 * 7 }),
    sessionTtlDays: readInt(env, 'SESSION_TTL_DAYS', 30, { min: 1, max: 365 }),
    aria2RpcUrl: env.ARIA2_RPC_URL?.trim() || 'http://downloader:6800/jsonrpc',
    aria2RpcSecret: env.ARIA2_RPC_SECRET?.trim() || '',
    ytdlpControlUrl: env.YTDLP_CONTROL_URL?.trim() || 'http://downloader:6900',
    internalToken: env.INTERNAL_TOKEN?.trim() || '',
    videoQuality: ['1080', '720', '480', 'best'].includes(env.VIDEO_QUALITY?.trim() ?? '')
      ? (env.VIDEO_QUALITY as string).trim()
      : '1080',
    downloadLimitBps: readInt(env, 'DOWNLOAD_LIMIT_BPS', 0, { min: 0, max: Number.MAX_SAFE_INTEGER }),
    metricsToken: env.METRICS_TOKEN?.trim() || '',
    trashRetentionDays: readInt(env, 'TRASH_RETENTION_DAYS', 30, { min: 1, max: 3650 }),
    downloadGlobalLimit: readInt(env, 'DOWNLOAD_GLOBAL_LIMIT', 3, { min: 1, max: 20 }),
    downloadUserLimit: readInt(env, 'DOWNLOAD_USER_LIMIT', 2, { min: 1, max: 20 }),
    downloadMetadataTimeoutSeconds: readInt(env, 'DOWNLOAD_METADATA_TIMEOUT_SECONDS', 1800, {
      min: 10,
      max: 86400,
    }),
    appSecret: env.APP_SECRET?.trim() || 'shiqu-dev-secret-change-me',
    smtpHost: env.SMTP_HOST?.trim() || undefined,
    smtpPort: readInt(env, 'SMTP_PORT', 587, { min: 1, max: 65535 }),
    smtpSecure: env.SMTP_SECURE === 'true',
    smtpUser: env.SMTP_USER?.trim() || undefined,
    smtpPass: env.SMTP_PASS || undefined,
    smtpFrom: env.SMTP_FROM?.trim() || undefined,
    webauthnRpId: env.WEBAUTHN_RP_ID?.trim() || undefined,
    webauthnOrigin: env.WEBAUTHN_ORIGIN?.trim() || undefined,
    trustProxy: env.TRUST_PROXY === 'true',
    cookieSecure: env.COOKIE_SECURE === 'true',
    cookieSecret: env.COOKIE_SECRET?.trim() || env.APP_SECRET?.trim() || 'shiqu-dev-secret-change-me',
    defaultQuotaBytes: readInt(env, 'DEFAULT_QUOTA_BYTES', 50 * 1024 ** 3, {
      min: 1024 ** 2,
      max: Number.MAX_SAFE_INTEGER,
    }),
    adminEmail: env.SHIQ_ADMIN_EMAIL?.trim() || undefined,
    adminPassword: env.SHIQ_ADMIN_PASSWORD || undefined,
  };
}
