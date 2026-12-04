import { getLanguage } from './index.js';

/**
 * API 错误码 → 英文提示。
 * 服务端 message 仍是中文；英文界面下优先用稳定错误码映射，
 * 未覆盖的码按 HTTP 状态给通用英文，保证不会漏出中文。
 */
const EN_ERRORS: Record<string, string> = {
  invalid_credentials: 'Incorrect email or password.',
  unauthenticated: 'Your session has expired. Please sign in again.',
  unauthorized: 'Authentication required.',
  account_disabled: 'This account has been disabled. Contact the administrator.',
  bad_current_password: 'The current password is incorrect.',
  bad_password: 'The new password must be different from the current one.',
  weak_password: 'The password is too weak.',
  bad_code: 'The code is incorrect or has expired.',
  code_required: 'Enter the verification code first.',
  too_many: 'Too many requests. Please try again later.',
  too_many_attempts: 'Too many failed attempts. Please try again later.',
  smtp_not_configured: 'Email is not configured, so this action is unavailable right now.',
  mail_failed: "Couldn't send the email. Please try again.",
  bad_private_password: 'The short password must be 4–8 digits.',
  private_locked: 'The private folder is locked. Enter the short password first.',
  private: 'Private files and the root folder cannot be shared.',
  owner_protected: 'The owner account must be changed in Account & password.',
  email_taken: 'That email address is already in use.',
  invite_invalid: 'This invite link is invalid, expired, or already used.',
  target_not_found: 'The destination no longer exists.',
  forbidden: "You don't have permission to do that.",
  not_found: 'Not found.',
  name_taken: 'A file or folder with that name already exists.',
  conflict: 'A file or folder with that name already exists.',
  invalid_name: 'That name is not allowed.',
  quota_exceeded: 'Not enough storage quota.',
  disk_full: 'The server is out of disk space.',
  too_large: 'The file is too large.',
  limit_reached: 'The limit has been reached.',
  daily_limit: 'The daily download limit has been reached.',
  too_many_tasks: 'Too many download tasks. Please wait for one to finish.',
  duplicate_task: 'This download is already in the queue.',
  bad_magnet: 'That magnet link is invalid.',
  bad_scheme: 'Only HTTP(S) and magnet links are supported.',
  bad_email: 'Enter a valid email address.',
  ssrf_blocked: 'That address is not allowed.',
  not_supported: 'This operation is not supported.',
  not_archive: 'This file is not a supported archive.',
  bad_archive: 'The archive is corrupt or unsupported.',
  checksum_mismatch: 'The uploaded file did not match its checksum.',
  chunk_size_mismatch: 'An upload chunk had the wrong size.',
  chunk_out_of_range: 'An upload chunk was out of range.',
  incomplete: 'The upload is incomplete.',
  not_trashed: 'That item is not in the trash.',
  restore_conflict: 'A file with that name already exists.',
  cycle: "You can't move a folder into itself.",
  in_share: 'This item is shared. Revoke the share first.',
  is_directory: 'This item is a folder.',
  not_a_directory: 'This item is not a folder.',
  not_a_file: 'This item is not a file.',
  not_dir: 'This item is not a folder.',
  parent_not_dir: 'The destination is not a folder.',
  parent_not_found: 'The destination folder no longer exists.',
  revoked: 'This link has been revoked.',
  expired: 'This link or session has expired.',
  exists: 'This item already exists.',
  passkey_exists: 'A passkey for this account already exists on this device.',
  no_passkey: 'No passkey was found.',
  passkey_failed: 'Passkey verification failed.',
  challenge_expired: 'Verification expired. Please try again.',
  too_many_passkeys: 'You have reached the passkey limit.',
  locked: 'This resource is locked. Retry with the current version.',
  internal: 'Server error. Please try again later.',
  http_error: 'Request failed.',
  failed: 'Operation failed. Please try again.',
};

function statusMessage(status: number): string {
  switch (status) {
    case 0:
      return 'Network error. Check your connection and try again.';
    case 400:
      return 'Invalid request.';
    case 401:
      return 'Please sign in again.';
    case 403:
      return "You don't have permission to do that.";
    case 404:
      return 'Not found.';
    case 409:
      return 'This action conflicts with the current state.';
    case 413:
      return 'The file is too large.';
    case 423:
      return 'This resource is locked.';
    case 429:
      return 'Too many requests. Please try again later.';
    case 502:
      return 'The service is temporarily unavailable.';
    case 503:
      return 'The service is temporarily unavailable.';
    case 507:
      return 'Not enough storage quota.';
    default:
      return status >= 500 ? 'Server error. Please try again later.' : 'Request failed.';
  }
}

export function localizeApiError(code: string, status: number, fallback: string): string {
  if (getLanguage() !== 'en') return fallback;
  return EN_ERRORS[code] ?? statusMessage(status);
}
