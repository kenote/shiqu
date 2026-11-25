import { isInPrivateTree } from '@shiqu/core';
import type { FastifyRequest } from 'fastify';
import type { Pool } from '@shiqu/core';
import { requirePrivateUnlocked } from '../plugins/auth.js';

/** 节点为空（根目录/不存在）不用管；落在私密树里就必须已解锁 */
export async function requirePrivatePath(
  request: FastifyRequest,
  pool: Pool,
  nodePath: string | null | undefined,
): Promise<void> {
  if (!nodePath) return;
  const user = request.user;
  if (!user) return;
  if (await isInPrivateTree(pool, user.id, { path: nodePath })) {
    requirePrivateUnlocked(request);
  }
}

export async function requirePrivateNode(
  request: FastifyRequest,
  pool: Pool,
  node: { path: string } | null | undefined,
): Promise<void> {
  if (!node) return;
  const user = request.user;
  if (!user) return;
  if (await isInPrivateTree(pool, user.id, node)) {
    requirePrivateUnlocked(request);
  }
}
