import { getLanguage, tr } from "../i18n/index.js";
import { localizeApiError } from "../i18n/errors.js";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON } from
'@simplewebauthn/browser';

export interface NodeDto {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  contentHash: string | null;
  mime: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Ancestor {
  id: string;
  name: string;
  path: string;
}

export interface ListResponse {
  parent: NodeDto | null;
  ancestors: Ancestor[];
  items: NodeDto[];
  quota: Quota;
}

export interface TrashItem extends NodeDto {
  trashedAt: string;
  totalSize: number;
  fileCount: number;
}

export interface Quota {
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
}

export interface PrivateStatus {
  hasPassword: boolean;
  unlocked: boolean;
  expiresAt: string | null;
}

export interface InviteInfo {
  valid: boolean;
  expiresAt: string;
  maxUses: number;
  usedCount: number;
  remainingUses: number;
  quotaBytes: number;
}

export interface AdminInvite {
  id: string;
  creatorEmail: string | null;
  quotaBytes: number;
  maxUses: number;
  usedCount: number;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  status: 'active' | 'expired' | 'used' | 'revoked';
}

export interface AdminUser {
  id: string;
  email: string;
  isOwner: boolean;
  disabled: boolean;
  quotaBytes: number;
  usedBytes: number;
  createdAt: string;
  lastLoginAt: string | null;
  shareCount: number;
}

export interface PasskeyItem {
  id: string;
  name: string;
  deviceType: string | null;
  backedUp: boolean;
  createdAt: string;
  lastUsedAt: string | null;
}

export interface Me {
  id: string;
  email: string;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  isOwner: boolean;
  smtpConfigured: boolean;
}

export interface UploadSession {
  id: string;
  name: string;
  size: number;
  chunkSize: number;
  chunkCount: number;
  received: number[];
  status: string;
  expiresAt: string;
}

export interface ShareItem {
  id: string;
  token: string;
  url: string;
  nodeId: string;
  nodeName: string;
  nodeSize: number;
  nodeMime: string | null;
  nodeIsDir: boolean;
  hasCode: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  createdAt: string;
}

export interface SharedItem {
  id: string;
  name: string;
  isDir: boolean;
  size: number;
  mime: string | null;
  updatedAt: string;
}

export interface SharedListing {
  root: {id: string;name: string;};
  folder: {id: string;name: string;};
  ancestors: Array<{id: string;name: string;}>;
  items: SharedItem[];
}

export interface PublicShareMeta {
  name: string;
  size: number;
  mime: string | null;
  isDir: boolean;
  hasCode: boolean;
  expiresAt: string | null;
  maxDownloads: number | null;
  downloadCount: number;
  remainingDownloads: number | null;
}

export interface DownloadTask {
  id: string;
  kind: 'http' | 'magnet' | 'torrent' | 'video';
  source: string;
  engine: 'aria2' | 'ytdlp';
  status: 'queued' | 'running' | 'paused' | 'importing' | 'done' | 'failed' | 'canceled';
  progress: number;
  totalBytes: number | null;
  doneBytes: number;
  speedBps: number;
  connections: number;
  seeders: number;
  etaSeconds: number | null;
  reservedBytes: number;
  aria2Gid: string | null;
  quality: string | null;
  targetParent: string | null;
  error: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface AppPassword {
  id: string;
  label: string;
  scope: string;
  lastUsedAt: string | null;
  createdAt: string;
  revokedAt: string | null;
}

export interface AdminAuditItem extends AuditItem {
  userId: string | null;
  email: string | null;
}

export interface AuditItem {
  id: string;
  action: string;
  target: string | null;
  scope: string | null;
  ip: string | null;
  ua: string | null;
  at: string;
}

export interface StorageOverview {
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
  /** 全局物理信息只有所有者能拿到，普通成员为 null */
  blobCount: number | null;
  blobBytes: number | null;
  disk: {freeBytes: number;totalBytes: number;usedPercent: number;} | null;
}

export interface CookieStatus {
  configured: boolean;
  domains: number;
  updatedAt: string | null;
}

export class ApiError extends Error {
  constructor(
  readonly status: number,
  readonly code: string,
  message: string,
  readonly detail?: unknown)
  {
    super(localizeApiError(code, status, message));
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      accept: 'application/json',
      'x-shiqu-language': getLanguage(),
      ...(init.body && !(init.body instanceof Blob) ? { 'content-type': 'application/json' } : {}),
      ...init.headers
    }
  });

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const data = text ? JSON.parse(text) as Record<string, unknown> : null;

  if (!response.ok) {
    throw new ApiError(
      response.status,
      String(data?.error ?? 'http_error'),
      String(data?.message ?? tr`请求失败（${response.status}）`),
      data?.detail
    );
  }
  return data as T;
}

export const api = {
  me: () => request<{user: Me;}>('/api/v1/auth/me'),

  forgotPassword: (email: string) =>
  request<{ok: boolean;message: string;}>('/api/v1/auth/password/forgot', {
    method: 'POST',
    body: JSON.stringify({ email })
  }),

  resetPassword: (email: string, code: string, newPassword: string) =>
  request<{ok: boolean;}>('/api/v1/auth/password/reset', {
    method: 'POST',
    body: JSON.stringify({ email, code, newPassword })
  }),

  login: (email: string, password: string) =>
  request<{user: Me;expiresAt: string;}>('/api/v1/auth/login', {
    method: 'POST',
    body: JSON.stringify({ email, password })
  }),

  logout: () => request<null>('/api/v1/auth/logout', { method: 'POST' }),

  changeEmail: (
  email: string,
  auth: {currentPassword?: string;oldCode?: string;newCode?: string;}) =>

  request<{email: string;}>('/api/v1/auth/email', {
    method: 'PATCH',
    body: JSON.stringify({ email, ...auth })
  }),

  /** 改邮箱要原邮箱 + 新邮箱各一个验证码（仅配置了 SMTP 时可用） */
  sendEmailCodes: (email: string) =>
  request<{ok: boolean;delivery: 'smtp';}>('/api/v1/auth/email/code', {
    method: 'POST',
    body: JSON.stringify({ email })
  }),

  changePassword: (newPassword: string, auth: {currentPassword?: string;code?: string;}) =>
  request<{ok: boolean;}>('/api/v1/auth/password', {
    method: 'POST',
    body: JSON.stringify({ newPassword, ...auth })
  }),

  /** 改密码验证码（改邮箱走 sendEmailCodes） */
  sendCode: (purpose: 'password') =>
  request<{ok: boolean;delivery: 'smtp' | 'log';hint?: string;}>('/api/v1/auth/code', {
    method: 'POST',
    body: JSON.stringify({ purpose })
  }),

  listNodes: (parentId?: string | null) =>
  request<ListResponse>(
    parentId ? `/api/v1/nodes?parentId=${encodeURIComponent(parentId)}` : '/api/v1/nodes'
  ),

  createFolder: (name: string, parentId: string | null) =>
  request<NodeDto>('/api/v1/folders', {
    method: 'POST',
    body: JSON.stringify({ name, parentId })
  }),

  renameNode: (id: string, name: string) =>
  request<NodeDto>(`/api/v1/nodes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ name })
  }),

  moveNode: (id: string, parentId: string | null) =>
  request<NodeDto>(`/api/v1/nodes/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify({ parentId })
  }),

  removeNode: (id: string) =>
  request<null>(`/api/v1/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  privateRoot: () => request<{id: string;name: string;path: string;}>('/api/v1/private/root'),

  privateStatus: () => request<PrivateStatus>('/api/v1/private/status'),

  sendPrivateEmailCode: () =>
  request<{ok: boolean;message: string;}>('/api/v1/private/email-code', { method: 'POST' }),

  setPrivatePassword: (code: string, newPassword: string | null) =>
  request<{hasPassword: boolean;}>('/api/v1/private/password', {
    method: 'POST',
    body: JSON.stringify({ code, newPassword })
  }),

  unlockPrivate: (password: string) =>
  request<{unlocked: boolean;hasPassword: boolean;expiresAt: string | null;}>(
    '/api/v1/private/unlock',
    { method: 'POST', body: JSON.stringify({ password }) }
  ),

  lockPrivate: () => request<{ok: boolean;}>('/api/v1/private/lock', { method: 'POST' }),

  inviteInfo: (token: string) =>
  request<InviteInfo>(`/api/v1/invites/${encodeURIComponent(token)}`),

  registerWithInvite: (token: string, input: {email: string;password: string;}) =>
  request<{ok: boolean;user: {id: string;email: string;};}>(
    `/api/v1/invites/${encodeURIComponent(token)}/register`,
    { method: 'POST', body: JSON.stringify(input) }
  ),

  adminListInvites: () => request<{items: AdminInvite[];}>('/api/v1/admin/invites'),

  adminCreateInvite: (input: {quotaBytes?: number;maxUses?: number;expiresInDays?: number;} = {}) =>
  request<{token: string;invite: AdminInvite;}>('/api/v1/admin/invites', {
    method: 'POST',
    body: JSON.stringify(input)
  }),

  adminRevokeInvite: (id: string) =>
  request<{ok: boolean;}>(`/api/v1/admin/invites/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  adminListUsers: () => request<{items: AdminUser[];}>('/api/v1/admin/users'),

  adminCreateUser: (input: {email: string;password: string;quotaBytes?: number;}) =>
  request<{user: {id: string;email: string;};}>('/api/v1/admin/users', {
    method: 'POST',
    body: JSON.stringify(input)
  }),

  adminUpdateUser: (
  id: string,
  patch: {quotaBytes?: number;disabled?: boolean;password?: string;}) =>

  request<{ok: boolean;}>(`/api/v1/admin/users/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch)
  }),

  adminDeleteUser: (id: string) =>
  request<{removedNodes: number;freedBytes: number;removedBlobs: number;}>(
    `/api/v1/admin/users/${encodeURIComponent(id)}`,
    { method: 'DELETE' }
  ),

  listTrash: () => request<{items: TrashItem[];}>('/api/v1/trash'),

  purgeAllTrash: () =>
  request<{
    removed: number;
    freedBytes: number;
    failed: Array<{id: string;name: string;code?: string;message: string;}>;
  }>('/api/v1/trash', { method: 'DELETE' }),

  restoreNode: (id: string) =>
  request<NodeDto>(`/api/v1/trash/${encodeURIComponent(id)}/restore`, { method: 'POST' }),

  listShares: () => request<{items: ShareItem[];}>('/api/v1/shares'),

  createShare: (input: {
    nodeId: string;
    code?: string | null;
    expiresInHours?: number | null;
    maxDownloads?: number | null;
  }) =>
  request<ShareItem>('/api/v1/shares', {
    method: 'POST',
    body: JSON.stringify(input)
  }),

  revokeShare: (id: string) =>
  request<null>(`/api/v1/shares/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  shareMeta: (token: string, code?: string | null) =>
  request<PublicShareMeta>(`/api/v1/s/${encodeURIComponent(token)}`, {
    headers: code ? { 'x-share-code': code } : {}
  }),

  shareContentUrl: (token: string, code?: string | null, id?: string | null) => {
    const params = new URLSearchParams();
    if (code) params.set('code', code);
    if (id) params.set('id', id);
    const query = params.toString();
    return `/api/v1/s/${encodeURIComponent(token)}/content${query ? `?${query}` : ''}`;
  },

  shareArchiveUrl: (token: string, code?: string | null, id?: string | null) => {
    const params = new URLSearchParams();
    if (code) params.set('code', code);
    if (id) params.set('id', id);
    const query = params.toString();
    return `/api/v1/s/${encodeURIComponent(token)}/archive${query ? `?${query}` : ''}`;
  },

  shareList: (token: string, code?: string | null, id?: string | null) => {
    const query = id ? `?id=${encodeURIComponent(id)}` : '';
    return request<SharedListing>(`/api/v1/s/${encodeURIComponent(token)}/list${query}`, {
      headers: code ? { 'x-share-code': code } : {}
    });
  },

  listDownloads: () => request<{items: DownloadTask[];}>('/api/v1/downloads'),

  createDownload: (source: string, targetParentId?: string | null, quality?: string | null) =>
  request<DownloadTask>('/api/v1/downloads', {
    method: 'POST',
    body: JSON.stringify({ source, targetParentId: targetParentId ?? null, quality: quality ?? null })
  }),

  pauseDownload: (id: string) =>
  request<DownloadTask>(`/api/v1/downloads/${encodeURIComponent(id)}/pause`, { method: 'POST' }),

  resumeDownload: (id: string) =>
  request<DownloadTask>(`/api/v1/downloads/${encodeURIComponent(id)}/resume`, { method: 'POST' }),

  cancelDownload: (id: string) =>
  request<null>(`/api/v1/downloads/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),

  deleteDownload: (id: string) =>
  request<null>(`/api/v1/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  batchNodes: (action: 'trash' | 'move', ids: string[], parentId?: string | null) =>
  request<{ok: number;failed: Array<{id: string;code?: string;message: string;}>;}>('/api/v1/nodes/batch', {
    method: 'POST',
    body: JSON.stringify({ action, ids, parentId: parentId ?? null })
  }),

  listAppPasswords: () => request<{items: AppPassword[];}>('/api/v1/app-passwords'),

  createAppPassword: (label: string) =>
  request<{item: AppPassword;secret: string;}>('/api/v1/app-passwords', {
    method: 'POST',
    body: JSON.stringify({ label })
  }),

  revokeAppPassword: (id: string) =>
  request<null>(`/api/v1/app-passwords/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  listAudit: (limit = 50) => request<{items: AuditItem[];}>(`/api/v1/audit?limit=${limit}`),

  adminAudit: (params: { limit?: number; offset?: number; userId?: string; action?: string; q?: string } = {}) => {
    const search = new URLSearchParams();
    if (params.limit !== undefined) search.set('limit', String(params.limit));
    if (params.offset !== undefined) search.set('offset', String(params.offset));
    if (params.userId) search.set('userId', params.userId);
    if (params.action) search.set('action', params.action);
    if (params.q) search.set('q', params.q);
    return request<{ items: AdminAuditItem[]; total: number; limit: number; offset: number }>(
      `/api/v1/admin/audit?${search.toString()}`,
    );
  },

  adminAuditDelete: (params: { userId?: string; action?: string; before?: string } = {}) =>
    request<{ deleted: number }>('/api/v1/admin/audit', {
      method: 'DELETE',
      body: JSON.stringify(params),
    }),

  listPasskeys: () => request<{items: PasskeyItem[];}>('/api/v1/auth/passkeys'),

  passkeyRegisterOptions: () =>
  request<{challengeId: string;options: PublicKeyCredentialCreationOptionsJSON;}>(
    '/api/v1/auth/passkeys/options',
    { method: 'POST' }
  ),

  passkeyRegister: (input: {
    challengeId: string;
    response: RegistrationResponseJSON;
    name?: string;
  }) =>
  request<{passkey: PasskeyItem;}>('/api/v1/auth/passkeys', {
    method: 'POST',
    body: JSON.stringify(input)
  }),

  deletePasskey: (id: string) =>
  request<null>(`/api/v1/auth/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  passkeyLoginOptions: (email?: string) =>
  request<{challengeId: string;options: PublicKeyCredentialRequestOptionsJSON;}>(
    '/api/v1/auth/login/passkey/options',
    { method: 'POST', body: JSON.stringify({ email: email ?? '' }) }
  ),

  passkeyLogin: (challengeId: string, response: AuthenticationResponseJSON) =>
  request<{user: Me;expiresAt: string;}>('/api/v1/auth/login/passkey', {
    method: 'POST',
    body: JSON.stringify({ challengeId, response })
  }),

  cookieStatus: () => request<CookieStatus>('/api/v1/cookies'),

  saveCookies: (text: string) =>
  fetch('/api/v1/cookies', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'text/plain' },
    body: text
  }).then(async (response) => {
    const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      throw new ApiError(
        response.status,
        String(data.error ?? 'cookie_failed'),
        String(data.message ?? tr("保存失败"))
      );
    }
    return data as unknown as CookieStatus;
  }),

  deleteCookies: () => request<null>('/api/v1/cookies', { method: 'DELETE' }),

  storageOverview: () => request<StorageOverview>('/api/v1/system/storage'),

  setQuota: (quotaBytes: number) =>
  request<{quotaBytes: number;usedBytes: number;}>('/api/v1/system/quota', {
    method: 'PATCH',
    body: JSON.stringify({ quotaBytes })
  }),

  toolVersions: () =>
  request<{aria2: string;ffmpeg: string;ytdlp: string;ytdlpPath: string;}>('/api/v1/system/tools'),

  /** 打包下载：直接给浏览器跳转，不需要 fetch */
  archiveUrl: (ids: string[]) =>
  `/api/v1/nodes/archive?ids=${ids.map((id) => encodeURIComponent(id)).join(',')}`,

  extractNode: (id: string, targetParentId?: string | null) =>
  request<{folderNodeId: string;fileCount: number;totalBytes: number;skipped: number;}>(
    `/api/v1/nodes/${encodeURIComponent(id)}/extract`,
    { method: 'POST', body: JSON.stringify({ targetParentId: targetParentId ?? null }) }
  ),

  restartDownloader: () =>
  request<{ok: boolean;}>('/api/v1/system/downloader/restart', { method: 'POST' }),

  upgradeTool: (tool: 'ytdlp' | 'aria2' | 'ffmpeg') =>
  request<{ok: boolean;tool: string;before: string;after: string;restartRequired: boolean;log?: string;}>(
    '/api/v1/system/tools/upgrade',
    { method: 'POST', body: JSON.stringify({ tool }) }
  ),

  purgeNode: (id: string) =>
  request<{freedBytes: number;removedBlobs: number;}>(
    `/api/v1/trash/${encodeURIComponent(id)}`,
    { method: 'DELETE' }
  ),

  createUpload: (input: {name: string;size: number;parentId?: string | null;sha256?: string;}) =>
  request<UploadSession>('/api/v1/uploads', {
    method: 'POST',
    body: JSON.stringify(input)
  }),

  getUpload: (id: string) => request<UploadSession>(`/api/v1/uploads/${encodeURIComponent(id)}`),

  abortUpload: (id: string) =>
  request<null>(`/api/v1/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  completeUpload: (id: string, signal?: AbortSignal) =>
  request<{nodeId: string;sha256: string;deduped: boolean;node: NodeDto;}>(
    `/api/v1/uploads/${encodeURIComponent(id)}/complete`,
    { method: 'POST', signal }
  ),

  uploadChunk(
  uploadId: string,
  idx: number,
  chunk: Blob,
  onProgress?: (loaded: number) => void,
  signal?: AbortSignal)
  : Promise<{received: number[];}> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new ApiError(0, 'aborted', tr("上传已暂停")));
        return;
      }
      const xhr = new XMLHttpRequest();
      const onAbort = () => xhr.abort();
      signal?.addEventListener('abort', onAbort, { once: true });
      const cleanup = () => signal?.removeEventListener('abort', onAbort);
      xhr.open('PUT', `/api/v1/uploads/${encodeURIComponent(uploadId)}/chunks/${idx}`, true);
      xhr.withCredentials = true;
      xhr.setRequestHeader('content-type', 'application/octet-stream');
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress?.(event.loaded);
      };
      xhr.onerror = () => {
        cleanup();
        reject(new ApiError(0, 'network_error', tr("网络中断，分片上传失败")));
      };
      xhr.onabort = () => {
        cleanup();
        reject(new ApiError(0, 'aborted', tr("上传已暂停")));
      };
      xhr.onload = () => {
        cleanup();
        let data: Record<string, unknown> = {};
        if (xhr.responseText) {
          try {
            data = JSON.parse(xhr.responseText) as Record<string, unknown>;
          } catch {

            // 非 JSON 响应（例如网关错误页）按状态码处理
          }}
        if (xhr.status === 204) {
          resolve({ received: [] });
          return;
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(
            new ApiError(
              xhr.status,
              String(data.error ?? 'chunk_failed'),
              String(data.message ?? tr`分片上传失败（${xhr.status}）`)
            )
          );
          return;
        }
        resolve(data as {received: number[];});
      };
      xhr.send(chunk);
    });
  },

  contentUrl: (node: NodeDto, download = false) =>
  `/api/v1/nodes/${encodeURIComponent(node.id)}/content${download ? '?download=1' : ''}`
};