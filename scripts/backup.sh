#!/usr/bin/env bash
# 备份 = pg_dump + drive 卷打包。blobs 是内容寻址的，恢复时按需解包即可。
set -euo pipefail

STAMP="${1:-$(date +%Y%m%d-%H%M%S)}"
DEST="${DEST:-./backups/$STAMP}"
PG_USER="${POSTGRES_USER:-shiqu}"
PG_DB="${POSTGRES_DB:-shiqu}"
VOLUME="${DRIVE_VOLUME:-shiqu_drive}"

mkdir -p "$DEST"

echo "[backup] 导出数据库 → $DEST/db.dump"
docker exec shiqu-postgres pg_dump -U "$PG_USER" -d "$PG_DB" -Fc > "$DEST/db.dump"

echo "[backup] 打包 drive 卷（${VOLUME}）→ $DEST/drive.tgz"
docker run --rm \
  -v "$VOLUME":/data:ro \
  -v "$(cd "$DEST" && pwd)":/backup \
  alpine:3 sh -c 'tar czf /backup/drive.tgz -C /data .'

echo "[backup] 完成："
ls -lh "$DEST"
echo
echo "恢复顺序：先 restore 数据库，再解包 drive（blobs 只增不改，多出来的孤儿会被 GC 收走）。"
