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

export interface Quota {
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
}

export interface Me {
  id: string;
  email: string;
  quotaBytes: number;
  usedBytes: number;
  reservedBytes: number;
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

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    credentials: 'same-origin',
    ...init,
    headers: {
      accept: 'application/json',
      ...(init.body && !(init.body instanceof Blob) ? { 'content-type': 'application/json' } : {}),
      ...init.headers,
    },
  });

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : null;

  if (!response.ok) {
    throw new ApiError(
      response.status,
      String(data?.error ?? 'http_error'),
      String(data?.message ?? `请求失败（${response.status}）`),
      data?.detail,
    );
  }
  return data as T;
}

export const api = {
  me: () => request<{ user: Me }>('/api/v1/auth/me'),

  login: (email: string, password: string) =>
    request<{ user: Me; expiresAt: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),

  logout: () => request<null>('/api/v1/auth/logout', { method: 'POST' }),

  listNodes: (parentId?: string | null) =>
    request<{ parent: NodeDto | null; items: NodeDto[]; quota: Quota }>(
      parentId ? `/api/v1/nodes?parentId=${encodeURIComponent(parentId)}` : '/api/v1/nodes',
    ),

  createUpload: (input: { name: string; size: number; parentId?: string | null; sha256?: string }) =>
    request<UploadSession>('/api/v1/uploads', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  getUpload: (id: string) => request<UploadSession>(`/api/v1/uploads/${encodeURIComponent(id)}`),

  abortUpload: (id: string) =>
    request<null>(`/api/v1/uploads/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  completeUpload: (id: string) =>
    request<{ nodeId: string; sha256: string; deduped: boolean; node: NodeDto }>(
      `/api/v1/uploads/${encodeURIComponent(id)}/complete`,
      { method: 'POST' },
    ),

  async uploadChunk(uploadId: string, idx: number, chunk: Blob): Promise<{ received: number[] }> {
    const response = await fetch(
      `/api/v1/uploads/${encodeURIComponent(uploadId)}/chunks/${idx}`,
      {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/octet-stream' },
        body: chunk,
      },
    );
    if (response.status === 204) return { received: [] };
    const text = await response.text();
    const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!response.ok) {
      throw new ApiError(
        response.status,
        String(data.error ?? 'chunk_failed'),
        String(data.message ?? `分片上传失败（${response.status}）`),
      );
    }
    return data as { received: number[] };
  },

  contentUrl: (node: NodeDto, download = false) =>
    `/api/v1/nodes/${encodeURIComponent(node.id)}/content${download ? '?download=1' : ''}`,
};
