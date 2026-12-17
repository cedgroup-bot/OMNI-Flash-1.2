"""FFmpeg-backed OMNI media assembly primitives.

All input paths must be resolved by the authenticated API layer and constrained to
OMNI's media storage root before they reach this module.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import subprocess
import uuid
from pathlib import Path
from typing import Any

FFMPEG = os.environ.get("OMNI_FFMPEG", "ffmpeg")
FFPROBE = os.environ.get("OMNI_FFPROBE", "ffprobe")
ALLOWED_TRANSITIONS = {"fade", "dissolve", "wipeleft", "wiperight", "slideleft", "slideright"}
MAX_SCENES = 20
MAX_TRANSITION_SECONDS = 3.0


class MediaError(RuntimeError):
    pass


def _run(args: list[str], timeout: int = 1800) -> subprocess.CompletedProcess[str]:
    try:
        result = subprocess.run(args, check=False, capture_output=True, text=True, timeout=timeout)
    except FileNotFoundError as exc:
        raise MediaError("FFmpeg tools are not installed on this OMNI media host.") from exc
    except subprocess.TimeoutExpired as exc:
        raise MediaError("Media processing exceeded its execution time limit.") from exc
    if result.returncode:
        detail = (result.stderr or "Unknown media processing error.")[-1600:]
        raise MediaError(detail)
    return result


def inspect_media(path: Path) -> dict[str, Any]:
    if not path.is_file() or path.stat().st_size < 32:
        raise MediaError("Media file is missing or empty.")
    result = _run([
        FFPROBE, "-v", "error", "-show_entries",
        "format=filename,format_name,duration,size,bit_rate:stream=index,codec_type,codec_name,width,height,r_frame_rate,avg_frame_rate,sample_rate,channels",
        "-of", "json", str(path),
    ], timeout=60)
    try:
        data = json.loads(result.stdout)
    except json.JSONDecodeError as exc:
        raise MediaError("FFprobe returned invalid metadata.") from exc
    streams = data.get("streams")
    fmt = data.get("format")
    if not isinstance(streams, list) or not isinstance(fmt, dict):
        raise MediaError("Media metadata is incomplete.")
    try:
        duration = float(fmt.get("duration") or 0)
    except (TypeError, ValueError) as exc:
        raise MediaError("Media duration is invalid.") from exc
    if not math.isfinite(duration) or duration <= 0:
        raise MediaError("Media duration is invalid.")
    video = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio = next((s for s in streams if s.get("codec_type") == "audio"), None)
    return {
        "filename": path.name,
        "format": fmt.get("format_name"),
        "duration_seconds": round(duration, 3),
        "size_bytes": path.stat().st_size,
        "bit_rate": int(fmt.get("bit_rate") or 0),
        "video": ({
            "codec": video.get("codec_name"),
            "width": int(video.get("width") or 0),
            "height": int(video.get("height") or 0),
            "frame_rate": video.get("avg_frame_rate") or video.get("r_frame_rate"),
        } if video else None),
        "audio": ({
            "codec": audio.get("codec_name"),
            "sample_rate": int(audio.get("sample_rate") or 0),
            "channels": int(audio.get("channels") or 0),
        } if audio else None),
        "has_video": video is not None,
        "has_audio": audio is not None,
    }


def _seconds(value: Any, label: str, minimum: float, maximum: float) -> float:
    if isinstance(value, bool):
        raise MediaError(f"{label} must be a number.")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise MediaError(f"{label} must be a number.")
    if not math.isfinite(number) or not minimum <= number <= maximum:
        raise MediaError(f"{label} must be between {minimum} and {maximum} seconds.")
    return number


def assemble_mp4(
    scenes: list[dict[str, Any]],
    output_path: Path,
    audio_path: Path | None = None,
    *,
    width: int = 1280,
    height: int = 720,
    fps: int = 30,
    transition: str = "fade",
    transition_seconds: float = 0.5,
) -> dict[str, Any]:
    if not isinstance(scenes, list) or not 1 <= len(scenes) <= MAX_SCENES:
        raise MediaError(f"Provide between 1 and {MAX_SCENES} scenes.")
    if transition not in ALLOWED_TRANSITIONS:
        raise MediaError("Unsupported scene transition.")
    transition_seconds = _seconds(transition_seconds, "Transition duration", 0, MAX_TRANSITION_SECONDS)
    if (any(isinstance(value, bool) or not isinstance(value, int) for value in (width, height, fps))
            or width < 320 or width > 1920 or height < 240 or height > 1080
            or fps not in {24, 25, 30, 50, 60}):
        raise MediaError("Unsupported output dimensions or frame rate.")

    normalized: list[tuple[Path, float]] = []
    for index, scene in enumerate(scenes):
        if not isinstance(scene, dict) or not isinstance(scene.get("path"), (str, Path)):
            raise MediaError(f"Scene {index + 1} is missing its media path.")
        source = Path(scene["path"]).resolve()
        meta = inspect_media(source)
        if not meta["has_video"]:
            raise MediaError(f"Scene {index + 1} does not contain a video stream.")
        requested = scene.get("duration_seconds")
        duration = meta["duration_seconds"] if requested is None else _seconds(
            requested, f"Scene {index + 1} duration", 0.25, meta["duration_seconds"]
        )
        normalized.append((source, duration))

    if transition_seconds and len(normalized) > 1:
        if any(duration <= transition_seconds for _, duration in normalized):
            raise MediaError("Each scene must be longer than the transition duration.")
    total_duration = sum(duration for _, duration in normalized) - transition_seconds * max(0, len(normalized) - 1)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    temporary = output_path.with_name(output_path.stem + ".partial.mp4")
    temporary.unlink(missing_ok=True)

    args = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y"]
    for source, _ in normalized:
        args += ["-i", str(source)]
    audio_index = None
    if audio_path is not None:
        audio_path = audio_path.resolve()
        if not audio_path.is_file():
            raise MediaError("Narration or music asset was not found.")
        audio_meta = inspect_media(audio_path)
        if not audio_meta["has_audio"]:
            raise MediaError("The selected narration or music asset has no audio stream.")
        audio_index = len(normalized)
        args += ["-i", str(audio_path)]

    filters: list[str] = []
    for index, (_, duration) in enumerate(normalized):
        filters.append(
            f"[{index}:v:0]trim=duration={duration:.6f},setpts=PTS-STARTPTS,"
            f"scale={width}:{height}:force_original_aspect_ratio=decrease,"
            f"pad={width}:{height}:(ow-iw)/2:(oh-ih)/2,"
            f"setsar=1,fps={fps},format=yuv420p,settb=AVTB[v{index}]"
        )
    current = "v0"
    elapsed = normalized[0][1]
    for index in range(1, len(normalized)):
        out = f"vx{index}"
        offset = elapsed - transition_seconds * index
        if transition_seconds > 0:
            filters.append(
                f"[{current}][v{index}]xfade=transition={transition}:"
                f"duration={transition_seconds:.6f}:offset={offset:.6f}[{out}]"
            )
        else:
            filters.append(f"[{current}][v{index}]concat=n=2:v=1:a=0[{out}]")
        current = out
        elapsed += normalized[index][1]
    filters.append(f"[{current}]format=yuv420p[vout]")
    if audio_index is not None:
        filters.append(
            f"[{audio_index}:a:0]aresample=48000,atrim=duration={total_duration:.6f},"
            f"asetpts=PTS-STARTPTS,afade=t=out:st={max(0,total_duration-1.0):.6f}:d=1.0[aout]"
        )
    args += ["-filter_complex", ";".join(filters), "-map", "[vout]"]
    if audio_index is not None:
        args += ["-map", "[aout]", "-c:a", "aac", "-b:a", "192k"]
    else:
        args += ["-an"]
    args += [
        "-c:v", "libx264", "-preset", "medium", "-crf", "20",
        "-movflags", "+faststart", "-t", f"{total_duration:.6f}",
        "-f", "mp4", str(temporary),
    ]
    try:
        _run(args)
        if not temporary.is_file() or temporary.stat().st_size < 1024:
            raise MediaError("FFmpeg did not produce a complete MP4 file.")
        result = inspect_media(temporary)
        if not result["has_video"] or result["duration_seconds"] < 0.25:
            raise MediaError("The assembled MP4 failed final video validation.")
        if audio_index is not None and not result["has_audio"]:
            raise MediaError("The assembled MP4 is missing its requested audio track.")
        os.replace(temporary, output_path)
        digest = hashlib.sha256()
        with output_path.open("rb") as media_file:
            for chunk in iter(lambda: media_file.read(1024 * 1024), b""):
                digest.update(chunk)
        return {
            "id": output_path.stem,
            "filename": output_path.name,
            "path": str(output_path),
            "duration_seconds": result["duration_seconds"],
            "size_bytes": result["size_bytes"],
            "sha256": digest.hexdigest(),
            "video": result["video"],
            "audio": result["audio"],
            "scene_count": len(normalized),
            "transition": transition,
            "transition_seconds": transition_seconds,
            "validated": True,
        }
    finally:
        temporary.unlink(missing_ok=True)


def new_output_path(directory: Path) -> Path:
    return directory / f"{uuid.uuid4().hex}.mp4"
