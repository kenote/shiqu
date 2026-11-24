
FROM debian:bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      aria2 \
      ffmpeg \
      python3 \
      python3-pip \
      ca-certificates \
      nftables \
      curl \
      tini \
 && rm -rf /var/lib/apt/lists/*

# yt-dlp：走 pip 而不是 curl 单文件，便于锁定版本与依赖
ARG YTDLP_VERSION=2024.11.0
RUN pip3 install --no-cache-dir --break-system-packages "yt-dlp>=${YTDLP_VERSION}"

# 在线升级装到这里：镜像重建后仍然生效（/data 是持久卷）
ENV PYTHONPATH=/data/tools/py

COPY scripts/egress.sh /usr/local/bin/egress.sh
COPY scripts/downloader-entrypoint.sh /usr/local/bin/entrypoint.sh
COPY scripts/control.py /usr/local/bin/control.py
RUN chmod +x /usr/local/bin/egress.sh /usr/local/bin/entrypoint.sh /usr/local/bin/control.py

ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/entrypoint.sh"]
