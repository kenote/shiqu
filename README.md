# 石渠 / Shiqu

个人云盘。取自汉代皇家藏书阁「石渠阁」——语义就是"个人收藏的档案库"。

内容寻址存储 + WebDAV + 离线下载（aria2 / yt-dlp），单用户，自托管。

## 状态

设计定稿（开发文档 v0.3），**M0 尚未开工**。

## 已拍板

| 议题 | 决定 |
|---|---|
| 做种 | 不做种，下完即停，`import()` 只走 `rename` |
| 域名 / Caddy | 阶段 A 暂不启用，内网 `http://<ip>:8080` 直连 |
| 并发 | 单实例；SSE、锁、限流都在进程内/PG |
| 磁盘预留 | 不做种不占双份；BT 按 1.2×、视频合流按 2.2× |

## 文档

- [开发文档 v0.3](docs/个人云盘-开发文档-v0.3.md) —— 唯一规格
- [v0.2 技术评审](docs/个人云盘-v0.2-技术评审.md) —— 问题清单与修订依据

## 布局（规划）

```text
shiqu/
├── apps/
│   ├── api/          # Fastify：REST + /dav + SSE + 静态托管
│   └── web/          # React + Vite + Tailwind
├── packages/
│   ├── core/         # nodes/blobs 领域服务，REST 与 WebDAV 共用
│   └── shared/       # 类型、DTO、校验
├── migrations/       # SQL 迁移
├── docker/           # api.Dockerfile / downloader.Dockerfile
├── compose.yaml
└── docs/
```

约束：WebDAV 层不得直接 `import 'node:fs'`，只能经 `packages/core`；只有 core 知道 `blobs/`、`staging/` 路径。

## 常用命令（M0 落地后）

```bash
docker compose up -d          # 起 api + downloader + postgres
curl localhost:8080/healthz   # 自检：db、卷可写、剩余空间
```
