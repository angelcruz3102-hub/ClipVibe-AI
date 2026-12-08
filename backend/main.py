"""
ClipVibe AI — Backend (v1.5.0 — Cloud Railway/Docker)
=====================================================================
FastAPI + Uvicorn para despliegue 100% en la nube (Railway / Docker).
Groq Whisper Turbo como motor principal de transcripción (ligero,
sin torch ni faster-whisper obligatorios). Cookies de YouTube y proxy
por variable de entorno. Compatibilidad total con yt-dlp en Linux
usando remote_components=ejs:github y deno como js_runtime.

Endpoints:
  GET  /api/health
  GET  /api/ai-status
  GET  /api/auth/status
  POST /api/login
  POST /api/sign-url
  POST /api/generate
  GET  /api/progress/{job_id}
  GET  /api/history
  DELETE /api/history/{job_id}
  GET  /api/analyze/{job_id}/{filename}          (GET/POST)
  POST /api/render/{job_id}/{filename}
  GET  /download/clip/{job_id}/{filename}
  GET  /download/srt/{job_id}/{filename}
  POST /api/live/start
  GET  /api/live/status/{job_id}
  GET  /api/live/segments/{job_id}
  GET  /api/live/file/{job_id}/{filename}
  POST /api/live/stop/{job_id}
  GET  /api/live/analyze/{job_id}/{filename}     (GET/POST)
  GET  /api/accounts
  POST /api/accounts
  DELETE /api/accounts/{acc_id}
=====================================================================
"""

from __future__ import annotations

# ========== 1. IMPORTS ==========
import os
import re
import io
import sys
import json
import time
import math
import uuid
import hmac
import base64
import shutil
import signal
import asyncio
import hashlib
import logging
import secrets
import threading
import subprocess
from contextlib import contextmanager
from pathlib import Path
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Request, Depends, Header, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import (
    JSONResponse,
    Response,
    FileResponse,
    StreamingResponse,
)
from pydantic import BaseModel, Field, field_validator, model_validator

try:
    from dotenv import load_dotenv
except Exception:  # pragma: no cover
    def load_dotenv(*_a, **_k):
        return False

import requests as _requests

# ========== 2. CONFIG / ENV ==========
BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")

HOST = os.environ.get("HOST", "0.0.0.0")
PORT = int(os.environ.get("PORT", "8000"))
APP_PASSWORD = (os.environ.get("APP_PASSWORD", "") or "").strip()

CORS_ORIGINS_ENV = os.environ.get(
    "CORS_ORIGINS",
    "http://localhost:3000,http://127.0.0.1:3000,https://*.github.io,capacitor://localhost,http://localhost,https://localhost",
).strip()
CORS_ORIGINS = (
    ["*"]
    if CORS_ORIGINS_ENV == "*"
    else [o.strip() for o in CORS_ORIGINS_ENV.split(",") if o.strip()]
)

SIGNING_SECRET_ENV = (os.environ.get("SIGNING_SECRET", "") or "").strip()
SESSION_TTL_HOURS = max(1.0, float(os.environ.get("SESSION_TTL_HOURS", "168")))
SIGNED_URL_TTL_MINUTES = max(
    1.0, float(os.environ.get("SIGNED_URL_TTL_MINUTES", "240"))
)
REQUIRE_SIGNED_URLS = os.environ.get("REQUIRE_SIGNED_URLS", "true").lower() in (
    "1", "true", "yes",
)

# --- YouTube: cookies y proxy ---
YT_COOKIES_FILE = os.environ.get("YT_COOKIES_FILE", "").strip()
YOUTUBE_COOKIES_B64 = os.environ.get("YOUTUBE_COOKIES_B64", "").strip()
YOUTUBE_PROXY = os.environ.get("YOUTUBE_PROXY", "").strip()

# --- Whisper / Groq ---
WHISPER_MODEL = os.environ.get("WHISPER_MODEL", "small")
WHISPER_DEVICE = os.environ.get("WHISPER_DEVICE", "auto")
WHISPER_COMPUTE_TYPE = os.environ.get("WHISPER_COMPUTE_TYPE", "auto")
WHISPER_BEAM_SIZE = max(1, int(os.environ.get("WHISPER_BEAM_SIZE", "1")))

GROQ_WHISPER_MODEL = os.environ.get("GROQ_WHISPER_MODEL", "whisper-large-v3-turbo").strip()
GROQ_WHISPER_MAX_BYTES = int(os.environ.get("GROQ_WHISPER_MAX_BYTES", str(24 * 1024 * 1024)))

GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip()

GROQ_API_KEY = os.environ.get("GROQ_API_KEY", "").strip()
GROQ_MODEL = os.environ.get("GROQ_MODEL", "llama-3.3-70b-versatile").strip()

USE_NVENC = os.environ.get("USE_NVENC", "false").lower() == "true"

DEFAULT_SUBTITLE_STYLE = os.environ.get("DEFAULT_SUBTITLE_STYLE", "hormozi")
DEFAULT_SUBTITLE_POSITION = os.environ.get("DEFAULT_SUBTITLE_POSITION", "bottom")
DEFAULT_SUBTITLE_SIZE = int(os.environ.get("DEFAULT_SUBTITLE_SIZE", "72"))
DEFAULT_SUBTITLE_COLOR = os.environ.get("DEFAULT_SUBTITLE_COLOR", "#FFFFFF")
DEFAULT_SUBTITLE_HIGHLIGHT = os.environ.get("DEFAULT_SUBTITLE_HIGHLIGHT", "#00F2FE")
DEFAULT_SUBTITLE_BG = os.environ.get("DEFAULT_SUBTITLE_BG", "#000000")
DEFAULT_SUBTITLE_BG_OPACITY = float(os.environ.get("DEFAULT_SUBTITLE_BG_OPACITY", "0.55"))

DEFAULT_MIN_DURATION = int(os.environ.get("DEFAULT_MIN_DURATION", "20"))
DEFAULT_MAX_DURATION = int(os.environ.get("DEFAULT_MAX_DURATION", "60"))

LIVE_SEGMENT_SECONDS = int(os.environ.get("LIVE_SEGMENT_SECONDS", "90"))
LIVE_MAX_RECONNECT = int(os.environ.get("LIVE_MAX_RECONNECT", "30"))

LIVE_ADAPTIVE_CAPTURE = os.environ.get("LIVE_ADAPTIVE_CAPTURE", "true").lower() in ("1", "true", "yes")
LIVE_MIN_CLIP_SEC = float(os.environ.get("LIVE_MIN_CLIP_SEC", "18.0"))
LIVE_MAX_CLIP_SEC = float(os.environ.get("LIVE_MAX_CLIP_SEC", "85.0"))

SRT_MAX_CHARS_LINE = int(os.environ.get("SRT_MAX_CHARS_LINE", "42"))
SRT_MAX_LINES = int(os.environ.get("SRT_MAX_LINES", "2"))

TRANSCRIBE_CONCURRENCY = max(1, int(os.environ.get("TRANSCRIBE_CONCURRENCY", "1")))
RENDER_CONCURRENCY = max(1, int(os.environ.get("RENDER_CONCURRENCY", "2")))
MAX_HEIGHT = max(144, int(os.environ.get("MAX_HEIGHT", "1080")))
TTL_HOURS = float(os.environ.get("TTL_HOURS", "24"))
CLEANUP_INTERVAL_MINUTES = max(1, int(os.environ.get("CLEANUP_INTERVAL_MINUTES", "30")))
DELETE_SOURCE_AFTER_RENDER = os.environ.get("DELETE_SOURCE_AFTER_RENDER", "true").lower() in ("1", "true", "yes")

# ========== 3. DIRECTORIOS ==========
DATA_DIR = Path(os.environ.get("BACKEND_DATA_DIR", str(BASE_DIR / "data"))).resolve()
OUTPUTS_DIR = Path(os.environ.get("BACKEND_OUTPUTS_DIR", str(BASE_DIR / "outputs"))).resolve()
LIVE_DIR = OUTPUTS_DIR / "live"
DATA_DIR.mkdir(parents=True, exist_ok=True)
OUTPUTS_DIR.mkdir(parents=True, exist_ok=True)
LIVE_DIR.mkdir(parents=True, exist_ok=True)
(DATA_DIR / "jobs").mkdir(parents=True, exist_ok=True)
(DATA_DIR / "analysis").mkdir(parents=True, exist_ok=True)
(DATA_DIR / "accounts.json").touch(exist_ok=True)

# ========== 4. LOGGING ==========
LOG_FORMAT = "%(asctime)s | %(levelname)-7s | %(name)s | %(message)s"
logging.basicConfig(
    level=logging.INFO,
    format=LOG_FORMAT,
    handlers=[logging.StreamHandler(sys.stdout)],
)
log = logging.getLogger("clipvibe")

# ========== 5. COOKIES DE YOUTUBE (Base64, blindado) ==========
def _normalize_netscape_cookies(raw: bytes) -> bytes:
    """
    Normaliza un archivo de cookies Netscape:
      - Elimina BOM.
      - Asegura que la primera línea sea "# Netscape HTTP Cookie File".
      - Conserva el resto de líneas tal cual (incluyendo comentarios #HttpOnly_).
    """
    text = raw.decode("utf-8", "ignore").lstrip("\ufeff")
    lines = text.splitlines()
    cleaned = []
    header_set = False
    for line in lines:
        stripped = line.strip()
        if not stripped:
            continue
        if not header_set:
            if stripped.startswith("# Netscape"):
                cleaned.append("# Netscape HTTP Cookie File")
                header_set = True
                continue
            # Aceptar también si la primera línea ya es una cookie #HttpOnly_
            cleaned.append("# Netscape HTTP Cookie File")
            header_set = True
        cleaned.append(line)
    if not header_set:
        cleaned.insert(0, "# Netscape HTTP Cookie File")
    return ("\n".join(cleaned) + "\n").encode("utf-8")


if YOUTUBE_COOKIES_B64 and not YT_COOKIES_FILE:
    _decoded_cookie = DATA_DIR / "youtube_cookies.txt"
    try:
        # Limpieza de saltos de línea y espacios (Railway a veces los inyecta)
        _b64_clean = "".join(YOUTUBE_COOKIES_B64.split())
        _raw = base64.b64decode(_b64_clean, validate=False)
        _decoded_cookie.write_bytes(_normalize_netscape_cookies(_raw))
        YT_COOKIES_FILE = str(_decoded_cookie)
        log.info(f"[cookies] YOUTUBE_COOKIES_B64 decodificado -> {_decoded_cookie}")
    except Exception as _ce:
        log.warning(f"[cookies] No se pudo decodificar YOUTUBE_COOKIES_B64: {_ce}")

# ========== 6. SEGURIDAD HMAC ==========
def _load_or_create_signing_key() -> bytes:
    if SIGNING_SECRET_ENV:
        return SIGNING_SECRET_ENV.encode("utf-8")
    key_file = DATA_DIR / ".signing_secret"
    if key_file.is_file():
        raw = key_file.read_text(encoding="utf-8").strip()
        if raw:
            return raw.encode("utf-8")
    generated = secrets.token_hex(32)
    try:
        key_file.write_text(generated, encoding="utf-8")
    except OSError:
        pass
    return generated.encode("utf-8")


_SIGNING_KEY = _load_or_create_signing_key()


def _hmac_hex(message: str) -> str:
    return hmac.new(_SIGNING_KEY, message.encode("utf-8"), hashlib.sha256).hexdigest()


def verify_password_const_time(candidate: str) -> bool:
    if not APP_PASSWORD:
        return True
    return hmac.compare_digest(
        (candidate or "").encode("utf-8"),
        APP_PASSWORD.encode("utf-8"),
    )


def create_session_token() -> Tuple[str, str]:
    exp_ts = int(time.time() + SESSION_TTL_HOURS * 3600)
    nonce = secrets.token_hex(12)
    payload = f"v1.{exp_ts}.{nonce}"
    sig = _hmac_hex(payload)
    expires_iso = datetime.fromtimestamp(exp_ts, tz=timezone.utc).isoformat()
    return f"{payload}.{sig}", expires_iso


def verify_session_token(token: str) -> bool:
    parts = (token or "").strip().split(".")
    if len(parts) != 4 or parts[0] != "v1":
        return False
    _, exp_str, nonce, sig = parts
    if not exp_str.isdigit() or not nonce or not sig:
        return False
    if int(exp_str) < int(time.time()):
        return False
    expected = _hmac_hex(f"v1.{exp_str}.{nonce}")
    return hmac.compare_digest(expected, sig)


def sign_media_url(path: str, ttl_minutes: float = SIGNED_URL_TTL_MINUTES) -> str:
    clean_path = "/" + path.strip().split("?")[0].lstrip("/")
    if not REQUIRE_SIGNED_URLS:
        return clean_path
    exp_ts = int(time.time() + ttl_minutes * 60)
    sig = _hmac_hex(f"{clean_path}:{exp_ts}")
    return f"{clean_path}?exp={exp_ts}&sig={sig}"


def verify_signed_url(path: str, exp: Optional[str], sig: Optional[str]) -> None:
    if not REQUIRE_SIGNED_URLS:
        return
    if not exp or not sig or not exp.isdigit():
        raise HTTPException(status_code=403, detail="URL de descarga no firmada o inválida")
    if int(exp) < int(time.time()):
        raise HTTPException(status_code=403, detail="URL de descarga expirada")
    clean_path = "/" + path.strip().split("?")[0].lstrip("/")
    expected = _hmac_hex(f"{clean_path}:{exp}")
    if not hmac.compare_digest(expected, sig):
        raise HTTPException(status_code=403, detail="Firma de descarga inválida")


def _enrich_job_signed_urls(job: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(job)
    clips = out.get("clips")
    if isinstance(clips, list):
        jid = out.get("id", "")
        enriched = []
        for c in clips:
            item = dict(c)
            fn = item.get("filename")
            srt_fn = item.get("srt_filename")
            if jid and fn:
                item["download_url"] = sign_media_url(f"/download/clip/{jid}/{fn}")
            if jid and srt_fn:
                item["srt_url"] = sign_media_url(f"/download/srt/{jid}/{srt_fn}")
            enriched.append(item)
        out["clips"] = enriched
    return out


# ========== 7. BINARIOS EXTERNOS ==========
def _find_bin(name: str) -> Optional[str]:
    return shutil.which(name)


FFMPEG_BIN = _find_bin("ffmpeg")
FFPROBE_BIN = _find_bin("ffprobe")
YTDLP_BIN = _find_bin("yt-dlp")
DENO_BIN = _find_bin("deno")


def startup_report() -> Dict[str, Any]:
    return {
        "ffmpeg": FFMPEG_BIN is not None,
        "ffprobe": FFPROBE_BIN is not None,
        "yt-dlp": YTDLP_BIN is not None,
        "deno": DENO_BIN is not None,
        "python": sys.version.split()[0],
        "gemini": bool(GEMINI_API_KEY),
        "groq_llm": bool(GROQ_API_KEY),
        "groq_whisper": bool(GROQ_API_KEY),
        "groq_whisper_model": GROQ_WHISPER_MODEL,
        "cookies_file": bool(YT_COOKIES_FILE and Path(YT_COOKIES_FILE).is_file()),
        "cookies_b64": bool(YOUTUBE_COOKIES_B64),
        "proxy": bool(YOUTUBE_PROXY),
        "nvenc": USE_NVENC,
        "live_adaptive": LIVE_ADAPTIVE_CAPTURE,
        "max_height": MAX_HEIGHT,
        "ttl_hours": TTL_HOURS,
        "delete_source_after_render": DELETE_SOURCE_AFTER_RENDER,
        "signed_urls": REQUIRE_SIGNED_URLS,
    }


def _print_startup_banner():
    r = startup_report()
    log.info("=" * 62)
    log.info("ClipVibe AI — Backend (v1.5.0 — Cloud)")
    log.info("=" * 62)
    for name in ("ffmpeg", "ffprobe", "yt-dlp", "deno"):
        ok = "OK " if r[name] else "FALTA"
        log.info(f"  {name:>8s} : {ok}")
    log.info(f"  gemini     : {'OK ' if r['gemini'] else 'no configurado'} ({GEMINI_MODEL})")
    log.info(f"  groq LLM   : {'OK ' if r['groq_llm'] else 'no configurado'}")
    log.info(f"  groq Whisper: {'OK ' if r['groq_whisper'] else 'no configurado'} ({r['groq_whisper_model']})")
    log.info(f"  cookies    : file={r['cookies_file']} | b64={r['cookies_b64']}")
    log.info(f"  proxy      : {'OK ' if r['proxy'] else 'no'}")
    log.info(f"  colas      : transcribe={TRANSCRIBE_CONCURRENCY} | render={RENDER_CONCURRENCY}")
    log.info(f"  disco      : ttl={TTL_HOURS}h | delete_source={DELETE_SOURCE_AFTER_RENDER}")
    log.info(f"  auth       : password={bool(APP_PASSWORD)} | signed_urls={REQUIRE_SIGNED_URLS}")
    log.info(f"  data       : {DATA_DIR}")
    log.info(f"  outputs    : {OUTPUTS_DIR}")
    log.info("=" * 62)


# ========== 8. ESTADO EN MEMORIA + PERSISTENCIA + COLAS ==========
_JOBS_LOCK = threading.RLock()
_JOBS: Dict[str, Dict[str, Any]] = {}
_LIVE_PROCS: Dict[str, Dict[str, Any]] = {}
_WHISPER_LOCK = threading.Lock()
_WHISPER_MODEL_INSTANCE = None
_ANALYSIS_QUEUE_SEM = threading.Semaphore(2)
_STOP_CLEANUP_EVENT = threading.Event()


def _job_path(job_id: str) -> Path:
    return DATA_DIR / "jobs" / f"{job_id}.json"


def _persist_job(job: Dict[str, Any]) -> None:
    try:
        p = _job_path(job["id"])
        tmp = p.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(job, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(p)
    except Exception as e:
        log.warning(f"No se pudo persistir job {job.get('id')}: {e}")


def _load_all_jobs() -> None:
    with _JOBS_LOCK:
        for f in (DATA_DIR / "jobs").glob("*.json"):
            try:
                job = json.loads(f.read_text(encoding="utf-8"))
                jid = job.get("id")
                if not jid:
                    continue
                if job.get("status") in {
                    "pending", "queued", "downloading", "transcribing",
                    "analyzing", "rendering", "starting",
                }:
                    job["status"] = "error"
                    job["queue_position"] = 0
                    job["error"] = "Interrumpido por reinicio del servidor."
                _JOBS[jid] = job
            except Exception as e:
                log.warning(f"Job ilegible {f}: {e}")


def get_job(job_id: str) -> Dict[str, Any]:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id)
        if not job:
            p = _job_path(job_id)
            if p.is_file():
                job = json.loads(p.read_text(encoding="utf-8"))
                _JOBS[job_id] = job
        if not job:
            raise HTTPException(status_code=404, detail="Job no encontrado")
        return job


def save_job(job: Dict[str, Any]) -> None:
    job["updated_at"] = datetime.now(timezone.utc).isoformat()
    with _JOBS_LOCK:
        _JOBS[job["id"]] = job
    _persist_job(job)


def update_job(job_id: str, **fields) -> Dict[str, Any]:
    with _JOBS_LOCK:
        job = _JOBS.get(job_id) or json.loads(_job_path(job_id).read_text(encoding="utf-8"))
        job.update(fields)
        job["updated_at"] = datetime.now(timezone.utc).isoformat()
        _JOBS[job_id] = job
    _persist_job(job)
    return job


def new_job(type_: str, **extra) -> Dict[str, Any]:
    jid = uuid.uuid4().hex[:12]
    job = {
        "id": jid,
        "type": type_,
        "status": "pending",
        "queue_position": 0,
        "progress": 0,
        "message": "",
        "error": None,
        "created_at": datetime.now(timezone.utc).isoformat(),
        "updated_at": datetime.now(timezone.utc).isoformat(),
        **extra,
    }
    save_job(job)
    return job


class _TrackedQueue:
    def __init__(self, concurrency: int, label: str) -> None:
        self._sem = threading.Semaphore(max(1, int(concurrency)))
        self._lock = threading.Lock()
        self._waiters: List[str] = []
        self._label = label

    def _refresh_positions_locked(self) -> None:
        for idx, jid in enumerate(self._waiters, start=1):
            try:
                update_job(jid, status="queued", queue_position=idx,
                           message=f"En cola de {self._label} (posición #{idx})…")
            except Exception:
                pass

    @contextmanager
    def slot(self, job_id: Optional[str]):
        if not job_id:
            with self._sem:
                yield
            return

        acquired_fast = self._sem.acquire(blocking=False)
        if not acquired_fast:
            with self._lock:
                if job_id not in self._waiters:
                    self._waiters.append(job_id)
                self._refresh_positions_locked()
            self._sem.acquire()
            with self._lock:
                if job_id in self._waiters:
                    self._waiters.remove(job_id)
                self._refresh_positions_locked()

        try:
            update_job(job_id, queue_position=0)
        except Exception:
            pass

        try:
            yield
        finally:
            self._sem.release()


_TRANSCRIBE_QUEUE = _TrackedQueue(TRANSCRIBE_CONCURRENCY, "transcripción")
_RENDER_QUEUE = _TrackedQueue(RENDER_CONCURRENCY, "renderizado")


def recover_interrupted_live_jobs() -> int:
    changed = 0
    now_iso = datetime.now(timezone.utc).isoformat()
    with _JOBS_LOCK:
        for jid, job in list(_JOBS.items()):
            if job.get("type") == "live" and job.get("status") in ("running", "starting"):
                proc_info = _LIVE_PROCS.get(jid)
                proc = proc_info.get("process") if proc_info else None
                if proc is None or proc.poll() is not None:
                    job["status"] = "interrupted"
                    job["message"] = "Captura interrumpida por reinicio del servidor."
                    job["updated_at"] = now_iso
                    changed += 1
                    _persist_job(job)
    return changed


def _dir_latest_mtime(folder: Path) -> float:
    latest = 0.0
    try:
        latest = folder.stat().st_mtime
    except OSError:
        return time.time()
    for p in folder.rglob("*"):
        try:
            mt = p.stat().st_mtime
            if mt > latest:
                latest = mt
        except OSError:
            continue
    return latest


def cleanup_expired_artifacts() -> Dict[str, int]:
    removed_outputs = 0
    removed_live = 0
    if TTL_HOURS <= 0:
        return {"outputs": 0, "live": 0}

    cutoff = time.time() - (TTL_HOURS * 3600.0)
    active_statuses = {
        "pending", "queued", "downloading", "transcribing",
        "analyzing", "rendering", "starting", "running",
    }

    if OUTPUTS_DIR.is_dir():
        for entry in list(OUTPUTS_DIR.iterdir()):
            if not entry.is_dir() or entry.resolve() == LIVE_DIR.resolve():
                continue
            jid = entry.name
            with _JOBS_LOCK:
                job = _JOBS.get(jid)
            if job and job.get("status") in active_statuses:
                continue
            if _dir_latest_mtime(entry) < cutoff:
                shutil.rmtree(entry, ignore_errors=True)
                with _JOBS_LOCK:
                    _JOBS.pop(jid, None)
                _job_path(jid).unlink(missing_ok=True)
                for af in (DATA_DIR / "analysis").glob(f"{jid}__*"):
                    af.unlink(missing_ok=True)
                removed_outputs += 1

    if LIVE_DIR.is_dir():
        for entry in list(LIVE_DIR.iterdir()):
            if not entry.is_dir():
                continue
            jid = entry.name
            if jid in _LIVE_PROCS:
                continue
            with _JOBS_LOCK:
                job = _JOBS.get(jid)
            if job and job.get("status") in active_statuses:
                continue
            if _dir_latest_mtime(entry) < cutoff:
                shutil.rmtree(entry, ignore_errors=True)
                with _JOBS_LOCK:
                    _JOBS.pop(jid, None)
                _job_path(jid).unlink(missing_ok=True)
                for af in (DATA_DIR / "analysis").glob(f"live__live_{jid}_*"):
                    af.unlink(missing_ok=True)
                removed_live += 1

    if removed_outputs or removed_live:
        log.info(f"[cleanup] TTL={TTL_HOURS}h -> eliminados outputs={removed_outputs}, live={removed_live}")
    return {"outputs": removed_outputs, "live": removed_live}


def _cleanup_worker() -> None:
    while not _STOP_CLEANUP_EVENT.is_set():
        try:
            cleanup_expired_artifacts()
        except Exception as exc:
            log.warning(f"[cleanup] Error en limpieza periódica: {exc}")
        _STOP_CLEANUP_EVENT.wait(CLEANUP_INTERVAL_MINUTES * 60)


# ========== 9. HELPERS GENERALES ==========
_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9._\- ]+$")


def safe_filename(name: str) -> str:
    if not name or not _SAFE_NAME_RE.match(name):
        raise HTTPException(status_code=400, detail="Nombre de archivo no permitido")
    if ".." in name or "/" in name or "\\" in name:
        raise HTTPException(status_code=400, detail="Nombre de archivo no permitido")
    return name


def safe_join(base_dir: Path, *parts: str) -> Path:
    base_resolved = base_dir.resolve()
    candidate = base_resolved.joinpath(*parts).resolve()
    if not candidate.is_relative_to(base_resolved):
        raise HTTPException(status_code=400, detail="Ruta fuera del directorio permitido")
    return candidate


def run_cmd(cmd: List[str], cwd: Optional[Path] = None, timeout: Optional[int] = None) -> subprocess.CompletedProcess:
    log.debug("CMD: %s", " ".join(cmd))
    return subprocess.run(
        cmd, cwd=str(cwd) if cwd else None,
        stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        timeout=timeout, text=False,
    )


def ffprobe_duration(path: Path) -> float:
    if not FFPROBE_BIN:
        return 0.0
    try:
        r = run_cmd([
            FFPROBE_BIN, "-v", "error", "-show_entries", "format=duration",
            "-of", "default=noprint_wrappers=1:nokey=1", str(path),
        ], timeout=30)
        out = r.stdout.decode("utf-8", "ignore").strip()
        return float(out) if out else 0.0
    except Exception:
        return 0.0


def hex_to_ass_color(hex_color: str, alpha: float = 1.0) -> str:
    h = hex_color.lstrip("#")
    if len(h) != 6:
        h = "FFFFFF"
    rr = h[0:2]; gg = h[2:4]; bb = h[4:6]
    a = max(0, min(255, int(round((1.0 - alpha) * 255))))
    return f"&H{a:02X}{bb}{gg}{rr}"


def format_srt_time(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    ms = int(round(seconds * 1000))
    h, rem = divmod(ms, 3600_000)
    m, rem = divmod(rem, 60_000)
    s, ms = divmod(rem, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def format_ass_time(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    cs = int(round(seconds * 100))
    h, rem = divmod(cs, 360_000)
    m, rem = divmod(rem, 6_000)
    s, cs = divmod(rem, 100)
    return f"{h:d}:{m:02d}:{s:02d}.{cs:02d}"


def clamp(v: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, v))


# ========== 10. YOUTUBE (yt-dlp — compatible Docker/Linux) ==========
_YTDLP_PROGRESS: Dict[str, Dict[str, Any]] = {}


def _ytdlp_format_selector() -> str:
    h = max(144, int(MAX_HEIGHT))
    return (
        f"bv*[height<={h}][ext=mp4]+ba[ext=m4a]/"
        f"b[height<={h}][ext=mp4]/"
        f"bv*[height<={h}]+ba/"
        f"b[height<={h}]/b"
    )


def _ytdlp_base_opts() -> Dict[str, Any]:
    """Opciones comunes con compatibilidad total Docker/Linux."""
    opts: Dict[str, Any] = {
        "quiet": True,
        "no_warnings": True,
        "noplaylist": True,
        "remote_components": ["ejs:github"],
        "retries": 5,
        "fragment_retries": 5,
    }
    if DENO_BIN:
        opts["js_runtimes"] = {"deno": {"path": DENO_BIN}}
    if YOUTUBE_PROXY:
        opts["proxy"] = YOUTUBE_PROXY
    if YT_COOKIES_FILE and Path(YT_COOKIES_FILE).is_file():
        opts["cookiefile"] = YT_COOKIES_FILE
    return opts


def _ytdlp_cli_extra() -> List[str]:
    """Extras CLI para cuando usamos yt-dlp como subproceso."""
    extra: List[str] = ["--remote-components", "ejs:github"]
    if DENO_BIN:
        # Indicar a yt-dlp dónde encontrar deno (sin comillas problemáticas)
        extra += ["--extractor-args", "youtube:player_client=deno"]
    if YOUTUBE_PROXY:
        extra += ["--proxy", YOUTUBE_PROXY]
    if YT_COOKIES_FILE and Path(YT_COOKIES_FILE).is_file():
        extra += ["--cookies", YT_COOKIES_FILE]
    return extra


def download_youtube(url: str, job_id: str, dest_dir: Path) -> Path:
    if not YTDLP_BIN and not _can_import_ytdlp():
        raise RuntimeError("yt-dlp no está instalado")

    dest_dir.mkdir(parents=True, exist_ok=True)
    out_tpl = str(dest_dir / "source.%(ext)s")
    fmt_selector = _ytdlp_format_selector()

    state = {"last_pct": -1.0, "last_ts": 0.0}
    _YTDLP_PROGRESS[job_id] = state

    def hook(d: Dict[str, Any]) -> None:
        try:
            if d.get("status") == "downloading":
                total = d.get("total_bytes") or d.get("total_bytes_estimate") or 0
                got = d.get("downloaded_bytes") or 0
                if total > 0:
                    pct = got * 100.0 / total
                    now = time.time()
                    if now - state["last_ts"] < 0.7 and pct - state["last_pct"] < 1.5:
                        return
                    state["last_ts"] = now
                    state["last_pct"] = pct
                    update_job(job_id, status="downloading",
                               progress=int(clamp(pct, 0, 40)),
                               message=f"Descargando video ≤{MAX_HEIGHT}p ({pct:.1f}%)")
            elif d.get("status") == "finished":
                update_job(job_id, progress=40, message="Descarga completada. Procesando…")
        except Exception as e:
            log.debug(f"hook yt-dlp error: {e}")

    try:
        import yt_dlp  # type: ignore
        ydl_opts = _ytdlp_base_opts()
        ydl_opts.update({
            "outtmpl": out_tpl,
            "format": fmt_selector,
            "merge_output_format": "mp4",
            "progress_hooks": [hook],
            "concurrent_fragment_downloads": 4,
            "writesubtitles": False,
            "writeautomaticsub": False,
            "overwrites": True,
        })
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            ydl.download([url])
    except ImportError:
        if not YTDLP_BIN:
            raise RuntimeError("yt-dlp no disponible")
        cmd = [YTDLP_BIN, "-f", fmt_selector,
               "--merge-output-format", "mp4", "-o", out_tpl,
               "--no-playlist", "--no-warnings", "--newline"]
        cmd += _ytdlp_cli_extra()
        cmd.append(url)
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, text=False, bufsize=1)
        for raw in proc.stdout or []:  # type: ignore
            line = raw.decode("utf-8", "ignore").strip()
            m = re.search(r"\[download\]\s+([0-9.]+)%", line)
            if m:
                pct = float(m.group(1))
                update_job(job_id, status="downloading",
                           progress=int(clamp(pct * 0.40, 0, 40)),
                           message=f"Descargando video ≤{MAX_HEIGHT}p ({pct:.1f}%)")
        rc = proc.wait()
        if rc != 0:
            raise RuntimeError(f"yt-dlp terminó con código {rc}")

    candidates = sorted(dest_dir.glob("source.*"), key=lambda p: p.stat().st_mtime, reverse=True)
    for c in candidates:
        if c.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov", ".m4v"}:
            if c.suffix.lower() != ".mp4":
                out_mp4 = dest_dir / "source.mp4"
                try:
                    run_cmd([FFMPEG_BIN, "-y", "-i", str(c), "-c", "copy", str(out_mp4)], timeout=600)
                    if out_mp4.is_file():
                        return out_mp4
                except Exception:
                    pass
            return c
    raise RuntimeError("No se generó archivo de video tras la descarga")


def _can_import_ytdlp() -> bool:
    try:
        import yt_dlp  # noqa: F401
        return True
    except Exception:
        return False


# ========== 11. TRANSCRIPCIÓN (Groq Whisper Turbo + fallback local opcional) ==========
def get_whisper_model():
    """Importación perezosa de faster-whisper. Solo si está instalado."""
    global _WHISPER_MODEL_INSTANCE
    with _WHISPER_LOCK:
        if _WHISPER_MODEL_INSTANCE is None:
            try:
                from faster_whisper import WhisperModel  # type: ignore
            except Exception as e:
                raise RuntimeError(
                    f"faster-whisper no está instalado. Configura GROQ_API_KEY "
                    f"para usar Whisper Turbo en la nube, o instala faster-whisper "
                    f"manualmente. Detalle: {e}"
                )
            device = WHISPER_DEVICE
            if device == "auto":
                device = "cpu"
            compute_type = WHISPER_COMPUTE_TYPE
            if compute_type == "auto":
                compute_type = "int8"
            log.info(f"Cargando modelo Whisper LOCAL '{WHISPER_MODEL}' device={device} compute={compute_type}")
            _WHISPER_MODEL_INSTANCE = WhisperModel(WHISPER_MODEL, device=device, compute_type=compute_type)
        return _WHISPER_MODEL_INSTANCE


def _extract_mp3_16k_mono(media_path: Path) -> Optional[Path]:
    """MP3 mono 48 kbps 16 kHz para entrar en el límite de 25 MB de Groq."""
    if not FFMPEG_BIN:
        return None
    mp3_path = media_path.with_name(f"{media_path.stem}_16k_{uuid.uuid4().hex[:6]}.mp3")
    try:
        res = run_cmd([
            FFMPEG_BIN, "-y", "-hide_banner", "-loglevel", "error",
            "-i", str(media_path), "-vn",
            "-ac", "1", "-ar", "16000", "-b:a", "48k",
            str(mp3_path),
        ], timeout=600)
        if res.returncode == 0 and mp3_path.is_file() and mp3_path.stat().st_size > 100:
            return mp3_path
    except Exception as exc:
        log.warning(f"No se pudo extraer MP3 de {media_path.name}: {exc}")
    mp3_path.unlink(missing_ok=True)
    return None


def _save_transcript_cache(cache_path: Path, data: Dict[str, Any]) -> None:
    try:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = cache_path.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        tmp.replace(cache_path)
    except Exception as exc:
        log.warning(f"No se pudo escribir caché de transcripción {cache_path}: {exc}")


def _load_transcript_cache(cache_path: Optional[Path]) -> Optional[Dict[str, Any]]:
    if not cache_path or not cache_path.is_file():
        return None
    try:
        data = json.loads(cache_path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("words"), list):
            return data
    except Exception:
        pass
    return None


def _transcribe_with_groq(mp3_path: Path) -> Dict[str, Any]:
    if not GROQ_API_KEY:
        raise RuntimeError("Falta GROQ_API_KEY para transcribir con Groq Whisper.")
    size = mp3_path.stat().st_size
    if size > GROQ_WHISPER_MAX_BYTES:
        raise RuntimeError(
            f"Audio demasiado grande para Groq ({size/1024/1024:.1f} MB > "
            f"{GROQ_WHISPER_MAX_BYTES/1024/1024:.0f} MB)."
        )
    with open(mp3_path, "rb") as f:
        resp = _requests.post(
            "https://api.groq.com/openai/v1/audio/transcriptions",
            headers={"Authorization": f"Bearer {GROQ_API_KEY}"},
            files={"file": (mp3_path.name, f, "audio/mpeg")},
            data=[
                ("model", GROQ_WHISPER_MODEL),
                ("response_format", "verbose_json"),
                ("timestamp_granularities[]", "word"),
                ("timestamp_granularities[]", "segment"),
            ],
            timeout=180,
        )
    if resp.status_code != 200:
        raise RuntimeError(f"Groq Whisper HTTP {resp.status_code}: {resp.text[:250]}")

    payload = resp.json()
    words: List[Dict[str, Any]] = []
    for w in payload.get("words") or []:
        txt = (w.get("word") or "").strip()
        if txt:
            words.append({
                "start": float(w.get("start", 0.0)),
                "end": float(w.get("end", 0.0)),
                "word": txt,
            })
    segments_out: List[Dict[str, Any]] = []
    for seg in payload.get("segments") or []:
        s_start = float(seg.get("start", 0.0))
        s_end = float(seg.get("end", 0.0))
        seg_words = [w for w in words if w["end"] >= s_start and w["start"] <= s_end]
        segments_out.append({
            "start": s_start, "end": s_end,
            "text": (seg.get("text") or "").strip(),
            "words": seg_words,
        })
    return {
        "engine": "groq-whisper-turbo",
        "language": str(payload.get("language") or "es"),
        "duration": float(payload.get("duration") or 0.0),
        "words": words, "segments": segments_out,
    }


def _transcribe_with_local(media_path: Path) -> Dict[str, Any]:
    model = get_whisper_model()
    segments_iter, info = model.transcribe(
        str(media_path), word_timestamps=True,
        vad_filter=True, beam_size=WHISPER_BEAM_SIZE,
    )
    words: List[Dict[str, Any]] = []
    segments_out: List[Dict[str, Any]] = []
    for seg in segments_iter:
        seg_words = []
        if getattr(seg, "words", None):
            for w in seg.words:
                ww = {"start": float(w.start), "end": float(w.end),
                      "word": (w.word or "").strip()}
                if ww["word"]:
                    words.append(ww); seg_words.append(ww)
        segments_out.append({
            "start": float(seg.start), "end": float(seg.end),
            "text": (seg.text or "").strip(), "words": seg_words,
        })
    return {
        "engine": "faster-whisper-local",
        "language": str(getattr(info, "language", "es") or "es"),
        "duration": float(getattr(info, "duration", 0.0) or 0.0),
        "words": words, "segments": segments_out,
    }


def transcribe_media(
    media_path: Path, job_id: Optional[str] = None,
    update: bool = True, cache_path: Optional[Path] = None,
    use_cache: bool = True,
) -> Dict[str, Any]:
    if use_cache:
        cached = _load_transcript_cache(cache_path)
        if cached is not None:
            if update and job_id:
                update_job(job_id, progress=60, queue_position=0,
                           message=f"Transcripción en caché ({len(cached.get('words', []))} palabras)")
            return cached

    with _TRANSCRIBE_QUEUE.slot(job_id if update else None):
        if use_cache:
            cached = _load_transcript_cache(cache_path)
            if cached is not None:
                return cached

        if update and job_id:
            update_job(job_id, status="transcribing", queue_position=0, progress=45,
                       message=(f"Extrayendo audio y transcribiendo con Groq ({GROQ_WHISPER_MODEL})…"
                                if GROQ_API_KEY
                                else "Extrayendo audio y transcribiendo con Whisper local…"))

        result: Optional[Dict[str, Any]] = None
        mp3_temp: Optional[Path] = None

        if GROQ_API_KEY:
            mp3_temp = _extract_mp3_16k_mono(media_path)
            audio_target = mp3_temp if mp3_temp is not None else media_path
            try:
                result = _transcribe_with_groq(audio_target)
                result["duration"] = result["duration"] or ffprobe_duration(media_path)
            except Exception as exc:
                log.warning(f"Groq Whisper falló, intentando local: {exc}")
                result = None
            finally:
                if mp3_temp is not None:
                    mp3_temp.unlink(missing_ok=True)

        if result is None:
            try:
                result = _transcribe_with_local(media_path)
                result["duration"] = result["duration"] or ffprobe_duration(media_path)
            except Exception as exc:
                log.exception("Transcripción local falló")
                raise RuntimeError(f"Error en transcripción: {exc}")

        if cache_path:
            _save_transcript_cache(cache_path, result)
        if update and job_id:
            update_job(job_id, progress=60,
                       message=f"Transcripción lista vía {result['engine']} ({len(result['words'])} palabras, {result['language']})")
        return result


# ========== 12. SELECCIÓN DE MOMENTOS VIRALES ==========
_HIGH_IMPACT_WORDS = [
    "increíble", "increible", "secreto", "nunca", "siempre", "mejor", "peor",
    "todos", "nadie", "dinero", "gratis", "error", "errores", "éxito", "exito",
    "fracaso", "clave", "truco", "esto", "cambió", "cambio", "viral", "urgente",
    "atención", "atencion", "importantísimo", "importantisimo", "jamás", "jamas",
    "obvio", "brutal", "loco", "loca", "historia", "confesión", "confesion",
    "amazing", "secret", "never", "always", "best", "worst", "everyone",
    "nobody", "money", "free", "mistake", "success", "fail", "key", "trick",
    "this", "changed", "viral", "urgent", "attention", "wow", "insane",
]


def _sentence_boundary(words: List[Dict[str, Any]], idx: int) -> bool:
    if idx <= 0 or idx >= len(words):
        return False
    w_prev = words[idx - 1]["word"]
    if any(w_prev.endswith(p) for p in ".!?¡¿…"):
        return True
    gap = words[idx]["start"] - words[idx - 1]["end"]
    return gap > 0.45


def _score_window(words, start_idx, end_idx, min_duration, max_duration) -> float:
    if end_idx <= start_idx:
        return -999.0
    score = 0.0
    text = " ".join(w["word"] for w in words[start_idx:end_idx]).lower()
    dur = max(0.5, words[end_idx - 1]["end"] - words[start_idx]["start"])
    wps = (end_idx - start_idx) / dur
    score += min(8.0, wps * 1.8)
    for w in words[start_idx:end_idx]:
        tok = w["word"].lower().strip(".,;:!?¡¿\"'()[]{}")
        if tok in _HIGH_IMPACT_WORDS:
            score += 2.0
    score += 1.5 * text.count("?")
    score += 1.2 * text.count("!")
    if any(k in text for k in ["por qué", "porque", "cómo", "como ", "qué ", "que "]):
        score += 1.2
    if any(k in text for k in ["sígueme", "suscríbete", "suscribete", "comenta", "comparte", "like"]):
        score += 2.0
    if _sentence_boundary(words, start_idx):
        score += 1.5
    if end_idx >= len(words) or _sentence_boundary(words, end_idx):
        score += 1.5
    if dur < min_duration:
        score -= (min_duration - dur) * 0.6
    if dur > max_duration:
        score -= (dur - max_duration) * 0.6
    return score


def local_viral_clips(words, total_duration, max_clips=6,
                      min_duration=20.0, max_duration=60.0):
    if not words:
        return []
    n = len(words)
    windows: List[Tuple[float, int, int]] = []
    for i in range(n):
        t0 = words[i]["start"]
        if t0 >= total_duration:
            break
        j = i + 1
        while j < n and (words[j]["end"] - t0) <= max_duration:
            dur = words[j]["end"] - t0
            if dur >= min_duration:
                windows.append((_score_window(words, i, j + 1, min_duration, max_duration), i, j + 1))
            j += 1
    windows.sort(key=lambda x: x[0], reverse=True)
    chosen: List[Tuple[int, int, float]] = []
    for score, i, j in windows:
        if len(chosen) >= max_clips:
            break
        t_start = words[i]["start"]; t_end = words[j - 1]["end"]
        if any(not (t_end <= cs or t_start >= ce) for cs, ce, _ in chosen):
            continue
        chosen.append((i, j, score))
    chosen.sort(key=lambda x: x[0])
    clips = []
    for i, j, score in chosen:
        start = words[i]["start"]; end = words[j - 1]["end"]
        text = " ".join(w["word"] for w in words[i:j])
        title = " ".join(w["word"] for w in words[i:min(j, i + 10)]).strip()
        clips.append({
            "start": float(start), "end": float(end),
            "duration": float(end - start),
            "title": (title[:80] or "Momento viral"),
            "hook": text[:140],
            "reason": f"Score local {score:.1f}. Densidad y energía altas.",
            "category": "General",
        })
    return clips


def _strip_json_fences(text: str) -> str:
    text = text.strip()
    m = re.search(r"```(?:json)?\s*(\{[\s\S]*\}|\[[\s\S]*\])\s*```", text)
    if m:
        return m.group(1)
    if "{" in text and "}" in text:
        first = text.find("{")
        depth = 0
        for i in range(first, len(text)):
            if text[i] == "{":
                depth += 1
            elif text[i] == "}":
                depth -= 1
                if depth == 0:
                    return text[first:i + 1]
    return text


def _sanitize_clips(raw_clips, total_duration, min_duration=20.0, max_duration=60.0):
    out: List[Dict[str, Any]] = []
    for c in raw_clips:
        try:
            s = float(c.get("start", 0)); e = float(c.get("end", 0))
        except Exception:
            continue
        s = clamp(s, 0.0, max(0.0, total_duration - 1.0))
        e = clamp(e, s + 1.0, max(s + 1.0, total_duration))
        dur = e - s
        if dur < min_duration:
            e = s + min_duration
            if e > total_duration:
                e = total_duration
                s = max(0.0, e - min_duration)
        elif dur > max_duration:
            e = s + max_duration
        out.append({
            "start": round(s, 2), "end": round(e, 2), "duration": round(e - s, 2),
            "title": str(c.get("title") or "Clip viral")[:120],
            "hook": str(c.get("hook") or "")[:200],
            "reason": str(c.get("reason") or "")[:400],
            "category": str(c.get("category") or "General")[:40],
        })
    out.sort(key=lambda x: x["start"])
    clean = []
    for c in out:
        if clean and c["start"] < clean[-1]["end"]:
            c["start"] = clean[-1]["end"] + 0.05
            c["duration"] = round(c["end"] - c["start"], 2)
        if c["end"] - c["start"] >= min(5.0, min_duration):
            clean.append(c)
    return clean


def _gemini_generate_json(prompt, max_output_tokens=4096) -> Optional[Dict[str, Any]]:
    if not GEMINI_API_KEY:
        return None
    url = (f"https://generativelanguage.googleapis.com/v1beta/models/"
           f"{GEMINI_MODEL}:generateContent?key={GEMINI_API_KEY}")
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0.6,
            "maxOutputTokens": max_output_tokens,
            "responseMimeType": "application/json",
        },
    }
    try:
        r = _requests.post(url, json=payload, timeout=60)
        if r.status_code != 200:
            log.warning(f"Gemini HTTP {r.status_code}: {r.text[:200]}")
            return None
        data = r.json()
        text = ""
        for cand in data.get("candidates", []):
            for part in cand.get("content", {}).get("parts", []):
                if "text" in part:
                    text += part["text"]
        if not text.strip():
            return None
        return json.loads(_strip_json_fences(text))
    except Exception as e:
        log.warning(f"Gemini error: {e}")
        return None


def _groq_generate_json(prompt, max_tokens=4096) -> Optional[Dict[str, Any]]:
    if not GROQ_API_KEY:
        return None
    url = "https://api.groq.com/openai/v1/chat/completions"
    payload = {
        "model": GROQ_MODEL,
        "messages": [
            {"role": "system", "content": "Responde SIEMPRE con JSON válido, sin texto extra."},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.6,
        "max_tokens": max_tokens,
        "response_format": {"type": "json_object"},
    }
    try:
        r = _requests.post(url, headers={
            "Authorization": f"Bearer {GROQ_API_KEY}",
            "Content-Type": "application/json",
        }, json=payload, timeout=60)
        if r.status_code != 200:
            log.warning(f"Groq HTTP {r.status_code}: {r.text[:200]}")
            return None
        data = r.json()
        text = data["choices"][0]["message"]["content"]
        return json.loads(_strip_json_fences(text))
    except Exception as e:
        log.warning(f"Groq error: {e}")
        return None


def _build_clips_prompt(words, category, total_duration, min_duration=20.0, max_duration=60.0):
    lines = []
    bucket_start = 0.0
    bucket_words = []
    for w in words:
        if w["start"] - bucket_start >= 4.0:
            lines.append(f"[{bucket_start:.1f}-{w['start']:.1f}s] {' '.join(bucket_words)}")
            bucket_start = w["start"]; bucket_words = []
        bucket_words.append(w["word"])
    if bucket_words:
        lines.append(f"[{bucket_start:.1f}-{total_duration:.1f}s] {' '.join(bucket_words)}")
    transcript = "\n".join(lines)[:14000]
    return f"""Eres un editor experto de clips virales (TikTok/Reels/Shorts).
A partir de esta transcripción con marcas de tiempo, selecciona entre 4 y 6 momentos
con mayor potencial viral. Categoría objetivo: {category}.
REGLA ESTRICTA DE DURACIÓN: cada clip debe durar entre {min_duration:.0f} y {max_duration:.0f} segundos.
Los clips NO deben solaparse y deben empezar y terminar en frases completas.

TRANSCRIPCIÓN:
{transcript}

Devuelve EXCLUSIVAMENTE un JSON con esta forma exacta:
{{
  "clips": [
    {{
      "start": <segundos float>,
      "end": <segundos float>,
      "title": "<título corto>",
      "hook": "<frase gancho del clip>",
      "reason": "<por qué es viral>",
      "category": "{category}"
    }}
  ]
}}
Nada de texto fuera del JSON."""


def pick_viral_clips(words, total_duration, category, job_id,
                     min_duration=20.0, max_duration=60.0):
    if not words:
        return [], "local-empty"
    update_job(job_id, status="analyzing", progress=65, message="Seleccionando momentos virales…")
    prompt = _build_clips_prompt(words, category, total_duration, min_duration, max_duration)

    if GEMINI_API_KEY:
        try:
            data = _gemini_generate_json(prompt)
            if data and isinstance(data.get("clips"), list) and data["clips"]:
                cleaned = _sanitize_clips(data["clips"], total_duration, min_duration, max_duration)
                if cleaned:
                    return cleaned, "gemini"
        except Exception as e:
            log.warning(f"Gemini fallo: {e}")

    if GROQ_API_KEY:
        try:
            data = _groq_generate_json(prompt)
            if data and isinstance(data.get("clips"), list) and data["clips"]:
                cleaned = _sanitize_clips(data["clips"], total_duration, min_duration, max_duration)
                if cleaned:
                    return cleaned, "groq"
        except Exception as e:
            log.warning(f"Groq fallo: {e}")

    log.info("Usando motor heurístico local para clips.")
    clips = local_viral_clips(words, total_duration, max_clips=6,
                              min_duration=min_duration, max_duration=max_duration)
    if not clips:
        n = max(1, int(total_duration // max(10, min_duration)))
        step = total_duration / n if n else total_duration
        for i in range(n):
            s = i * step; e = min(total_duration, s + step)
            if e - s >= min(5.0, min_duration):
                clips.append({
                    "start": round(s, 2), "end": round(e, 2),
                    "duration": round(e - s, 2),
                    "title": f"Clip {i+1}", "hook": "",
                    "reason": "División automática", "category": category,
                })
    return clips, "local"


# ========== 13. SUBTÍTULOS (.SRT y .ASS) ==========
def build_srt_for_window(words, clip_start, clip_end):
    out = []
    for w in words:
        if w["end"] <= clip_start or w["start"] >= clip_end:
            continue
        s = max(0.0, w["start"] - clip_start)
        e = min(clip_end - clip_start, w["end"] - clip_start)
        if e <= s:
            continue
        out.append({"start": round(s, 3), "end": round(e, 3), "word": w["word"]})
    return out


def _wrap_srt_lines(words, max_chars=SRT_MAX_CHARS_LINE, max_lines=SRT_MAX_LINES):
    lines = []; current = ""
    for w in words:
        candidate = f"{current} {w}".strip() if current else w
        if len(candidate) <= max_chars:
            current = candidate
        else:
            if not current or len(w) > max_chars:
                return None
            lines.append(current)
            current = w
            if len(lines) >= max_lines:
                return None
    if current:
        lines.append(current)
    return lines if len(lines) <= max_lines else None


def build_grouped_srt(word_subtitles, max_chars_line=SRT_MAX_CHARS_LINE,
                      max_lines=SRT_MAX_LINES, max_gap_sec=0.85, max_block_sec=5.0):
    if not word_subtitles:
        return ""
    blocks: List[str] = []
    buf: List[Dict[str, Any]] = []

    def flush(items):
        if not items:
            return
        tokens = [str(x.get("word", "")).strip() for x in items if str(x.get("word", "")).strip()]
        if not tokens:
            return
        wrapped = _wrap_srt_lines(tokens, max_chars=max_chars_line, max_lines=max_lines)
        if not wrapped:
            joined = " ".join(tokens)
            wrapped = [joined[i:i + max_chars_line] for i in range(0, len(joined), max_chars_line)][:max_lines]
        idx = len(blocks) + 1
        start_ts = format_srt_time(float(items[0].get("start", 0.0)))
        end_ts = format_srt_time(float(items[-1].get("end", items[-1].get("start", 0.0))))
        blocks.append(f"{idx}\n{start_ts} --> {end_ts}\n" + "\n".join(wrapped))

    for item in word_subtitles:
        word = str(item.get("word", "")).strip()
        if not word:
            continue
        if not buf:
            buf.append(item); continue
        prev = buf[-1]
        gap = float(item.get("start", 0.0)) - float(prev.get("end", 0.0))
        span = float(item.get("end", 0.0)) - float(buf[0].get("start", 0.0))
        candidate_tokens = [str(x.get("word", "")).strip() for x in buf] + [word]
        wrapped_test = _wrap_srt_lines(candidate_tokens, max_chars=max_chars_line, max_lines=max_lines)
        if wrapped_test is None or gap > max_gap_sec or span > max_block_sec:
            flush(buf); buf = [item]
        else:
            buf.append(item)
            if word.endswith((".", "!", "?")) and len(" ".join(candidate_tokens)) >= max_chars_line:
                flush(buf); buf = []
    flush(buf)
    return "\n\n".join(blocks) + ("\n" if blocks else "")


def write_grouped_srt(clip_words, path):
    path.write_text(build_grouped_srt(clip_words), encoding="utf-8")


def _ass_header(size):
    return (
        "[Script Info]\nScriptType: v4.00+\nPlayResX: 1080\nPlayResY: 1920\n"
        "WrapStyle: 2\nScaledBorderAndShadow: yes\nYCbCr Matrix: TV.709\n\n"
        "[V4+ Styles]\n"
        "Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, "
        "OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, "
        "ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, "
        "Alignment, MarginL, MarginR, MarginV, Encoding\n"
        f"Style: Default,Arial Black,{size},&H00FFFFFF,&H000000FF,"
        "&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,6,2,2,60,60,180,1\n"
        f"Style: Active,Arial Black,{size},&H0000FFFF,&H000000FF,"
        "&H00000000,&H80000000,-1,0,0,0,100,100,0,0,1,6,2,2,60,60,180,1\n"
        "\n[Events]\n"
        "Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
    )


def _alignment_for(position):
    return {"top": 8, "middle": 5, "bottom": 2}.get(position, 2)


def _escape_ass_text(text):
    return text.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}")


def write_ass(clip_words, path, style, position, size, color_hex, highlight_hex, bg_hex, bg_opacity):
    if not clip_words:
        path.write_text(_ass_header(size), encoding="utf-8"); return
    primary = hex_to_ass_color(color_hex, 1.0)
    highlight = hex_to_ass_color(highlight_hex, 1.0)
    bgc = hex_to_ass_color(bg_hex, bg_opacity)
    align = _alignment_for(position)
    header = _ass_header(size).replace("&H00FFFFFF", primary)
    header = header.replace("&H0000FFFF", highlight).replace("&H80000000", bgc)
    header = header.replace(",1,6,2,2,60,60,180,1", f",1,6,2,{align},60,60,180,1")
    events = []
    if style == "wordcut":
        for w in clip_words:
            t0 = format_ass_time(w["start"]); t1 = format_ass_time(w["end"])
            events.append(f"Dialogue: 0,{t0},{t1},Active,,0,0,0,,{_escape_ass_text(w['word'].upper())}")
    elif style == "hormozi":
        n = len(clip_words)
        for i, w in enumerate(clip_words):
            lo = max(0, i - 1); hi = min(n, i + 2); parts = []
            for k in range(lo, hi):
                token = _escape_ass_text(clip_words[k]["word"].upper())
                if k == i:
                    parts.append(f"{{\\c{highlight}\\fscx115\\fscy115}}{token}{{\\r}}")
                else:
                    parts.append(f"{{\\c{primary}\\fscx90\\fscy90}}{token}{{\\r}}")
            events.append(f"Dialogue: 0,{format_ass_time(w['start'])},{format_ass_time(w['end'])},Default,,0,0,0,,{' '.join(parts)}")
    elif style == "karaoke":
        groups, cur = [], []
        for w in clip_words:
            if cur and (w["start"] - cur[-1]["end"] > 0.6 or len(cur) >= 5):
                groups.append(cur); cur = []
            cur.append(w)
        if cur: groups.append(cur)
        for g in groups:
            if not g: continue
            parts = []
            for w in g:
                cs = max(1, int(round((w["end"] - w["start"]) * 100)))
                parts.append(f"{{\\kf{cs}}}{_escape_ass_text(w['word'].upper())} ")
            events.append(f"Dialogue: 0,{format_ass_time(g[0]['start'])},{format_ass_time(g[-1]['end'])},Active,,0,0,0,,{''.join(parts).rstrip()}")
    elif style == "sweep":
        for w in clip_words:
            dur_cs = max(1, int(round((w["end"] - w["start"]) * 100)))
            events.append(f"Dialogue: 0,{format_ass_time(w['start'])},{format_ass_time(w['end'])},Active,,0,0,0,,{{\\kf{dur_cs}}}{_escape_ass_text(w['word'].upper())}")
    else:
        for w in clip_words:
            events.append(f"Dialogue: 0,{format_ass_time(w['start'])},{format_ass_time(w['end'])},Active,,0,0,0,,{_escape_ass_text(w['word'].upper())}")
    path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")


# ========== 14. RENDER CON FFmpeg ==========
def _video_filter_vertical(mode):
    if mode == "blur":
        return ("[0:v]split=2[bg][fg];"
                "[bg]scale=1080:1920:force_original_aspect_ratio=increase,"
                "crop=1080:1920,boxblur=30:2[bg2];"
                "[fg]scale=1080:1920:force_original_aspect_ratio=decrease[fg2];"
                "[bg2][fg2]overlay=(W-w)/2:(H-h)/2")
    return "[0:v]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"


def render_clip(source_video, clip_start, clip_end, clip_words, job_id,
                out_filename, style, position, size, color_hex, highlight_hex,
                bg_hex, bg_opacity, vertical_mode="crop", force_cpu=False):
    if not FFMPEG_BIN:
        raise RuntimeError("ffmpeg no encontrado")
    clip_dir = OUTPUTS_DIR / job_id / "clips"
    clip_dir.mkdir(parents=True, exist_ok=True)
    ass_name = Path(out_filename).stem + ".ass"
    ass_path = clip_dir / ass_name
    srt_name = Path(out_filename).stem + ".srt"
    srt_path = clip_dir / srt_name
    write_grouped_srt(clip_words, srt_path)
    write_ass(clip_words, ass_path, style, position, size, color_hex, highlight_hex, bg_hex, bg_opacity)
    out_mp4 = clip_dir / out_filename
    duration = max(0.5, clip_end - clip_start)
    filter_complex = _video_filter_vertical(vertical_mode) + f",ass={ass_name}[v]"

    def _run_ffmpeg(use_hw):
        if use_hw:
            vcodec = ["-c:v", "h264_nvenc", "-preset", "p4", "-rc", "vbr", "-cq", "20"]
        else:
            vcodec = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20"]
        cmd = [FFMPEG_BIN, "-y", "-ss", f"{clip_start:.3f}", "-t", f"{duration:.3f}",
               "-i", str(source_video), "-filter_complex", filter_complex,
               "-map", "[v]", "-map", "0:a?", *vcodec, "-pix_fmt", "yuv420p",
               "-c:a", "aac", "-b:a", "160k", "-movflags", "+faststart",
               "-shortest", str(out_mp4.name)]
        return subprocess.run(cmd, cwd=str(clip_dir), stdout=subprocess.PIPE, stderr=subprocess.PIPE)

    use_hw = bool(USE_NVENC) and not force_cpu
    with _RENDER_QUEUE.slot(job_id):
        update_job(job_id, status="rendering", queue_position=0, progress=80,
                   message=f"Renderizando {out_filename}…")
        proc = _run_ffmpeg(use_hw)
        if (proc.returncode != 0 or not out_mp4.is_file()) and use_hw:
            proc = _run_ffmpeg(False)
        if proc.returncode != 0 or not out_mp4.is_file():
            raise RuntimeError(f"FFmpeg falló: {proc.stderr.decode('utf-8','ignore')[-1200:]}")
    return out_mp4


# ========== 15. PIPELINE DE GENERACIÓN ==========
def run_generation_pipeline(job_id):
    try:
        job = get_job(job_id)
    except HTTPException:
        return
    try:
        url = job["url"]; category = job.get("category", "General")
        style = job.get("style", DEFAULT_SUBTITLE_STYLE)
        position = job.get("position", DEFAULT_SUBTITLE_POSITION)
        size = int(job.get("size", DEFAULT_SUBTITLE_SIZE))
        color = job.get("color", DEFAULT_SUBTITLE_COLOR)
        highlight = job.get("highlight", DEFAULT_SUBTITLE_HIGHLIGHT)
        bg = job.get("bg", DEFAULT_SUBTITLE_BG)
        bg_op = float(job.get("bg_opacity", DEFAULT_SUBTITLE_BG_OPACITY))
        vertical = job.get("vertical_mode", "crop")
        min_dur = float(job.get("min_duration", DEFAULT_MIN_DURATION))
        max_dur = float(job.get("max_duration", DEFAULT_MAX_DURATION))

        work = OUTPUTS_DIR / job_id
        work.mkdir(parents=True, exist_ok=True)
        transcript_cache = work / "transcript.json"

        update_job(job_id, status="downloading", progress=2, message="Resolviendo URL…")
        src = download_youtube(url, job_id, work)

        update_job(job_id, progress=42, message="Analizando metadatos…")
        total_dur = ffprobe_duration(src) or 0.0
        if total_dur <= 0:
            raise RuntimeError("No se pudo determinar la duración del video")

        update_job(job_id, progress=44, message="Preparando transcripción…")
        tr = transcribe_media(src, job_id, update=True, cache_path=transcript_cache, use_cache=True)
        words = tr["words"]; language = tr["language"]

        clips_raw, engine = pick_viral_clips(words, total_dur, category, job_id, min_dur, max_dur)
        if not clips_raw:
            raise RuntimeError("No se generaron clips (transcripción vacía)")

        update_job(job_id, progress=72, message=f"Renderizando {len(clips_raw)} clips…")
        clips_out = []
        for idx, c in enumerate(clips_raw, start=1):
            clip_words = build_srt_for_window(words, c["start"], c["end"])
            filename = f"clip_{idx:02d}.mp4"
            try:
                render_clip(src, c["start"], c["end"], clip_words, job_id, filename,
                            style, position, size, color, highlight, bg, bg_op, vertical_mode=vertical)
            except Exception as e:
                log.exception(f"Fallo render clip {filename}: {e}")
                continue
            clips_out.append({
                "filename": filename,
                "title": c.get("title") or f"Clip {idx}",
                "hook": c.get("hook") or "",
                "reason": c.get("reason") or "",
                "category": c.get("category") or category,
                "start": c["start"], "end": c["end"],
                "duration": round(c["end"] - c["start"], 2),
                "srt_filename": filename.replace(".mp4", ".srt"),
                "subtitles": clip_words,
            })
            update_job(job_id, progress=72 + int(25 * idx / max(1, len(clips_raw))),
                       message=f"Clip {idx}/{len(clips_raw)} listo")

        if not transcript_cache.is_file():
            _save_transcript_cache(transcript_cache, {
                "language": language, "duration": total_dur,
                "words": words, "segments": tr.get("segments", []),
                "engine": tr.get("engine", "unknown"),
            })

        source_deleted = False
        if DELETE_SOURCE_AFTER_RENDER and clips_out:
            for src_file in work.glob("source.*"):
                try:
                    src_file.unlink(missing_ok=True); source_deleted = True
                except OSError:
                    pass

        update_job(job_id, status="done", queue_position=0, progress=100,
                   message=f"{len(clips_out)} clips generados ({engine}) · transcribe={tr.get('engine','?')}",
                   clips=clips_out, engine=engine, language=language,
                   source_duration=total_dur, source_deleted=source_deleted,
                   transcribe_engine=tr.get("engine"))
    except Exception as e:
        log.exception(f"[job {job_id}] ERROR")
        update_job(job_id, status="error", queue_position=0,
                   error=str(e), message=f"Error: {e}")


# ========== 16. ANÁLISIS VIRAL ==========
def _analysis_cache_path(job_id, filename):
    return DATA_DIR / "analysis" / f"{job_id}__{filename}.json"


def _heuristic_analysis(clip_words, duration):
    n = len(clip_words)
    if n == 0 or duration <= 0:
        return _empty_analysis("local-empty")
    wps = n / max(0.5, duration)
    pauses = [clip_words[i]["start"] - clip_words[i-1]["end"]
              for i in range(1, n) if clip_words[i]["start"] - clip_words[i-1]["end"] > 0.25]
    pause_avg = sum(pauses)/len(pauses) if pauses else 0.0
    pause_max = max(pauses) if pauses else 0.0
    hook_words = [w for w in clip_words if w["start"] <= 3.0]
    hook_text = " ".join(w["word"] for w in hook_words).strip()
    hook_strength = clamp((len(hook_words) * 4) + (8 if "?" in hook_text else 0) + (5 if "!" in hook_text else 0), 0, 100)
    tail_text = " ".join(w["word"] for w in clip_words if w["end"] >= duration - 3.0).lower()
    cta = any(k in tail_text for k in ["sígueme", "suscríbete", "suscribete", "comenta", "comparte", "like", "guarda"])
    if wps < 1.8: pacing_label, pacing_score = "Lento", 40
    elif wps < 2.6: pacing_label, pacing_score = "Medio", 65
    elif wps < 3.6: pacing_label, pacing_score = "Rápido", 85
    else: pacing_label, pacing_score = "Muy rápido", 70
    wlens = [max(0.01, w["end"] - w["start"]) for w in clip_words]
    avg_len = sum(wlens) / len(wlens)
    variation = math.sqrt(sum((x - avg_len) ** 2 for x in wlens) / len(wlens))
    retention = clamp(60 + hook_strength * 0.25 + pacing_score * 0.2 - pause_max * 8, 0, 100)

    def score_for(base_bonus, target):
        s = 55.0 + (hook_strength - 50) * 0.25 + (pacing_score - 60) * 0.15
        s += base_bonus + clamp((wps - target) * 4, -10, 10) + (6 if cta else 0)
        return {
            "score": round(clamp(s, 0, 100), 1),
            "hook": hook_text[:120] or "—",
            "reason": _reason_for(target, wps, hook_strength, cta, pause_max),
            "hashtags": _hashtags_for_platform(tail_text + " " + hook_text),
        }

    platforms = {
        "tiktok": score_for(+4, 3.2),
        "instagram": score_for(+2, 2.9),
        "youtube": score_for(+3, 3.0),
        "facebook": score_for(-2, 2.6),
    }
    overall = round(sum(p["score"] for p in platforms.values()) / 4, 1)
    return {
        "engine": "local", "overall_score": overall,
        "hook_strength": round(hook_strength, 1),
        "retention": round(retention, 1),
        "pacing": {"words_per_second": round(wps, 2), "label": pacing_label,
                   "score": pacing_score, "avg_pause": round(pause_avg, 2),
                   "max_pause": round(pause_max, 2), "variation": round(variation, 3)},
        "platforms": platforms, "duration": round(duration, 2),
        "words": n, "language": None,
    }


def _hashtags_for_platform(text):
    base = ["#viral", "#fyp", "#parati"]
    t = text.lower()
    if any(k in t for k in ["dinero", "money", "negocio"]): base += ["#dinero", "#negocios"]
    if any(k in t for k in ["motivación", "motivacion", "éxito", "exito"]): base += ["#motivacion", "#exito"]
    if any(k in t for k in ["humor", "risa", "jaja"]): base += ["#humor", "#risas"]
    if any(k in t for k in ["tips", "tutorial", "aprende"]): base += ["#tips", "#aprende"]
    return list(dict.fromkeys(base))[:8]


def _reason_for(target_wps, wps, hook, cta, pause_max):
    reasons = []
    reasons.append("gancho inicial fuerte" if hook >= 55 else "gancho inicial débil")
    reasons.append("ritmo por encima del objetivo" if wps >= target_wps else "ritmo por debajo del objetivo")
    if cta: reasons.append("cierre con llamada a la acción")
    if pause_max > 1.5: reasons.append("pausa larga detectada")
    return "; ".join(reasons)


def _empty_analysis(engine="empty"):
    return {
        "engine": engine, "overall_score": 0, "hook_strength": 0, "retention": 0,
        "pacing": {"words_per_second": 0, "label": "—", "score": 0,
                   "avg_pause": 0, "max_pause": 0, "variation": 0},
        "platforms": {
            "tiktok": {"score": 0, "hook": "", "reason": "sin datos", "hashtags": []},
            "instagram": {"score": 0, "hook": "", "reason": "sin datos", "hashtags": []},
            "youtube": {"score": 0, "hook": "", "reason": "sin datos", "hashtags": []},
            "facebook": {"score": 0, "hook": "", "reason": "sin datos", "hashtags": []},
        },
        "duration": 0, "words": 0, "language": None,
    }


def _ai_analysis_prompt(clip_words, duration, base, category):
    text = " ".join(w["word"] for w in clip_words)[:3000]
    return f"""Analiza este clip para TikTok, IG Reels, YT Shorts, FB Reels. Devuelve JSON.

Categoría: {category}
Duración: {duration:.1f}s
Transcripción: {text}
Base: {json.dumps(base, ensure_ascii=False)[:900]}

Esquema:
{{
  "overall_score": <0-100>, "hook_strength": <0-100>, "retention": <0-100>,
  "pacing": {{"words_per_second": <num>, "label": "<Lento|Medio|Rápido|Muy rápido>", "score": <0-100>}},
  "platforms": {{
    "tiktok": {{"score": <0-100>, "hook": "<frase>", "reason": "<razón>", "hashtags": ["#a","#b"]}},
    "instagram": {{"score": <0-100>, "hook": "<frase>", "reason": "<razón>", "hashtags": ["#a","#b"]}},
    "youtube": {{"score": <0-100>, "hook": "<frase>", "reason": "<razón>", "hashtags": ["#a","#b"]}},
    "facebook": {{"score": <0-100>, "hook": "<frase>", "reason": "<razón>", "hashtags": ["#a","#b"]}}
  }}
}}"""


def analyze_clip(clip_words, duration, category, job_id, filename, force=False):
    cache = _analysis_cache_path(job_id, filename)
    if not force and cache.is_file():
        try:
            return json.loads(cache.read_text(encoding="utf-8"))
        except Exception:
            pass
    base = _heuristic_analysis(clip_words, duration)
    result = base
    if GEMINI_API_KEY:
        try:
            with _ANALYSIS_QUEUE_SEM:
                data = _gemini_generate_json(_ai_analysis_prompt(clip_words, duration, base, category), max_output_tokens=2048)
            if data and "platforms" in data:
                result = _merge_analysis(base, data, engine="gemini")
        except Exception as e:
            log.warning(f"analyze gemini fallo: {e}")
    if result.get("engine") == "local" and GROQ_API_KEY:
        try:
            with _ANALYSIS_QUEUE_SEM:
                data = _groq_generate_json(_ai_analysis_prompt(clip_words, duration, base, category), max_tokens=2048)
            if data and "platforms" in data:
                result = _merge_analysis(base, data, engine="groq")
        except Exception as e:
            log.warning(f"analyze groq fallo: {e}")
    try:
        cache.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass
    return result


def _merge_analysis(base, ai, engine):
    def num(x, d=0.0):
        try: return float(x)
        except Exception: return d
    out = dict(base)
    out["engine"] = engine
    out["overall_score"] = round(clamp(num(ai.get("overall_score", base["overall_score"])), 0, 100), 1)
    out["hook_strength"] = round(clamp(num(ai.get("hook_strength", base["hook_strength"])), 0, 100), 1)
    out["retention"] = round(clamp(num(ai.get("retention", base["retention"])), 0, 100), 1)
    pac = ai.get("pacing") or {}
    if isinstance(pac, dict):
        out["pacing"] = {
            "words_per_second": round(num(pac.get("words_per_second", base["pacing"]["words_per_second"])), 2),
            "label": str(pac.get("label", base["pacing"]["label"]))[:20],
            "score": int(clamp(num(pac.get("score", base["pacing"]["score"])), 0, 100)),
            "avg_pause": base["pacing"]["avg_pause"],
            "max_pause": base["pacing"]["max_pause"],
            "variation": base["pacing"]["variation"],
        }
    plats = ai.get("platforms") or {}
    merged = {}
    for key in ("tiktok", "instagram", "youtube", "facebook"):
        p = plats.get(key) if isinstance(plats, dict) else None
        bp = base["platforms"][key]
        if isinstance(p, dict):
            hts = p.get("hashtags") if isinstance(p.get("hashtags"), list) else bp["hashtags"]
            merged[key] = {
                "score": round(clamp(num(p.get("score", bp["score"])), 0, 100), 1),
                "hook": str(p.get("hook", bp["hook"]))[:200],
                "reason": str(p.get("reason", bp["reason"]))[:300],
                "hashtags": [str(h)[:40] for h in hts if h][:10],
            }
        else:
            merged[key] = bp
    out["platforms"] = merged
    return out


# ========== 17. CAPTURA DE DIRECTOS ==========
def _resolve_live_url(url):
    fmt_selector = _ytdlp_format_selector()
    if YTDLP_BIN:
        cmd = [YTDLP_BIN, "--no-warnings", "--no-playlist",
               "-f", fmt_selector, "-g"]
        cmd += _ytdlp_cli_extra()
        cmd.append(url)
        r = subprocess.run(cmd, capture_output=True, timeout=60)
        if r.returncode != 0:
            raise RuntimeError(r.stderr.decode("utf-8", "ignore")[-500:])
        lines = [l for l in r.stdout.decode("utf-8", "ignore").splitlines() if l.strip()]
        if lines:
            return lines[0]
        raise RuntimeError("yt-dlp no devolvió URL")
    import yt_dlp  # type: ignore
    opts = _ytdlp_base_opts()
    opts["format"] = fmt_selector
    with yt_dlp.YoutubeDL(opts) as ydl:
        info = ydl.extract_info(url, download=False)
        formats = info.get("formats") or []
        for f in formats:
            h = int(f.get("height") or 0)
            if f.get("ext") == "mp4" and f.get("vcodec") != "none" and (h == 0 or h <= MAX_HEIGHT):
                return f["url"]
        if formats:
            return formats[-1]["url"]
    raise RuntimeError("No se pudo resolver el directo")


def find_adaptive_cut_point(segments, min_sec=LIVE_MIN_CLIP_SEC, max_sec=LIVE_MAX_CLIP_SEC):
    if not segments:
        return None, ""
    total_span = float(segments[-1].get("end", 0.0))
    if total_span < min_sec:
        return None, ""
    best_cut = None
    for i in range(len(segments) - 1):
        end_curr = float(segments[i]["end"])
        next_start = float(segments[i + 1]["start"])
        if min_sec <= end_curr <= max_sec and (next_start - end_curr) >= 0.65:
            best_cut = end_curr
            if end_curr >= 30.0:
                break
    if best_cut is None:
        if total_span >= max_sec:
            cands = [float(s["end"]) for s in segments if min_sec <= float(s["end"]) <= max_sec]
            best_cut = cands[-1] if cands else max_sec
        else:
            return None, ""
    text = " ".join(str(s.get("text", "")).strip() for s in segments
                    if float(s.get("end", 0.0)) <= best_cut + 0.25).strip()
    return round(float(best_cut), 2), text


def _run_adaptive_live_worker(job_id, stream_url):
    job_dir = LIVE_DIR / Path(job_id).name
    buffer_dir = job_dir / "_buffer"
    job_dir.mkdir(parents=True, exist_ok=True)
    buffer_dir.mkdir(parents=True, exist_ok=True)
    raw_pattern = str(buffer_dir / "chunk_%04d.ts")
    inputs = (["-i", stream_url.splitlines()[0], "-i", stream_url.splitlines()[1]]
              if "\n" in stream_url else ["-i", stream_url])
    cmd = [FFMPEG_BIN, "-y", *inputs,
           "-c:v", "libx264", "-preset", "veryfast", "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "128k",
           "-f", "segment", "-segment_time", "15",
           "-reset_timestamps", "1", raw_pattern]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                            text=True, encoding="utf-8", errors="replace")
    _LIVE_PROCS[job_id] = {"process": proc, "stop_requested": False}
    update_job(job_id, status="running", progress=50,
               message=f"Captura adaptativa activa (bloques 15s -> cortes {int(LIVE_MIN_CLIP_SEC)}-{int(LIVE_MAX_CLIP_SEC)}s)",
               segment_seconds=15)
    clip_index = 0
    processed_chunks = set()

    try:
        while proc.poll() is None or any(p.name not in processed_chunks for p in buffer_dir.glob("chunk_*.ts")):
            if _LIVE_PROCS.get(job_id, {}).get("stop_requested"):
                if proc.poll() is None:
                    proc.terminate()
                break
            all_chunks = sorted(buffer_dir.glob("chunk_*.ts"))
            ready = all_chunks[:-1] if proc.poll() is None else all_chunks
            pending = [c for c in ready if c.name not in processed_chunks and c.exists() and c.stat().st_size > 0]
            if len(pending) < 2 and proc.poll() is None:
                time.sleep(2); continue
            if not pending:
                break
            concat_list = buffer_dir / "concat.txt"
            concat_list.write_text("\n".join(f"file '{c.resolve().as_posix()}'" for c in pending), encoding="utf-8")
            merged_ts = buffer_dir / "merged_window.ts"
            subprocess.run([FFMPEG_BIN, "-y", "-f", "concat", "-safe", "0",
                            "-i", str(concat_list), "-c", "copy", str(merged_ts)],
                           capture_output=True)
            if not merged_ts.exists() or merged_ts.stat().st_size == 0:
                time.sleep(2); continue
            tr_window = None
            try:
                tr_window = transcribe_media(merged_ts, job_id=None, update=False, use_cache=False)
                segs = tr_window["segments"]
                max_limit = LIVE_MAX_CLIP_SEC if proc.poll() is None else (LIVE_MAX_CLIP_SEC + 5.0)
                cut_sec, clip_text = find_adaptive_cut_point(segs, LIVE_MIN_CLIP_SEC, max_limit)
            except Exception:
                cut_sec, clip_text = (30.0, "") if len(pending) >= 4 else (None, "")
            if cut_sec:
                out_path = job_dir / f"clip_{clip_index:03d}.mp4"
                subprocess.run([FFMPEG_BIN, "-y", "-i", str(merged_ts), "-t", f"{cut_sec:.2f}",
                                "-vf", "scale=1080:1920:force_original_aspect_ratio=decrease,pad=1080:1920:(ow-iw)/2:(oh-ih)/2:black",
                                "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
                                "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "128k",
                                "-movflags", "+faststart", str(out_path)],
                               capture_output=True)
                if out_path.exists() and out_path.stat().st_size > 0:
                    out_path.with_suffix(".json").write_text(json.dumps({
                        "duration": cut_sec, "text": clip_text,
                        "title": (clip_text[:54] + "...") if len(clip_text) > 54 else (clip_text or f"Momento #{clip_index + 1}"),
                    }, ensure_ascii=False), encoding="utf-8")
                    if tr_window:
                        clip_words = build_srt_for_window(tr_window.get("words", []), 0.0, cut_sec)
                        clip_segs = [s for s in tr_window.get("segments", []) if float(s.get("start", 0.0)) < cut_sec]
                        _save_transcript_cache(out_path.with_suffix(".transcript.json"), {
                            "language": tr_window.get("language", "es"),
                            "duration": cut_sec, "words": clip_words,
                            "segments": clip_segs,
                            "engine": tr_window.get("engine"),
                        })
                    clip_index += 1
                remainder_ts = buffer_dir / "remainder.ts"
                subprocess.run([FFMPEG_BIN, "-y", "-ss", str(cut_sec),
                                "-i", str(merged_ts), "-c", "copy", str(remainder_ts)],
                               capture_output=True)
                for c in pending:
                    processed_chunks.add(c.name); c.unlink(missing_ok=True)
                if remainder_ts.exists() and remainder_ts.stat().st_size > 10_000:
                    kept = f"chunk_{pending[-1].stem.split('_')[1]}_rem.ts"
                    remainder_ts.replace(buffer_dir / kept)
                merged_ts.unlink(missing_ok=True)
            else:
                time.sleep(3)
        if _LIVE_PROCS.get(job_id, {}).get("stop_requested"):
            update_job(job_id, status="done", message="Captura detenida por el usuario.")
        else:
            update_job(job_id, status="done", progress=100, message="Transmisión finalizada.")
    except Exception as exc:
        log.exception(f"[live {job_id}] Error en worker adaptativo")
        update_job(job_id, status="error", error=str(exc), message=f"Error en directo: {exc}")
    finally:
        _LIVE_PROCS.pop(job_id, None)
        try:
            if proc.poll() is None:
                proc.terminate()
        except Exception:
            pass


def _run_legacy_live_capture(job_id, stream_url):
    out_dir = LIVE_DIR / job_id
    out_dir.mkdir(parents=True, exist_ok=True)
    seg_pattern = str(out_dir / "fragmento_%03d.mp4")
    vf = "scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920"
    cmd = [FFMPEG_BIN, "-hide_banner", "-loglevel", "warning",
           "-reconnect", "1", "-reconnect_streamed", "1",
           "-reconnect_delay_max", str(LIVE_MAX_RECONNECT),
           "-i", stream_url, "-vf", vf,
           "-c:v", "libx264", "-preset", "veryfast", "-crf", "23",
           "-pix_fmt", "yuv420p",
           "-c:a", "aac", "-b:a", "128k",
           "-f", "segment", "-segment_time", str(LIVE_SEGMENT_SECONDS),
           "-reset_timestamps", "1",
           "-force_key_frames", f"expr:gte(t,n_forced*{LIVE_SEGMENT_SECONDS})",
           "-segment_format", "mp4",
           "-segment_format_options", "movflags=+faststart", seg_pattern]
    proc = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
    _LIVE_PROCS[job_id] = {"process": proc, "stop_requested": False}

    def waiter():
        try:
            _, err = proc.communicate(); rc = proc.returncode
        except Exception:
            rc = -1; err = b""
        _LIVE_PROCS.pop(job_id, None)
        try:
            job = get_job(job_id)
            if job.get("status") == "running":
                update_job(job_id, status="error" if rc not in (0, None) else "done",
                           error=(err.decode("utf-8", "ignore")[-500:] if rc not in (0, None) else None),
                           message="Directo finalizado")
        except Exception:
            pass

    threading.Thread(target=waiter, daemon=True, name=f"live-wait-{job_id}").start()


def start_live_capture(job_id, stream_url):
    if LIVE_ADAPTIVE_CAPTURE:
        threading.Thread(target=_run_adaptive_live_worker, args=(job_id, stream_url),
                         daemon=True, name=f"live-adaptive-{job_id}").start()
    else:
        _run_legacy_live_capture(job_id, stream_url)


def stop_live_capture(job_id):
    info = _LIVE_PROCS.get(job_id)
    if not info:
        return False
    info["stop_requested"] = True
    proc = info.get("process")
    if not proc:
        return False
    try:
        try:
            proc.terminate()
        except Exception:
            pass
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
        return True
    except Exception:
        return False


def list_live_segments(job_id):
    out_dir = LIVE_DIR / job_id
    if not out_dir.is_dir():
        return []
    items = []
    for f in sorted(out_dir.glob("*.mp4")):
        try:
            st = f.stat()
            dur = ffprobe_duration(f) if FFPROBE_BIN else 0.0
            meta_file = f.with_suffix(".json")
            title = f.stem; text = ""
            if meta_file.is_file():
                try:
                    meta = json.loads(meta_file.read_text(encoding="utf-8"))
                    title = meta.get("title") or title
                    text = meta.get("text") or ""
                except Exception:
                    pass
            signed = sign_media_url(f"/api/live/file/{job_id}/{f.name}")
            items.append({
                "filename": f.name, "title": title, "text": text,
                "size": st.st_size, "duration": round(dur, 2),
                "url": signed, "download_url": signed,
                "created_at": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            })
        except Exception:
            continue
    return items


# ========== 18. FASTAPI APP + MIDDLEWARE ==========
app = FastAPI(title="ClipVibe AI", version="1.5.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=CORS_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Range", "X-App-Password"],
    expose_headers=["Content-Range", "Content-Length", "Accept-Ranges", "Content-Disposition"],
)


def _check_auth(authorization, x_app_password):
    if not APP_PASSWORD:
        return
    token = None
    if authorization and authorization.lower().startswith("bearer "):
        token = authorization[7:].strip()
    elif x_app_password:
        token = x_app_password.strip()
    if not token:
        raise HTTPException(status_code=401, detail="No autorizado")
    if verify_session_token(token) or verify_password_const_time(token):
        return
    raise HTTPException(status_code=401, detail="Sesión expirada o contraseña inválida")


@app.middleware("http")
async def _auth_mw(request: Request, call_next):
    path = request.url.path
    if request.method == "OPTIONS":
        return await call_next(request)
    if path in {"/api/health", "/api/ai-status", "/api/login", "/api/auth/status"}:
        return await call_next(request)
    if path.startswith("/download/") or path.startswith("/api/live/file/"):
        try:
            verify_signed_url(path, request.query_params.get("exp"), request.query_params.get("sig"))
        except HTTPException as exc:
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
        return await call_next(request)
    if APP_PASSWORD:
        try:
            _check_auth(request.headers.get("authorization"), request.headers.get("x-app-password"))
        except HTTPException as exc:
            return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
    return await call_next(request)


# ========== 19. MODELOS ==========
class LoginReq(BaseModel):
    password: str = ""


class SignUrlReq(BaseModel):
    path: str = Field(..., min_length=5)


class GenerateReq(BaseModel):
    url: str = Field(..., min_length=8)
    category: str = "General"
    min_duration: int = Field(default=DEFAULT_MIN_DURATION, ge=5, le=180)
    max_duration: int = Field(default=DEFAULT_MAX_DURATION, ge=10, le=300)
    style: str = DEFAULT_SUBTITLE_STYLE
    position: str = DEFAULT_SUBTITLE_POSITION
    size: int = DEFAULT_SUBTITLE_SIZE
    color: str = DEFAULT_SUBTITLE_COLOR
    highlight: str = DEFAULT_SUBTITLE_HIGHLIGHT
    bg: str = DEFAULT_SUBTITLE_BG
    bg_opacity: float = DEFAULT_SUBTITLE_BG_OPACITY
    vertical_mode: str = "crop"

    @field_validator("url")
    @classmethod
    def _validate_url(cls, v):
        v = v.strip()
        if not (v.startswith("http://") or v.startswith("https://")):
            raise ValueError("URL inválida")
        return v

    @model_validator(mode="after")
    def _normalize_durations(self):
        if self.max_duration < self.min_duration:
            self.min_duration, self.max_duration = self.max_duration, self.min_duration
        return self


class LiveStartReq(BaseModel):
    url: str = Field(..., min_length=8)

    @field_validator("url")
    @classmethod
    def _validate_url(cls, v):
        v = v.strip()
        if not (v.startswith("http://") or v.startswith("https://")):
            raise ValueError("URL inválida")
        return v


class RenderReq(BaseModel):
    subtitles: List[Dict[str, Any]]
    style: str = DEFAULT_SUBTITLE_STYLE
    position: str = DEFAULT_SUBTITLE_POSITION
    size: int = DEFAULT_SUBTITLE_SIZE
    color: str = DEFAULT_SUBTITLE_COLOR
    highlight: str = DEFAULT_SUBTITLE_HIGHLIGHT
    bg: str = DEFAULT_SUBTITLE_BG
    bg_opacity: float = DEFAULT_SUBTITLE_BG_OPACITY
    vertical_mode: str = "crop"


class AccountReq(BaseModel):
    platform: str
    name: str
    handle: str = ""


class AnalyzeReq(BaseModel):
    force: bool = False
    category: Optional[str] = None


# ========== 20. RUTAS ==========
@app.get("/api/health")
def api_health():
    return {"status": "ok", "binaries": startup_report(), "time": datetime.now(timezone.utc).isoformat()}


@app.get("/api/auth/status")
def api_auth_status():
    return {"auth_required": bool(APP_PASSWORD), "signed_urls": REQUIRE_SIGNED_URLS,
            "signed_url_ttl_minutes": SIGNED_URL_TTL_MINUTES}


@app.post("/api/login")
def api_login(req: LoginReq):
    if not APP_PASSWORD:
        return {"ok": True, "auth_required": False, "token": "", "expires_at": None}
    if not verify_password_const_time(req.password):
        time.sleep(0.15)
        raise HTTPException(status_code=401, detail="Contraseña incorrecta")
    token, expires_at = create_session_token()
    return {"ok": True, "auth_required": True, "token": token, "expires_at": expires_at}


@app.post("/api/sign-url")
def api_sign_url(req: SignUrlReq):
    clean = "/" + req.path.strip().split("?")[0].lstrip("/")
    if not (clean.startswith("/download/") or clean.startswith("/api/live/file/")):
        raise HTTPException(status_code=400, detail="Ruta no firmable")
    if ".." in clean or "\\" in clean:
        raise HTTPException(status_code=400, detail="Ruta inválida")
    return {"url": sign_media_url(clean)}


@app.get("/api/ai-status")
def api_ai_status():
    return {
        "gemini": bool(GEMINI_API_KEY), "gemini_model": GEMINI_MODEL,
        "groq": bool(GROQ_API_KEY), "groq_whisper_model": GROQ_WHISPER_MODEL,
        "local": True,
        "whisper_model": WHISPER_MODEL, "whisper_device": WHISPER_DEVICE,
        "whisper_beam_size": WHISPER_BEAM_SIZE,
        "ffmpeg": bool(FFMPEG_BIN),
        "yt-dlp": bool(YTDLP_BIN) or _can_import_ytdlp(),
        "deno": bool(DENO_BIN),
        "cookies": bool(YT_COOKIES_FILE and Path(YT_COOKIES_FILE).is_file()),
        "cookies_b64": bool(YOUTUBE_COOKIES_B64),
        "proxy": bool(YOUTUBE_PROXY),
        "nvenc": USE_NVENC, "live_adaptive": LIVE_ADAPTIVE_CAPTURE,
        "max_height": MAX_HEIGHT, "ttl_hours": TTL_HOURS,
        "delete_source_after_render": DELETE_SOURCE_AFTER_RENDER,
        "transcribe_concurrency": TRANSCRIBE_CONCURRENCY,
        "render_concurrency": RENDER_CONCURRENCY,
        "auth_required": bool(APP_PASSWORD), "signed_urls": REQUIRE_SIGNED_URLS,
    }


@app.post("/api/generate")
def api_generate(req: GenerateReq):
    if not (FFMPEG_BIN and (YTDLP_BIN or _can_import_ytdlp())):
        raise HTTPException(status_code=503, detail="Faltan binarios (ffmpeg / yt-dlp)")
    job = new_job("clip", url=req.url, category=req.category,
                  min_duration=req.min_duration, max_duration=req.max_duration,
                  style=req.style, position=req.position, size=req.size,
                  color=req.color, highlight=req.highlight, bg=req.bg,
                  bg_opacity=req.bg_opacity, vertical_mode=req.vertical_mode)
    threading.Thread(target=run_generation_pipeline, args=(job["id"],), daemon=True).start()
    return {"job_id": job["id"]}


@app.get("/api/progress/{job_id}")
def api_progress(job_id: str):
    return _enrich_job_signed_urls(get_job(job_id))


@app.get("/api/history")
def api_history():
    with _JOBS_LOCK:
        items = []
        for f in (DATA_DIR / "jobs").glob("*.json"):
            try:
                j = json.loads(f.read_text(encoding="utf-8"))
                items.append({
                    "id": j["id"], "type": j.get("type"), "status": j.get("status"),
                    "url": j.get("url"), "message": j.get("message"),
                    "error": j.get("error"), "progress": j.get("progress"),
                    "created_at": j.get("created_at"), "updated_at": j.get("updated_at"),
                    "clips_count": len(j.get("clips") or []),
                })
            except Exception:
                continue
    items.sort(key=lambda x: x.get("created_at") or "", reverse=True)
    return items


@app.delete("/api/history/{job_id}")
def api_history_delete(job_id: str):
    with _JOBS_LOCK:
        _JOBS.pop(job_id, None)
    p = _job_path(job_id)
    if p.is_file(): p.unlink()
    out = OUTPUTS_DIR / job_id
    if out.is_dir(): shutil.rmtree(out, ignore_errors=True)
    live = LIVE_DIR / job_id
    if live.is_dir(): shutil.rmtree(live, ignore_errors=True)
    for f in (DATA_DIR / "analysis").glob(f"{job_id}__*"):
        try: f.unlink()
        except Exception: pass
    return {"ok": True}


# ---------- Descargas con Range y firma HMAC ----------
def _range_response(file_path, filename, content_type, range_header):
    if not file_path.is_file():
        raise HTTPException(status_code=404, detail="Archivo no encontrado")
    file_size = file_path.stat().st_size
    headers_common = {
        "Accept-Ranges": "bytes",
        "Content-Disposition": f'attachment; filename="{filename}"',
    }
    if range_header:
        m = re.match(r"bytes=(\d+)-(\d*)", range_header)
        if m:
            start = int(m.group(1))
            end = int(m.group(2)) if m.group(2) else file_size - 1
            start = max(0, min(start, file_size - 1))
            end = max(start, min(end, file_size - 1))
            length = end - start + 1
            def iter_chunk():
                with open(file_path, "rb") as f:
                    f.seek(start); remaining = length
                    while remaining > 0:
                        chunk = f.read(min(64 * 1024, remaining))
                        if not chunk: break
                        yield chunk; remaining -= len(chunk)
            return StreamingResponse(iter_chunk(), status_code=206, media_type=content_type,
                                     headers={**headers_common,
                                              "Content-Range": f"bytes {start}-{end}/{file_size}",
                                              "Content-Length": str(length)})
    return FileResponse(str(file_path), media_type=content_type, filename=filename, headers=headers_common)


@app.get("/download/clip/{job_id}/{filename}")
def download_clip(job_id: str, filename: str, request: Request,
                  exp: Optional[str] = Query(None), sig: Optional[str] = Query(None)):
    verify_signed_url(request.url.path, exp, sig)
    safe = safe_filename(filename)
    path = safe_join(OUTPUTS_DIR, job_id, "clips", safe)
    return _range_response(path, safe, "video/mp4", request.headers.get("range"))


@app.get("/download/srt/{job_id}/{filename}")
def download_srt(job_id: str, filename: str, request: Request,
                 exp: Optional[str] = Query(None), sig: Optional[str] = Query(None)):
    verify_signed_url(request.url.path, exp, sig)
    safe = safe_filename(filename)
    path = safe_join(OUTPUTS_DIR, job_id, "clips", safe)
    if not path.is_file():
        raise HTTPException(status_code=404, detail="Subtítulo no encontrado")
    return FileResponse(str(path), media_type="text/plain; charset=utf-8", filename=safe,
                        headers={"Content-Disposition": f'attachment; filename="{safe}"'})


@app.post("/api/render/{job_id}/{filename}")
def api_rerender(job_id: str, filename: str, req: RenderReq):
    safe = safe_filename(filename)
    job = get_job(job_id)
    clip = next((c for c in job.get("clips", []) if c.get("filename") == safe), None)
    if not clip:
        raise HTTPException(status_code=404, detail="Clip no encontrado")
    work_dir = safe_join(OUTPUTS_DIR, job_id)
    src = work_dir / "source.mp4"
    if not src.is_file():
        for cand in work_dir.glob("source.*"):
            if cand.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov", ".m4v"}:
                src = cand; break
    if not src.is_file():
        raise HTTPException(status_code=404, detail="No se puede re-renderizar: el video original ya no está disponible.")
    words = req.subtitles or clip.get("subtitles") or []
    if not words:
        cached_tr = _load_transcript_cache(work_dir / "transcript.json")
        if cached_tr and cached_tr.get("words"):
            words = build_srt_for_window(cached_tr["words"], float(clip["start"]), float(clip["end"]))
    prev = (job.get("status", "done"), job.get("progress", 100), job.get("message", ""))
    try:
        render_clip(src, float(clip["start"]), float(clip["end"]), words, job_id, safe,
                    req.style, req.position, int(req.size), req.color, req.highlight,
                    req.bg, float(req.bg_opacity), vertical_mode=req.vertical_mode)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Render falló: {e}")
    finally:
        update_job(job_id, status=prev[0], progress=prev[1], queue_position=0, message=prev[2])
    for c in job.get("clips", []):
        if c.get("filename") == safe:
            c["subtitles"] = words; break
    save_job(job)
    return {
        "ok": True, "filename": safe,
        "download_url": sign_media_url(f"/download/clip/{job_id}/{safe}"),
        "srt_url": sign_media_url(f"/download/srt/{job_id}/{Path(safe).stem}.srt"),
    }


def _resolve_clip_words_for_analysis(job_id, safe_clip_name, clip):
    words = clip.get("subtitles") or []
    if words: return words
    cached_tr = _load_transcript_cache(OUTPUTS_DIR / job_id / "transcript.json")
    if cached_tr and cached_tr.get("words"):
        return build_srt_for_window(cached_tr["words"], float(clip.get("start", 0.0)), float(clip.get("end", 0.0)))
    srt = OUTPUTS_DIR / job_id / "clips" / (Path(safe_clip_name).stem + ".srt")
    if srt.is_file():
        return _parse_srt(srt)
    return []


@app.get("/api/analyze/{job_id}/{filename}")
def api_analyze_clip(job_id: str, filename: str, force: bool = Query(False)):
    safe = safe_filename(filename)
    try: job = get_job(job_id)
    except HTTPException: return JSONResponse(_empty_analysis("job-not-found"))
    clip = next((c for c in job.get("clips", []) if c.get("filename") == safe), None)
    if not clip: return JSONResponse(_empty_analysis("clip-not-found"))
    try:
        words = _resolve_clip_words_for_analysis(job_id, safe, clip)
        result = analyze_clip(words, float(clip.get("duration") or 0),
                              clip.get("category") or "General", job_id, safe, force=force)
        return JSONResponse(result)
    except Exception as e:
        log.exception("analyze clip fallo")
        return JSONResponse(_empty_analysis("error") | {"error": str(e)[:200]})


@app.post("/api/analyze/{job_id}/{filename}")
def api_analyze_clip_post(job_id: str, filename: str, req: AnalyzeReq):
    safe = safe_filename(filename)
    try: job = get_job(job_id)
    except HTTPException: return JSONResponse(_empty_analysis("job-not-found"))
    clip = next((c for c in job.get("clips", []) if c.get("filename") == safe), None)
    if not clip: return JSONResponse(_empty_analysis("clip-not-found"))
    try:
        words = _resolve_clip_words_for_analysis(job_id, safe, clip)
        result = analyze_clip(words, float(clip.get("duration") or 0),
                              (req.category or clip.get("category") or "General"),
                              job_id, safe, force=req.force)
        return JSONResponse(result)
    except Exception as e:
        log.exception("analyze clip POST fallo")
        return JSONResponse(_empty_analysis("error") | {"error": str(e)[:200]})


def _parse_srt(path):
    out = []
    try: text = path.read_text(encoding="utf-8")
    except Exception: return out
    for b in re.split(r"\n\s*\n", text.strip()):
        lines = b.strip().splitlines()
        if len(lines) < 3: continue
        m = re.match(r"(\d+):(\d+):(\d+),(\d+)\s+-->\s+(\d+):(\d+):(\d+),(\d+)", lines[1])
        if not m: continue
        h1, m1, s1, ms1, h2, m2, s2, ms2 = map(int, m.groups())
        out.append({"start": h1*3600 + m1*60 + s1 + ms1/1000,
                    "end": h2*3600 + m2*60 + s2 + ms2/1000,
                    "word": " ".join(lines[2:])})
    return out


# ---------- Live capture ----------
@app.post("/api/live/start")
def api_live_start(req: LiveStartReq):
    if not FFMPEG_BIN:
        raise HTTPException(status_code=503, detail="ffmpeg no disponible")
    job = new_job("live", url=req.url, status="starting", progress=0, message="Resolviendo stream…")
    try:
        stream_url = _resolve_live_url(req.url)
    except Exception as e:
        update_job(job["id"], status="error", error=str(e), message=f"Error: {e}")
        raise HTTPException(status_code=400, detail=f"No se pudo resolver el stream: {e}")
    try:
        start_live_capture(job["id"], stream_url)
    except Exception as e:
        update_job(job["id"], status="error", error=str(e))
        raise HTTPException(status_code=500, detail=f"Error iniciando FFmpeg: {e}")
    update_job(job["id"], status="running", progress=50,
               message=(f"Captura adaptativa activa (cortes {int(LIVE_MIN_CLIP_SEC)}-{int(LIVE_MAX_CLIP_SEC)}s)"
                        if LIVE_ADAPTIVE_CAPTURE else f"Grabando en segmentos de {LIVE_SEGMENT_SECONDS}s"),
               segment_seconds=15 if LIVE_ADAPTIVE_CAPTURE else LIVE_SEGMENT_SECONDS)
    return {"job_id": job["id"]}


@app.get("/api/live/status/{job_id}")
def api_live_status(job_id: str):
    job = get_job(job_id)
    segments = list_live_segments(job_id) if job.get("type") == "live" else []
    return {**job, "segments": segments}


@app.get("/api/live/segments/{job_id}")
def api_live_segments(job_id: str):
    return list_live_segments(job_id)


@app.get("/api/live/file/{job_id}/{filename}")
def api_live_file(job_id: str, filename: str, request: Request,
                  exp: Optional[str] = Query(None), sig: Optional[str] = Query(None)):
    verify_signed_url(request.url.path, exp, sig)
    safe = safe_filename(filename)
    path = safe_join(LIVE_DIR, job_id, safe)
    return _range_response(path, safe, "video/mp4", request.headers.get("range"))


@app.post("/api/live/stop/{job_id}")
def api_live_stop(job_id: str):
    get_job(job_id)
    ok = stop_live_capture(job_id)
    update_job(job_id, status="done", message="Directo detenido", progress=100)
    return {"ok": ok}


@app.get("/api/live/analyze/{job_id}/{filename}")
def api_live_analyze(job_id: str, filename: str, force: bool = Query(False)):
    safe = safe_filename(filename)
    try: get_job(job_id)
    except HTTPException: return JSONResponse(_empty_analysis("job-not-found"))
    seg_path = safe_join(LIVE_DIR, job_id, safe)
    if not seg_path.is_file(): return JSONResponse(_empty_analysis("segment-not-found"))
    cache_key = f"live_{job_id}_{safe}"
    tr_cache = seg_path.with_suffix(".transcript.json")
    try:
        if not force:
            cache = _analysis_cache_path("live", cache_key)
            if cache.is_file(): return JSONResponse(json.loads(cache.read_text(encoding="utf-8")))
        tr = transcribe_media(seg_path, job_id=None, update=False, cache_path=tr_cache, use_cache=True)
        return JSONResponse(analyze_clip(tr["words"], tr["duration"] or ffprobe_duration(seg_path),
                                         "General", "live", cache_key, force=force))
    except Exception as e:
        log.exception("live analyze fallo")
        return JSONResponse(_empty_analysis("error") | {"error": str(e)[:200]})


@app.post("/api/live/analyze/{job_id}/{filename}")
def api_live_analyze_post(job_id: str, filename: str, req: AnalyzeReq):
    safe = safe_filename(filename)
    try: get_job(job_id)
    except HTTPException: return JSONResponse(_empty_analysis("job-not-found"))
    seg_path = safe_join(LIVE_DIR, job_id, safe)
    if not seg_path.is_file(): return JSONResponse(_empty_analysis("segment-not-found"))
    cache_key = f"live_{job_id}_{safe}"
    tr_cache = seg_path.with_suffix(".transcript.json")
    try:
        if not req.force:
            cache = _analysis_cache_path("live", cache_key)
            if cache.is_file(): return JSONResponse(json.loads(cache.read_text(encoding="utf-8")))
        tr = transcribe_media(seg_path, job_id=None, update=False, cache_path=tr_cache, use_cache=True)
        return JSONResponse(analyze_clip(tr["words"], tr["duration"] or ffprobe_duration(seg_path),
                                         (req.category or "General"), "live", cache_key, force=req.force))
    except Exception as e:
        log.exception("live analyze POST fallo")
        return JSONResponse(_empty_analysis("error") | {"error": str(e)[:200]})


# ---------- Cuentas ----------
def _accounts_path(): return DATA_DIR / "accounts.json"


def _load_accounts():
    p = _accounts_path()
    if not p.is_file(): return []
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception: return []


def _save_accounts(items):
    _accounts_path().write_text(json.dumps(items, ensure_ascii=False, indent=2), encoding="utf-8")


@app.get("/api/accounts")
def api_accounts_list(): return _load_accounts()


@app.post("/api/accounts")
def api_accounts_create(req: AccountReq):
    if req.platform not in {"tiktok", "facebook"}:
        raise HTTPException(status_code=400, detail="Plataforma no soportada")
    items = _load_accounts()
    acc = {"id": uuid.uuid4().hex[:10], "platform": req.platform,
           "name": req.name.strip()[:60], "handle": req.handle.strip()[:60],
           "created_at": datetime.now(timezone.utc).isoformat()}
    items.append(acc); _save_accounts(items)
    return acc


@app.delete("/api/accounts/{acc_id}")
def api_accounts_delete(acc_id: str):
    items = _load_accounts()
    new_items = [a for a in items if a.get("id") != acc_id]
    _save_accounts(new_items)
    return {"ok": True, "removed": len(items) - len(new_items)}


# ========== 21. STARTUP / SHUTDOWN ==========
@app.on_event("startup")
async def _on_startup():
    _print_startup_banner()
    _load_all_jobs()
    count = recover_interrupted_live_jobs()
    if count:
        log.info(f"{count} job(s) live marcados como 'interrupted'.")
    _STOP_CLEANUP_EVENT.clear()
    threading.Thread(target=_cleanup_worker, daemon=True, name="ttl-cleanup").start()
    log.info("Backend listo.")


@app.on_event("shutdown")
async def _on_shutdown():
    log.info("Cerrando: deteniendo procesos live y limpieza…")
    _STOP_CLEANUP_EVENT.set()
    for jid in list(_LIVE_PROCS.keys()):
        stop_live_capture(jid)


# ========== 22. ENTRYPOINT ==========
if __name__ == "__main__":
    import uvicorn
    uvicorn.run("main:app", host=HOST, port=PORT, reload=False)
