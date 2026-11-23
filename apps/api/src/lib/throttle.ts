import { Transform, type Readable } from 'node:stream';

/**
 * 每用户一个令牌桶。容量 = 1 秒的额度，避免刚开始就爆一大段。
 */
class TokenBucket {
  private tokens: number;
  private last = Date.now();

  constructor(private readonly ratePerSecond: number) {
    this.tokens = ratePerSecond;
  }

  async take(bytes: number): Promise<void> {
    for (;;) {
      const now = Date.now();
      this.tokens = Math.min(
        this.ratePerSecond,
        this.tokens + ((now - this.last) / 1000) * this.ratePerSecond,
      );
      this.last = now;

      if (this.tokens >= bytes) {
        this.tokens -= bytes;
        return;
      }
      const waitMs = Math.ceil(((bytes - this.tokens) / this.ratePerSecond) * 1000);
      await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 250)));
    }
  }
}

const buckets = new Map<string, TokenBucket>();

export function bucketFor(key: string, bytesPerSecond: number): TokenBucket {
  let bucket = buckets.get(key);
  if (!bucket) {
    bucket = new TokenBucket(bytesPerSecond);
    buckets.set(key, bucket);
    // 简单的容量控制：桶太多时清掉一半（单实例、用户数很少）
    if (buckets.size > 500) {
      const keys = [...buckets.keys()].slice(0, 250);
      for (const k of keys) buckets.delete(k);
    }
  }
  return bucket;
}

export function throttle(stream: Readable, bucket: TokenBucket): Readable {
  const transform = new Transform({
    async transform(chunk: Buffer, _encoding, callback) {
      await bucket.take(chunk.length);
      callback(null, chunk);
    },
  });
  return stream.pipe(transform);
}
