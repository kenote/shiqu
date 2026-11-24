export interface YtdlpStatus {
  status: 'running' | 'complete' | 'error' | 'canceled';
  downloaded: number;
  total: number | null;
  speed: number;
  error: string | null;
}

/**
 * downloader 容器里的控制面。yt-dlp 与 ffmpeg 都只能在那个容器里跑，
 * api 通过内网 HTTP + token 指挥它。
 */
export class YtdlpClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
  ) {}

  private async call<T>(path: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-internal-token': this.token,
        ...(init.headers ?? {}),
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await response.text();
    const data = text ? (JSON.parse(text) as T & { error?: string }) : null;
    if (!response.ok) {
      throw new Error(`控制面 ${response.status}：${(data as { error?: string } | null)?.error ?? text}`);
    }
    return data as T;
  }

  start(
    taskId: string,
    url: string,
    dir: string,
    options: { cookiesPath?: string | null; quality?: string | null } = {},
  ): Promise<{ ok: boolean }> {
    return this.call('/ytdlp', {
      method: 'POST',
      body: JSON.stringify({
        taskId,
        url,
        dir,
        cookiesPath: options.cookiesPath ?? null,
        quality: options.quality ?? null,
      }),
    });
  }

  status(taskId: string): Promise<YtdlpStatus> {
    return this.call(`/ytdlp/${encodeURIComponent(taskId)}`);
  }

  cancel(taskId: string): Promise<{ ok: boolean }> {
    return this.call(`/ytdlp/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  }

  versions(): Promise<{ aria2: string; ffmpeg: string; ytdlp: string; ytdlpPath: string }> {
    return this.call('/versions');
  }

  upgrade(tool: 'ytdlp' | 'aria2' | 'ffmpeg'): Promise<{
    ok: boolean;
    tool: string;
    before: string;
    after: string;
    restartRequired: boolean;
    log?: string;
  }> {
    return this.call(
      '/upgrade',
      { method: 'POST', body: JSON.stringify({ tool }) },
      // apt / pip 都可能跑几分钟
      10 * 60 * 1000,
    );
  }

  /** 重启 downloader 容器（容器内让主进程退出，靠 restart 策略拉起） */
  restart(): Promise<{ ok: boolean }> {
    return this.call('/restart', { method: 'POST', body: '{}' }, 5_000);
  }

  async thumb(src: string, dest: string): Promise<boolean> {
    try {
      const result = await this.call<{ ok: boolean }>('/thumb', {
        method: 'POST',
        body: JSON.stringify({ src, dest }),
      });
      return result.ok;
    } catch {
      return false;
    }
  }
}
