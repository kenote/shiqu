import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, type AppConfig } from '@shiqu/core';

const here = path.dirname(fileURLToPath(import.meta.url));

/** src/ 与 dist/ 都在 apps/api/<dir>，两级向上即仓库内 apps/ */
export const repoPaths = {
  migrations: path.resolve(here, '../../../migrations'),
  defaultWeb: path.resolve(here, '../../web/dist'),
};

export interface ApiConfig extends AppConfig {
  /** 前端构建产物目录；不存在时只提供 API */
  webDir: string;
}

export function loadApiConfig(env: NodeJS.ProcessEnv = process.env): ApiConfig {
  const base = loadConfig(env);
  const webDir = path.resolve(env.WEB_DIR?.trim() || repoPaths.defaultWeb);
  return { ...base, webDir };
}

export function hasWebBuild(webDir: string): boolean {
  return existsSync(path.join(webDir, 'index.html'));
}

export { repoPaths as paths };
