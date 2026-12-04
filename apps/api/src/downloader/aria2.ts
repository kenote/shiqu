export interface Aria2File {
  index: string;
  path: string;
  length: string;
  completedLength: string;
}

export interface Aria2Status {
  gid: string;
  status: 'active' | 'waiting' | 'paused' | 'error' | 'complete' | 'removed';
  totalLength: string;
  completedLength: string;
  downloadSpeed: string;
  errorMessage?: string;
  files?: Aria2File[];
  dir?: string;
  connections?: string;
  numSeeders?: string;
  bittorrent?: { info?: { name?: string } };
}

export class Aria2Error extends Error {
  override name = 'Aria2Error';
}

/**
 * aria2 JSON-RPC。只走容器内网，端口 6800 不对外。
 */
export class Aria2Client {
  private seq = 0;

  constructor(
    private readonly url: string,
    private readonly secret: string,
  ) {}

  async call<T>(method: string, params: unknown[] = []): Promise<T> {
    this.seq += 1;
    const body = {
      jsonrpc: '2.0',
      id: `shiq-${this.seq}`,
      method,
      params: [`token:${this.secret}`, ...params],
    };

    let response: Response;
    try {
      response = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8000),
      });
    } catch (err) {
      throw new Aria2Error(`aria2 连不上：${(err as Error).message}`);
    }

    const json = (await response.json().catch(() => null)) as
      | { result?: T; error?: { code: number; message: string } }
      | null;
    if (!json) throw new Aria2Error('aria2 返回了非 JSON 响应');
    if (json.error) throw new Aria2Error(`aria2 错误 ${json.error.code}：${json.error.message}`);
    return json.result as T;
  }

  addUri(uris: string[], options: Record<string, string>): Promise<string> {
    return this.call<string>('aria2.addUri', [uris, options]);
  }

  tellStatus(gid: string): Promise<Aria2Status> {
    return this.call<Aria2Status>('aria2.tellStatus', [
      gid,
      [
        'gid',
        'status',
        'totalLength',
        'completedLength',
        'downloadSpeed',
        'connections',
        'numSeeders',
        'errorMessage',
        'files',
        'dir',
        'bittorrent',
      ],
    ]);
  }

  pause(gid: string): Promise<string> {
    return this.call<string>('aria2.forcePause', [gid]);
  }

  unpause(gid: string): Promise<string> {
    return this.call<string>('aria2.unpause', [gid]);
  }

  remove(gid: string): Promise<string> {
    return this.call<string>('aria2.forceRemove', [gid]);
  }

  removeResult(gid: string): Promise<string> {
    return this.call<string>('aria2.removeDownloadResult', [gid]);
  }

  version(): Promise<{ version: string }> {
    return this.call<{ version: string }>('aria2.getVersion');
  }
}
