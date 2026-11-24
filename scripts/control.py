#!/usr/bin/env python3
"""downloader 容器的内部控制面：yt-dlp 任务 + ffmpeg 缩略图。

只监听容器内网，靠 X-Internal-Token 校验；6800(aria2) 与 6900(这里) 都不 publish。
"""
import json
import os
import shutil
import signal
import subprocess
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

TOKEN = os.environ.get("INTERNAL_TOKEN", "")
TASKS = {}
LOCK = threading.Lock()


def task_snapshot(task_id):
    with LOCK:
        task = TASKS.get(task_id)
        return dict(task) if task else None


QUALITY_FORMATS = {
    "1080": "bv*[height<=1080]+ba/b[height<=1080]/bv*+ba/b",
    "720": "bv*[height<=720]+ba/b[height<=720]/bv*+ba/b",
    "480": "bv*[height<=480]+ba/b[height<=480]/bv*+ba/b",
    "best": "bv*+ba/b",
}
# 纯音视频分离、没有合并流的站点，最后一级兜底
FALLBACK_FORMAT = "bv*+ba/b"


def _spawn(task_id, cmd):
    """跑一条命令，边读边更新进度；返回 (退出码, 最后一行输出)。"""
    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, bufsize=1
        )
    except Exception as exc:  # noqa: BLE001
        return 1, str(exc)

    with LOCK:
        TASKS[task_id]["proc"] = proc

    last = ""
    for line in proc.stdout:
        line = line.strip()
        if line.startswith("download:"):
            parts = line[len("download:"):].split()
            try:
                downloaded = int(float(parts[0])) if len(parts) > 0 else 0
                total = int(float(parts[1])) if len(parts) > 1 else 0
                speed = int(float(parts[2])) if len(parts) > 2 else 0
            except ValueError:
                continue
            with LOCK:
                if task_id in TASKS:
                    TASKS[task_id].update(
                        downloaded=downloaded,
                        total=total if total > 0 else None,
                        speed=speed,
                    )
        elif line:
            last = line

    code = proc.wait()
    with LOCK:
        TASKS[task_id].pop("proc", None)
    return code, last


def run_ytdlp(task_id, url, outdir, cookies_path=None, quality="1080"):
    os.makedirs(outdir, exist_ok=True)
    base = [
        "--no-playlist",
        "--newline",
        "--no-warnings",
        "--no-mtime",
        "-P", outdir,
        "-o", "%(title).150B [%(id)s].%(ext)s",
        "--progress-template",
        "download:%(progress.downloaded_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s",
    ]
    if cookies_path:
        base += ["--cookies", cookies_path]

    def build(fmt):
        return ["python3", "-m", "yt_dlp", *base, "-f", fmt, "--merge-output-format", "mp4", url]

    fmt = QUALITY_FORMATS.get(quality or "1080", QUALITY_FORMATS["1080"])
    print(f"[control] ytdlp start task={task_id} quality={quality} fmt={fmt}", flush=True)

    code, last = _spawn(task_id, build(fmt))

    # 指定画质不存在（或只有分离流）时，退回最高可用，而不是直接失败
    if code != 0 and "requested format is not available" in (last or "").lower() and fmt != FALLBACK_FORMAT:
        print(f"[control] 画质 {quality}p 不可用，回退到最高可用画质重试", flush=True)
        code, last = _spawn(task_id, build(FALLBACK_FORMAT))

    with LOCK:
        if task_id not in TASKS:
            return
        if TASKS[task_id].get("canceled"):
            TASKS[task_id].update(status="canceled", speed=0)
        elif code == 0:
            TASKS[task_id].update(status="complete", speed=0, error=None)
        else:
            TASKS[task_id].update(status="error", speed=0, error=(last or f"yt-dlp 退出码 {code}")[:500])


def make_thumb(src, dest):
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    for seek in ("1", "0"):
        result = subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-ss", seek, "-i", src,
             "-frames:v", "1", "-vf", "scale=480:-2", dest],
            capture_output=True,
        )
        if result.returncode == 0 and os.path.exists(dest):
            return True
    return False


def _aria2_pids():
    """找出容器里的 aria2c 进程（control.py 和它一样挂在 tini 下面）。"""
    pids = []
    try:
        entries = os.listdir("/proc")
    except OSError:
        return pids
    for entry in entries:
        if not entry.isdigit():
            continue
        try:
            with open(f"/proc/{entry}/cmdline", "rb") as fh:
                argv = fh.read().split(b"\0")
        except OSError:
            continue
        if argv and os.path.basename(argv[0].decode("utf-8", "ignore")).startswith("aria2c"):
            pids.append(int(entry))
    return pids


def _restart_container():
    """重启 downloader：让主进程退出，tini 结束后容器按 restart 策略重新拉起。

    先 sleep 一下，保证 /restart 的 HTTP 响应已经发回给 api。
    """
    time.sleep(0.8)
    pids = _aria2_pids()
    print(f"[control] restart requested, aria2c pids={pids}", flush=True)
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except OSError:
            pass
    if not pids:
        try:
            os.kill(1, signal.SIGTERM)
        except OSError:
            pass


UPGRADE_LOCK = threading.Lock()
LAST_UPGRADE = {"tool": None, "at": None, "ok": None, "detail": None}


def tool_versions():
    def run(cmd):
        try:
            out = subprocess.run(cmd, capture_output=True, text=True, timeout=15)
            return (out.stdout or out.stderr).strip().splitlines()[0] if (out.stdout or out.stderr) else "?"
        except Exception as exc:  # noqa: BLE001
            return f"error: {exc}"

    return {
        "aria2": run(["aria2c", "--version"]),
        "ffmpeg": run(["ffmpeg", "-version"]),
        "ytdlp": run(["python3", "-m", "yt_dlp", "--version"]),
        "ytdlpPath": os.environ.get("PYTHONPATH", ""),
    }


def upgrade_tool(tool):
    if tool == "ytdlp":
        target = "/data/tools/py"
        os.makedirs(target, exist_ok=True)
        before = tool_versions()["ytdlp"]
        result = subprocess.run(
            ["pip3", "install", "--no-cache-dir", "--upgrade", "--target", target, "yt-dlp"],
            capture_output=True, text=True, timeout=300,
        )
        after = tool_versions()["ytdlp"]
        return result.returncode == 0, before, after, (result.stdout + result.stderr)[-800:]

    if tool in ("aria2", "ffmpeg"):
        packages = ["aria2"] if tool == "aria2" else ["ffmpeg"]
        before = tool_versions()[tool]
        subprocess.run(["apt-get", "update", "-qq"], capture_output=True, timeout=180)
        result = subprocess.run(
            ["apt-get", "install", "-y", "--only-upgrade", *packages],
            capture_output=True, text=True, timeout=600,
        )
        after = tool_versions()[tool]
        return result.returncode == 0, before, after, (result.stdout + result.stderr)[-800:]

    return False, "?", "?", f"unknown tool: {tool}"


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):  # 安静
        return

    def _authorized(self):
        return TOKEN and self.headers.get("x-internal-token") == TOKEN

    def _send(self, code, payload=None, raw=None, content_type="application/json"):
        body = raw if raw is not None else json.dumps(payload or {}).encode()
        self.send_response(code)
        self.send_header("content-type", content_type)
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        if body:
            self.wfile.write(body)

    def _json_body(self):
        length = int(self.headers.get("content-length") or 0)
        if length <= 0:
            return {}
        try:
            return json.loads(self.rfile.read(length).decode())
        except Exception:  # noqa: BLE001
            return {}

    def do_GET(self):  # noqa: N802
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        path = urlparse(self.path).path
        if path == "/versions":
            return self._send(200, tool_versions())
        if path.startswith("/ytdlp/"):
            task_id = path[len("/ytdlp/"):]
            task = task_snapshot(task_id)
            if not task:
                return self._send(404, {"error": "not_found"})
            task.pop("proc", None)
            return self._send(200, task)
        return self._send(404, {"error": "not_found"})

    def do_POST(self):  # noqa: N802
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        path = urlparse(self.path).path
        body = self._json_body()

        if path == "/ytdlp":
            task_id = body.get("taskId")
            url = body.get("url")
            outdir = body.get("dir")
            if not all([task_id, url, outdir]):
                return self._send(400, {"error": "missing_fields"})
            cookies_path = body.get("cookiesPath")
            quality = body.get("quality") or "1080"
            with LOCK:
                TASKS[task_id] = {
                    "status": "running", "downloaded": 0, "total": None,
                    "speed": 0, "error": None, "started": time.time(),
                }
            threading.Thread(
                target=run_ytdlp, args=(task_id, url, outdir, cookies_path, quality), daemon=True
            ).start()
            return self._send(200, {"ok": True})

        if path == "/upgrade":
            tool = body.get("tool")
            if not UPGRADE_LOCK.acquire(blocking=False):
                return self._send(409, {"error": "busy", "message": "已有升级在进行中"})
            try:
                ok, before, after, detail = upgrade_tool(tool)
                LAST_UPGRADE.update(
                    tool=tool, at=time.time(), ok=ok,
                    detail={"before": before, "after": after, "log": detail},
                )
                return self._send(200 if ok else 500, {
                    "ok": ok, "tool": tool, "before": before, "after": after,
                    "restartRequired": tool in ("aria2", "ffmpeg"),
                    "log": detail[-400:],
                })
            finally:
                UPGRADE_LOCK.release()

        if path == "/restart":
            # 先回包，再在后台让容器退出；api 侧只关心指令是否送达
            threading.Thread(target=_restart_container, daemon=True).start()
            return self._send(202, {"ok": True, "restarting": True})

        if path == "/thumb":
            src, dest = body.get("src"), body.get("dest")
            if not src or not dest or not os.path.exists(src):
                return self._send(400, {"error": "bad_request"})
            ok = make_thumb(src, dest)
            return self._send(200 if ok else 500, {"ok": ok})

        return self._send(404, {"error": "not_found"})

    def do_DELETE(self):  # noqa: N802
        if not self._authorized():
            return self._send(401, {"error": "unauthorized"})
        path = urlparse(self.path).path
        if path.startswith("/ytdlp/"):
            task_id = path[len("/ytdlp/"):]
            with LOCK:
                task = TASKS.get(task_id)
                if not task:
                    return self._send(404, {"error": "not_found"})
                task["canceled"] = True
                proc = task.get("proc")
            if proc and proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    proc.kill()
            return self._send(200, {"ok": True})
        return self._send(404, {"error": "not_found"})


if __name__ == "__main__":
    port = int(os.environ.get("CONTROL_PORT", "6900"))
    if shutil.which("yt-dlp") is None:
        print("[control] 警告：yt-dlp 不在 PATH 里", flush=True)
    print(f"[control] listening on :{port}", flush=True)
    ThreadingHTTPServer(("0.0.0.0", port), Handler).serve_forever()
