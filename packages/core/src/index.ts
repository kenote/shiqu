export { loadConfig, ConfigError, type AppConfig, type LogLevel } from './config.js';
export { createPool, pingDb, type Pool } from './db.js';
export { migrate, MigrationError, type MigrateResult } from './migrate.js';
export {
  createPaths,
  ensureLayout,
  blobPathFor,
  shardOf,
  assertSha256,
  type StoragePaths,
} from './storage/paths.js';
export type { StorageDriver, BlobStat, DiskUsage } from './storage/driver.js';
export { LocalStorageDriver, StorageSelfCheckError } from './storage/local.js';
export { sweepStaging, type StagingGcOptions, type StagingGcResult } from './jobs/staging-gc.js';

export { hashPassword, verifyPassword, sha256Hex, sha256Bytes, newToken } from './auth/password.js';
export {
  createSession,
  findSessionUser,
  destroySession,
  purgeExpiredSessions,
  type SessionUser,
  type CreatedSession,
} from './auth/session.js';

export {
  createUser,
  findUserByEmail,
  findUserById,
  countUsers,
  ensureRootNode,
  setPassword,
  setQuota,
  setEmail,
  changePassword,
} from './services/users.js';
export {
  getNode,
  getNodeByPath,
  listChildren,
  getRootNode,
  countChildren,
  reservedUploadBytes,
  toNodeDto,
  type NodeDto,
} from './services/nodes.js';
export { validateName, InvalidNameError } from './services/names.js';
export { uniqueName } from './services/naming.js';

export {
  createInvite,
  findInviteByToken,
  consumeInvite,
  refundInvite,
  revokeInvite,
  listInvites,
  inviteIsUsable,
  inviteTokenHash,
  type CreateInviteInput,
  type InviteRow,
} from './services/invites.js';

export {
  deleteUserData,
  UserDataError,
  type DeleteUserResult,
  type UserDataErrorCode,
} from './services/user-data.js';
export {
  ensurePrivateRoot,
  isInPrivateTree,
  getPrivatePasswordHash,
  setPrivatePassword,
  unlockPrivateSession,
  lockPrivateSession,
  PRIVATE_ROOT_NAME,
  type PrivateRoot,
} from './services/privacy.js';

export {
  streamArchive,
  ArchiveError,
  type ArchiveErrorCode,
  type ArchiveResult,
} from './services/archive.js';

export {
  extractZipArchive,
  ExtractError,
  type ExtractErrorCode,
  type ExtractResult,
} from './services/extract.js';
export { writeAudit, listAudit, listAuditAll, deleteAuditLogs, type AuditEntry, type AuditRow, type AdminAuditRow, type AdminAuditQuery, type AdminAuditDeleteQuery } from './services/audit.js';
export { guessMime, INLINE_SAFE } from './services/mime.js';
export { importStagedFile, ImportError, type ImportInput, type ImportResult, type ImportErrorCode } from './services/import.js';
export {
  createUpload,
  getUpload,
  putChunk,
  completeUpload,
  abortUpload,
  pruneExpiredUploads,
  UploadError,
  type UploadDto,
  type UploadErrorCode,
} from './services/uploads.js';

export {
  createFolder,
  moveNode,
  trashNode,
  listTrash,
  restoreNode,
  purgeNode,
  purgeExpiredTrash,
  getAncestors,
  NodeError,
  type NodeErrorCode,
  type TrashItem,
  type PurgeResult,
} from './services/tree.js';

export {
  createShare,
  listShares,
  revokeShare,
  resolveShare,
  consumeDownload,
  hasActiveShareInSubtree,
  hashCode,
  verifyCode,
  ShareError,
  type ShareDto,
  type ShareRow,
  type ShareBundle,
  type ShareResolveReason,
  type ShareErrorCode,
} from './services/shares.js';

export {
  createAppPassword,
  listAppPasswords,
  revokeAppPassword,
  verifyAppPassword,
  APP_PASSWORD_LENGTH,
  type AppPasswordDto,
  type BasicVerifiedUser,
} from './services/app-passwords.js';

export { putFile, PutError, type PutResult } from './services/put.js';
export { copyNode, CopyError } from './services/copy.js';
export {
  createLock,
  refreshLock,
  releaseLock,
  locksAffecting,
  locksInSubtree,
  listActiveLocks,
  lockAppliesTo,
  purgeExpiredLocks,
  type DavLock,
} from './services/locks.js';

export {
  createDownloadTask,
  listDownloadTasks,
  getDownloadTask,
  listActiveTasks,
  countRunningTasks,
  updateTask,
  replaceTaskFiles,
  deleteDownloadTask,
  importStagedTree,
  cleanupTaskStaging,
  ensureStagingDir,
  type DownloadTaskDto,
  type DownloadKind,
  type DownloadStatus,
  type DownloadEngine,
} from './services/downloads.js';

export {
  setCookies,
  getCookieStatus,
  decryptCookies,
  deleteCookies,
  parseCookieFile,
  CookieError,
  type CookieStatus,
} from './services/cookies.js';

export { reconcileBlobs, type ReconcileStats } from './services/reconcile.js';

export {
  listPasskeys,
  getPasskeyByCredentialId,
  createPasskey,
  deletePasskey,
  markPasskeyUsed,
  saveChallenge,
  takeChallenge,
  type PasskeyItem,
  type PasskeyRecord,
  type ChallengeKind,
} from './services/passkeys.js';

export {
  issueCode,
  consumeCode,
  consumeCodes,
  isOwner,
  CodeError,
  type CodeCheck,
  type CodePurpose,
} from './services/auth-codes.js';
