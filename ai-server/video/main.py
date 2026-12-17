import hmac
import logging
import os
import secrets
import sqlite3
import threading
import time
from contextlib import asynccontextmanager, contextmanager
from pathlib import Path
from typing import Any

import torch
from diffusers import WanPipeline
from diffusers.utils import export_to_video
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse
from pydantic import BaseModel, Field, field_validator

TOKEN = os.environ.get("OMNI_VIDEO_TOKEN", "")
MODEL_ID = os.environ.get("OMNI_VIDEO_MODEL", "Wan-AI/Wan2.1-T2V-1.3B-Diffusers")
VIDEO_DTYPE = os.environ.get("OMNI_VIDEO_DTYPE", "auto").lower()
if VIDEO_DTYPE not in {"auto", "bf16", "fp16"}:
    raise ValueError("OMNI_VIDEO_DTYPE must be auto, bf16, or fp16.")
DB_PATH = Path(os.environ.get("OMNI_VIDEO_DB", "/data/jobs.sqlite"))
OUTPUT_DIR = Path(os.environ.get("OMNI_VIDEO_OUTPUT", "/data/videos"))
MAX_PROMPT_CHARS = 4000
MAX_QUEUED_JOBS = int(os.environ.get("OMNI_VIDEO_MAX_QUEUED_JOBS", "20"))
JOB_RETENTION_SECONDS = int(os.environ.get("OMNI_VIDEO_JOB_RETENTION_SECONDS", str(7 * 24 * 60 * 60)))
CLEANUP_INTERVAL_SECONDS = 60 * 60
WIDTH, HEIGHT, FRAMES, FPS = 832, 480, 81, 16

_pipeline: WanPipeline | None = None
_pipeline_lock = threading.Lock()
_active_dtype: str | None = None
_gpu_name: str | None = None
_gpu_memory_bytes: int | None = None
_stop = threading.Event()
logger = logging.getLogger("omni.video")


class VideoRequest(BaseModel):
    prompt: str = Field(min_length=8, max_length=MAX_PROMPT_CHARS)
    seed: int | None = Field(default=None, ge=0, le=2**31 - 1)

    @field_validator("prompt")
    @classmethod
    def normalize_prompt(cls, value: str) -> str:
        value = value.strip()
        if len(value) < 8:
            raise ValueError("Prompt must contain at least 8 non-whitespace characters.")
        return value


@contextmanager
def db():
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA busy_timeout=30000")
    try:
        yield conn
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def initialize() -> None:
    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    with db() as conn:
        conn.execute("""
            CREATE TABLE IF NOT EXISTS video_jobs (
                id TEXT PRIMARY KEY,
                owner_id TEXT NOT NULL,
                prompt TEXT NOT NULL,
                seed INTEGER,
                status TEXT NOT NULL,
                progress INTEGER NOT NULL DEFAULT 0,
                output_path TEXT,
                error_code TEXT,
                idempotency_key TEXT,
                created_at INTEGER NOT NULL,
                updated_at INTEGER NOT NULL
            )
        """)
        # A process crash must not strand a job in running state.
        conn.execute(
            "UPDATE video_jobs SET status='queued', progress=0, updated_at=? WHERE status='running'",
            (int(time.time()),),
        )
        columns = {row["name"] for row in conn.execute("PRAGMA table_info(video_jobs)")}
        if "idempotency_key" not in columns:
            conn.execute("ALTER TABLE video_jobs ADD COLUMN idempotency_key TEXT")
        conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_video_jobs_owner_idempotency ON video_jobs(owner_id, idempotency_key) WHERE idempotency_key IS NOT NULL"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_video_jobs_queue ON video_jobs(status, created_at)"
        )
        conn.execute(
            "CREATE INDEX IF NOT EXISTS idx_video_jobs_retention ON video_jobs(status, updated_at)"
        )


def cleanup_expired_jobs() -> int:
    """Remove expired MP4s before deleting metadata; retain rows when file deletion fails."""
    cutoff = int(time.time()) - max(3600, JOB_RETENTION_SECONDS)
    output_root = OUTPUT_DIR.resolve()
    removed = 0
    with db() as conn:
        rows = conn.execute(
            """SELECT id, output_path FROM video_jobs
               WHERE status IN ('succeeded', 'failed') AND updated_at < ?""",
            (cutoff,),
        ).fetchall()
        for row in rows:
            raw_path = row["output_path"]
            if raw_path:
                candidate = Path(raw_path).resolve()
                if candidate.parent == output_root and candidate.suffix == ".mp4":
                    try:
                        candidate.unlink(missing_ok=True)
                    except OSError:
                        logger.exception("Could not delete expired video file for job %s", row["id"])
                        continue
            conn.execute("DELETE FROM video_jobs WHERE id=?", (row["id"],))
            removed += 1
    return removed


def select_video_dtype() -> tuple[Any, str]:
    """Choose a CUDA-supported inference dtype, with an explicit override."""
    supports_bf16 = bool(getattr(torch.cuda, "is_bf16_supported", lambda: False)())
    if VIDEO_DTYPE == "bf16":
        if not supports_bf16:
            raise RuntimeError("OMNI_VIDEO_DTYPE=bf16, but this GPU does not support bfloat16.")
        return torch.bfloat16, "bf16"
    if VIDEO_DTYPE == "fp16":
        return torch.float16, "fp16"
    if supports_bf16:
        return torch.bfloat16, "bf16"
    return torch.float16, "fp16"


def load_pipeline() -> WanPipeline:
    global _pipeline, _active_dtype, _gpu_name, _gpu_memory_bytes
    with _pipeline_lock:
        if _pipeline is None:
            if not torch.cuda.is_available():
                raise RuntimeError("CUDA GPU is required for video generation.")
            dtype, dtype_name = select_video_dtype()
            properties = torch.cuda.get_device_properties(0)
            _gpu_name = torch.cuda.get_device_name(0)
            _gpu_memory_bytes = int(properties.total_memory)
            logger.info(
                "Loading video model=%s gpu=%s vram_bytes=%s dtype=%s",
                MODEL_ID, _gpu_name, _gpu_memory_bytes, dtype_name,
            )
            _pipeline = WanPipeline.from_pretrained(
                MODEL_ID,
                torch_dtype=dtype,
                cache_dir="/models",
            )
            _pipeline.enable_model_cpu_offload()
            _active_dtype = dtype_name
            logger.info("Video model loaded and CPU offload enabled.")
        return _pipeline


def generate_video(prompt: str, seed: int, destination: Path, job_id: str) -> None:
    pipeline = load_pipeline()
    generator = torch.Generator(device="cpu").manual_seed(seed)

    def report_step(_pipeline, step: int, _timestep, callback_kwargs: dict):
        progress = min(95, 5 + int(((step + 1) / 30) * 90))
        update_job(job_id, "running", progress)
        return callback_kwargs

    result = pipeline(
        prompt=prompt,
        height=HEIGHT,
        width=WIDTH,
        num_frames=FRAMES,
        num_inference_steps=30,
        generator=generator,
        callback_on_step_end=report_step,
    )
    frames = result.frames[0]
    export_to_video(frames, str(destination), fps=FPS)
    if not destination.is_file() or destination.stat().st_size < 1024:
        raise RuntimeError("Video encoder did not produce a valid MP4.")


def claim_next() -> sqlite3.Row | None:
    with db() as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT id, prompt, seed FROM video_jobs WHERE status='queued' ORDER BY created_at LIMIT 1"
        ).fetchone()
        if row is None:
            conn.commit()
            return None
        now = int(time.time())
        changed = conn.execute(
            "UPDATE video_jobs SET status='running', progress=5, updated_at=? WHERE id=? AND status='queued'",
            (now, row["id"]),
        ).rowcount
        conn.commit()
        return row if changed == 1 else None


def update_job(job_id: str, status: str, progress: int, output_path: str | None = None,
               error_code: str | None = None) -> None:
    with db() as conn:
        conn.execute(
            """UPDATE video_jobs SET status=?, progress=?, output_path=?, error_code=?, updated_at=?
               WHERE id=?""",
            (status, progress, output_path, error_code, int(time.time()), job_id),
        )


def worker_loop() -> None:
    next_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS
    while not _stop.is_set():
        if time.monotonic() >= next_cleanup:
            try:
                removed = cleanup_expired_jobs()
                if removed:
                    logger.info("Expired video jobs cleaned: %s", removed)
            except Exception:
                # A cleanup failure must never stop GPU job processing.
                logger.exception("Video retention cleanup failed")
            next_cleanup = time.monotonic() + CLEANUP_INTERVAL_SECONDS

        try:
            job = claim_next()
        except Exception:
            # A transient SQLite failure must not permanently kill the worker.
            logger.exception("Could not claim the next video job")
            _stop.wait(5)
            continue

        if job is None:
            _stop.wait(2)
            continue

        target = OUTPUT_DIR / f"{job['id']}.mp4"
        try:
            generate_video(job["prompt"], job["seed"], target, job["id"])
        except Exception:
            # Keep internal diagnostics in server logs; return only a stable error code.
            logger.exception("Video generation failed for job %s", job["id"])
            try:
                target.unlink(missing_ok=True)
            except OSError:
                logger.exception("Could not remove incomplete video for job %s", job["id"])
            try:
                update_job(job["id"], "failed", 0, error_code="VIDEO_GENERATION_FAILED")
            except Exception:
                # Do not let a failed status write terminate the worker thread.
                logger.exception("Could not persist failure state for job %s", job["id"])
            continue

        try:
            update_job(job["id"], "succeeded", 100, str(target))
        except Exception:
            # Preserve the completed MP4. A later recovery can reconcile the running job.
            logger.exception("Could not persist success state for job %s", job["id"])
            _stop.wait(5)


def require_auth(authorization: str | None, user_id: str | None) -> str:
    if not TOKEN:
        raise HTTPException(status_code=503, detail="Video service is not configured.")
    if not authorization or not hmac.compare_digest(authorization, f"Bearer {TOKEN}"):
        raise HTTPException(status_code=401, detail="Unauthorized.")
    if not user_id or len(user_id) > 160 or any(ord(c) < 33 or ord(c) > 126 for c in user_id):
        raise HTTPException(status_code=400, detail="A valid authenticated user ID is required.")
    return user_id


def get_owned_job(job_id: str, owner_id: str) -> sqlite3.Row:
    with db() as conn:
        row = conn.execute(
            "SELECT id, status, progress, error_code, created_at, updated_at FROM video_jobs WHERE id=? AND owner_id=?",
            (job_id, owner_id),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Video job not found.")
    return row


@asynccontextmanager
async def lifespan(_: FastAPI):
    initialize()
    # Do not report ready until model weights are loaded and CUDA initialization succeeds.
    load_pipeline()
    _stop.clear()
    thread = threading.Thread(target=worker_loop, name="omni-video-worker", daemon=True)
    thread.start()
    try:
        yield
    finally:
        _stop.set()
        thread.join(timeout=5)


app = FastAPI(title="OMNI Video Engine", docs_url=None, redoc_url=None, openapi_url=None,
              lifespan=lifespan)


@app.get("/health")
async def health() -> JSONResponse:
    ready = bool(TOKEN and torch.cuda.is_available() and _pipeline is not None)
    if not ready:
        return JSONResponse(
            {"status": "not_ready", "service": "omni-video",
             "reason": "MODEL_GPU_OR_TOKEN_UNAVAILABLE"},
            status_code=503,
        )
    return JSONResponse(
        {"status": "ready", "service": "omni-video", "model": MODEL_ID,
         "device": "cuda", "gpu": _gpu_name, "gpu_memory_bytes": _gpu_memory_bytes,
         "dtype": _active_dtype, "resolution": "832x480", "duration_seconds": 5},
        headers={"Cache-Control": "no-store"},
    )


@app.post("/v1/videos", status_code=202)
async def create_video(
    payload: VideoRequest,
    authorization: str | None = Header(default=None),
    x_omni_user_id: str | None = Header(default=None),
    idempotency_key: str | None = Header(default=None),
) -> JSONResponse:
    owner = require_auth(authorization, x_omni_user_id)
    if not TOKEN:
        raise HTTPException(status_code=503, detail="Video service is not configured.")
    if idempotency_key is not None and (
        not idempotency_key or len(idempotency_key) > 128
        or any(ord(c) < 33 or ord(c) > 126 for c in idempotency_key)
    ):
        raise HTTPException(status_code=400, detail="Invalid Idempotency-Key.")
    job_id = secrets.token_urlsafe(24)
    now = int(time.time())
    seed = payload.seed if payload.seed is not None else secrets.randbelow(2**31)
    with db() as conn:
        # Serialize deduplication and capacity checks across concurrent submissions.
        conn.execute("BEGIN IMMEDIATE")
        if idempotency_key:
            existing = conn.execute(
                "SELECT id, status, progress, prompt, seed FROM video_jobs WHERE owner_id=? AND idempotency_key=?",
                (owner, idempotency_key),
            ).fetchone()
            if existing:
                if existing["prompt"] != payload.prompt.strip() or (
                    payload.seed is not None and existing["seed"] != payload.seed
                ):
                    raise HTTPException(status_code=409, detail="Idempotency key was already used for a different video request.")
                return JSONResponse(
                    {"id": existing["id"], "status": existing["status"],
                     "progress": existing["progress"],
                     "status_url": f"/v1/videos/{existing['id']}"},
                    status_code=202, headers={"Cache-Control": "no-store"},
                )
        queued = conn.execute(
            "SELECT COUNT(*) FROM video_jobs WHERE status='queued'"
        ).fetchone()[0]
        if queued >= MAX_QUEUED_JOBS:
            raise HTTPException(
                status_code=429,
                detail="The video queue is full. Please retry when a generation slot is available.",
                headers={"Retry-After": "60"},
            )
        conn.execute(
            """INSERT INTO video_jobs
               (id, owner_id, prompt, seed, status, progress, idempotency_key, created_at, updated_at)
               VALUES (?, ?, ?, ?, 'queued', 0, ?, ?, ?)""",
            (job_id, owner, payload.prompt.strip(), seed, idempotency_key, now, now),
        )
    return JSONResponse({"id": job_id, "status": "queued", "progress": 0,
                         "status_url": f"/v1/videos/{job_id}"},
                        status_code=202, headers={"Cache-Control": "no-store"})


@app.get("/v1/videos/{job_id}")
async def video_status(
    job_id: str,
    authorization: str | None = Header(default=None),
    x_omni_user_id: str | None = Header(default=None),
) -> JSONResponse:
    owner = require_auth(authorization, x_omni_user_id)
    row = get_owned_job(job_id, owner)
    body: dict[str, Any] = dict(row)
    if body["status"] == "succeeded":
        body["content_url"] = f"/v1/videos/{job_id}/content"
    return JSONResponse(body, headers={"Cache-Control": "no-store"})


@app.get("/v1/videos/{job_id}/content")
async def video_content(
    job_id: str,
    authorization: str | None = Header(default=None),
    x_omni_user_id: str | None = Header(default=None),
) -> FileResponse:
    owner = require_auth(authorization, x_omni_user_id)
    with db() as conn:
        row = conn.execute(
            "SELECT status, output_path FROM video_jobs WHERE id=? AND owner_id=?",
            (job_id, owner),
        ).fetchone()
    if row is None:
        raise HTTPException(status_code=404, detail="Video job not found.")
    if row["status"] != "succeeded" or not row["output_path"]:
        raise HTTPException(status_code=409, detail="Video is not ready.")
    path = Path(row["output_path"]).resolve()
    if path.parent != OUTPUT_DIR.resolve() or not path.is_file():
        raise HTTPException(status_code=404, detail="Video file not found.")
    return FileResponse(path, media_type="video/mp4", filename=f"omni-{job_id}.mp4",
                        headers={"Cache-Control": "private, no-store"})


@app.middleware("http")
async def no_store(request: Request, call_next):
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    return response
