#!/usr/bin/env bash
# cron 入口：不把 % 写进 crontab（cron 会把 % 当换行），日期在这里算。
set -euo pipefail
cd /mnt/data/shiqu/app
DRIVE_PATH=/mnt/data/shiqu/drive \
  DEST="/mnt/data/shiqu/backups/$(date +%F)" \
  KEEP_DAYS="${KEEP_DAYS:-7}" \
  ./scripts/backup.sh
