import { tr } from "../i18n/index.js";
import { browserSupportsWebAuthn } from '@simplewebauthn/browser';
import { ApiError } from './api.js';

/** 把 WebAuthn 的 DOMException / 后端错误翻译成能看懂的话 */
export function passkeyErrorMessage(error: unknown, fallback = tr("通行密钥操作失败")): string {
  if (error instanceof ApiError) return error.message;
  const name = error instanceof Error ? error.name : '';
  switch (name) {
    case 'NotAllowedError':
      return tr("操作已取消，或验证超时");
    case 'SecurityError':
      return tr("当前地址不支持通行密钥（需要 HTTPS 或 localhost）");
    case 'InvalidStateError':
      return tr("这台设备上已经有同一账号的通行密钥，请直接用指纹或安全密钥登录");
    case 'NotSupportedError':
      return tr("当前浏览器或设备不支持通行密钥");
    case 'AbortError':
      return tr("操作被中断，请重试");
    default:
      return error instanceof Error ? error.message : fallback;
  }
}

export { browserSupportsWebAuthn };