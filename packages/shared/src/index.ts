/**
 * 前后端共享的契约类型。只放类型与常量，不放运行时逻辑。
 */

export const APP_NAME = 'shiqu' as const;
export const APP_TITLE = '石渠' as const;

export type HealthState = 'ok' | 'degraded' | 'down';

export interface CheckResult {
  ok: boolean;
  detail?: string;
  latencyMs?: number;
}

export interface StorageCheck extends CheckResult {
  root?: string;
  freeBytes?: number;
  totalBytes?: number;
  usedPercent?: number;
}

export interface HealthReport {
  app: typeof APP_NAME;
  title: typeof APP_TITLE;
  version: string;
  status: HealthState;
  uptimeSeconds: number;
  checks: {
    db: CheckResult;
    storage: StorageCheck;
  };
  now: string;
}
