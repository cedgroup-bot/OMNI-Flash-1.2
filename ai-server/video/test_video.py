import asyncio
import importlib
import os
import sys
import tempfile
import types
import unittest
from unittest.mock import patch
from pathlib import Path

import httpx

# The API tests deliberately avoid importing CUDA/PyTorch or downloading model weights.
torch_stub = types.ModuleType("torch")
torch_stub.cuda = types.SimpleNamespace(is_available=lambda: False, is_bf16_supported=lambda: False)
torch_stub.bfloat16 = "bf16-dtype"
torch_stub.float16 = "fp16-dtype"
diffusers_stub = types.ModuleType("diffusers")
diffusers_stub.WanPipeline = object
diffusers_utils_stub = types.ModuleType("diffusers.utils")
diffusers_utils_stub.export_to_video = lambda *args, **kwargs: None
sys.modules.setdefault("torch", torch_stub)
sys.modules.setdefault("diffusers", diffusers_stub)
sys.modules.setdefault("diffusers.utils", diffusers_utils_stub)

os.environ["OMNI_VIDEO_TOKEN"] = "video-test-secret"
sys.path.insert(0, str(Path(__file__).resolve().parent))
video = importlib.import_module("main")


class VideoApiRegressionTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory()
        root = Path(self.temp.name)
        video.DB_PATH = root / "jobs.sqlite"
        video.OUTPUT_DIR = root / "videos"
        video.MAX_QUEUED_JOBS = 3
        video.JOB_RETENTION_SECONDS = 3600
        video.initialize()
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=video.app),
            base_url="http://video.test",
        )

    async def asyncTearDown(self):
        await self.client.aclose()
        self.temp.cleanup()

    def headers(self, owner="owner-a", token="video-test-secret"):
        return {
            "Authorization": f"Bearer {token}",
            "X-OMNI-User-ID": owner,
        }

    async def submit(self, owner="owner-a", prompt="A cinematic ocean at sunrise", token="video-test-secret"):
        return await self.client.post(
            "/v1/videos",
            headers=self.headers(owner, token),
            json={"prompt": prompt, "seed": 42},
        )

    async def test_health_requires_loaded_model_not_just_cuda(self):
        original_cuda = video.torch.cuda
        original_pipeline = video._pipeline
        try:
            video.torch.cuda = types.SimpleNamespace(is_available=lambda: True)
            video._pipeline = None
            not_ready = await self.client.get("/health")
            self.assertEqual(not_ready.status_code, 503)
            video._pipeline = object()
            video._gpu_name = "Test GPU"
            video._gpu_memory_bytes = 16 * 1024**3
            video._active_dtype = "fp16"
            ready = await self.client.get("/health")
            self.assertEqual(ready.status_code, 200)
            self.assertEqual(ready.json()["gpu"], "Test GPU")
            self.assertEqual(ready.json()["dtype"], "fp16")
        finally:
            video.torch.cuda = original_cuda
            video._pipeline = original_pipeline

    async def test_auto_dtype_falls_back_to_fp16_without_bf16_support(self):
        original_cuda = video.torch.cuda
        original_dtype = video.VIDEO_DTYPE
        try:
            video.torch.cuda = types.SimpleNamespace(
                is_available=lambda: True, is_bf16_supported=lambda: False
            )
            video.VIDEO_DTYPE = "auto"
            dtype, name = video.select_video_dtype()
            self.assertEqual((dtype, name), (video.torch.float16, "fp16"))
            video.VIDEO_DTYPE = "bf16"
            with self.assertRaises(RuntimeError):
                video.select_video_dtype()
        finally:
            video.torch.cuda = original_cuda
            video.VIDEO_DTYPE = original_dtype

    async def test_auto_dtype_prefers_bf16_when_supported(self):
        original_cuda = video.torch.cuda
        original_dtype = video.VIDEO_DTYPE
        try:
            video.torch.cuda = types.SimpleNamespace(
                is_available=lambda: True, is_bf16_supported=lambda: True
            )
            video.VIDEO_DTYPE = "auto"
            dtype, name = video.select_video_dtype()
            self.assertEqual((dtype, name), (video.torch.bfloat16, "bf16"))
        finally:
            video.torch.cuda = original_cuda
            video.VIDEO_DTYPE = original_dtype

    async def test_rejects_missing_and_invalid_credentials(self):
        missing = await self.client.post(
            "/v1/videos", json={"prompt": "A cinematic ocean at sunrise"}
        )
        invalid = await self.submit(token="wrong-token")
        self.assertEqual(missing.status_code, 401)
        self.assertEqual(invalid.status_code, 401)

    async def test_video_submission_is_idempotent_per_owner(self):
        headers = self.headers()
        headers["Idempotency-Key"] = "flow-execution-1-video-node"
        first = await self.client.post(
            "/v1/videos", headers=headers,
            json={"prompt": "A cinematic ocean at sunrise", "seed": 42},
        )
        second = await self.client.post(
            "/v1/videos", headers=headers,
            json={"prompt": "A cinematic ocean at sunrise", "seed": 42},
        )
        self.assertEqual(first.status_code, 202)
        self.assertEqual(second.status_code, 202)
        self.assertEqual(first.json()["id"], second.json()["id"])
        conflict = await self.client.post(
            "/v1/videos", headers=headers,
            json={"prompt": "A different cinematic mountain scene", "seed": 42},
        )
        self.assertEqual(conflict.status_code, 409)

    async def test_video_idempotency_keys_are_scoped_to_owner(self):
        headers_a = self.headers("owner-a")
        headers_b = self.headers("owner-b")
        headers_a["Idempotency-Key"] = "same-key"
        headers_b["Idempotency-Key"] = "same-key"
        first = await self.client.post(
            "/v1/videos", headers=headers_a,
            json={"prompt": "A cinematic ocean at sunrise", "seed": 42},
        )
        second = await self.client.post(
            "/v1/videos", headers=headers_b,
            json={"prompt": "A cinematic ocean at sunrise", "seed": 42},
        )
        self.assertNotEqual(first.json()["id"], second.json()["id"])

    async def test_accepts_valid_request_and_persists_seed(self):
        response = await self.submit()
        self.assertEqual(response.status_code, 202)
        body = response.json()
        self.assertEqual(body["status"], "queued")
        with video.db() as conn:
            row = conn.execute(
                "SELECT owner_id, seed, status FROM video_jobs WHERE id=?",
                (body["id"],),
            ).fetchone()
        self.assertEqual((row["owner_id"], row["seed"], row["status"]),
                         ("owner-a", 42, "queued"))

    async def test_queue_capacity_is_enforced_under_concurrency(self):
        responses = await asyncio.gather(
            *(self.submit(owner=f"owner-{i}") for i in range(12))
        )
        codes = [response.status_code for response in responses]
        self.assertEqual(codes.count(202), video.MAX_QUEUED_JOBS)
        self.assertEqual(codes.count(429), 12 - video.MAX_QUEUED_JOBS)
        self.assertTrue(all(
            response.headers.get("Retry-After") == "60"
            for response in responses if response.status_code == 429
        ))

    async def test_jobs_are_not_visible_to_another_owner(self):
        created = await self.submit(owner="owner-a")
        job_id = created.json()["id"]
        hidden = await self.client.get(
            f"/v1/videos/{job_id}", headers=self.headers("owner-b")
        )
        self.assertEqual(hidden.status_code, 404)

    async def test_content_is_not_available_before_success(self):
        created = await self.submit()
        response = await self.client.get(
            f"/v1/videos/{created.json()['id']}/content",
            headers=self.headers(),
        )
        self.assertEqual(response.status_code, 409)

    async def test_rejects_whitespace_only_prompt(self):
        response = await self.submit(prompt="        ")
        self.assertEqual(response.status_code, 422)

    async def test_startup_recovers_interrupted_running_jobs(self):
        with video.db() as conn:
            conn.execute(
                """INSERT INTO video_jobs
                   (id, owner_id, prompt, seed, status, progress, created_at, updated_at)
                   VALUES ('interrupted', 'owner-a', 'A test video prompt', 7, 'running', 48, 1, 1)"""
            )
        video.initialize()
        with video.db() as conn:
            row = conn.execute(
                "SELECT status, progress FROM video_jobs WHERE id='interrupted'"
            ).fetchone()
        self.assertEqual((row["status"], row["progress"]), ("queued", 0))

    async def test_successful_mp4_is_delivered_only_to_its_owner(self):
        created = await self.submit()
        job_id = created.json()["id"]
        video.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        output = video.OUTPUT_DIR / f"{job_id}.mp4"
        output.write_bytes(b"fake-mp4-content")
        with video.db() as conn:
            conn.execute(
                "UPDATE video_jobs SET status='succeeded', progress=100, output_path=? WHERE id=?",
                (str(output), job_id),
            )
        denied = await self.client.get(
            f"/v1/videos/{job_id}/content", headers=self.headers("owner-b")
        )
        allowed = await self.client.get(
            f"/v1/videos/{job_id}/content", headers=self.headers("owner-a")
        )
        self.assertEqual(denied.status_code, 404)
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.content, b"fake-mp4-content")

    async def test_cleanup_retains_job_when_mp4_deletion_fails(self):
        from unittest.mock import patch

        video.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        output = video.OUTPUT_DIR / "locked.mp4"
        output.write_bytes(b"keep-this-file")
        with video.db() as conn:
            conn.execute(
                """INSERT INTO video_jobs
                   (id, owner_id, prompt, seed, status, progress, output_path,
                    created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'succeeded', 100, ?, ?, ?)""",
                ("locked-job", "owner-a", "A locked video", 1,
                 str(output), 1, 1),
            )
        with patch.object(Path, "unlink", side_effect=PermissionError("locked")):
            removed = video.cleanup_expired_jobs()
        self.assertEqual(removed, 0)
        self.assertTrue(output.exists())
        with video.db() as conn:
            row = conn.execute(
                "SELECT id FROM video_jobs WHERE id='locked-job'"
            ).fetchone()
        self.assertIsNotNone(row)

    async def test_cleanup_never_unlinks_file_outside_video_directory(self):
        outside = Path(self.temp.name) / "outside.mp4"
        outside.write_bytes(b"outside")
        with video.db() as conn:
            conn.execute(
                """INSERT INTO video_jobs
                   (id, owner_id, prompt, seed, status, progress, output_path,
                    created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'succeeded', 100, ?, ?, ?)""",
                ("outside-job", "owner-a", "An outside video", 1,
                 str(outside), 1, 1),
            )
        removed = video.cleanup_expired_jobs()
        self.assertEqual(removed, 1)
        self.assertTrue(outside.exists())
        with video.db() as conn:
            row = conn.execute(
                "SELECT id FROM video_jobs WHERE id='outside-job'"
            ).fetchone()
        self.assertIsNone(row)

    async def test_expired_terminal_job_and_mp4_are_removed(self):
        video.OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
        output = video.OUTPUT_DIR / "expired.mp4"
        output.write_bytes(b"test-video")
        old = 1
        with video.db() as conn:
            conn.execute(
                """INSERT INTO video_jobs
                   (id, owner_id, prompt, seed, status, progress, output_path,
                    created_at, updated_at)
                   VALUES (?, ?, ?, ?, 'succeeded', 100, ?, ?, ?)""",
                ("expired-job", "owner-a", "A test video", 1,
                 str(output), old, old),
            )
        removed = video.cleanup_expired_jobs()
        self.assertEqual(removed, 1)
        self.assertFalse(output.exists())
        with video.db() as conn:
            row = conn.execute(
                "SELECT id FROM video_jobs WHERE id='expired-job'"
            ).fetchone()
        self.assertIsNone(row)


    async def test_media_inspection_is_owner_scoped(self):
        created = await self.submit(owner="owner-a")
        job_id = created.json()["id"]
        source = video.OUTPUT_DIR / f"{job_id}.mp4"
        source.write_bytes(b"fake-video-content" * 100)
        with video.db() as conn:
            conn.execute(
                "UPDATE video_jobs SET status='succeeded', output_path=? WHERE id=?",
                (str(source), job_id),
            )
        metadata = {"has_video": True, "duration_seconds": 5.0, "video": {"codec": "h264"}}
        with patch.object(video, "inspect_media", return_value=metadata):
            allowed = await self.client.post(
                "/v1/media/inspect", headers=self.headers(),
                json={"video_job_id": job_id},
            )
            denied = await self.client.post(
                "/v1/media/inspect", headers=self.headers("owner-b"),
                json={"video_job_id": job_id},
            )
        self.assertEqual(allowed.status_code, 200)
        self.assertEqual(allowed.json()["metadata"], metadata)
        self.assertEqual(denied.status_code, 404)

    async def test_audio_asset_upload_persists_owner_scoped_file(self):
        wav = b"RIFF" + (36).to_bytes(4, "little") + b"WAVE" + b"fmt " + b"\x00" * 40
        with patch.object(video, "inspect_media", return_value={"has_audio": True, "duration_seconds": 2.0}):
            response = await self.client.post(
                "/v1/media/assets",
                headers={**self.headers(), "Content-Type": "audio/wav", "X-OMNI-Asset-Name": "narration.wav"},
                content=wav,
            )
        self.assertEqual(response.status_code, 201)
        asset_id = response.json()["id"]
        with video.db() as conn:
            row = conn.execute(
                "SELECT owner_id, filename, media_type, size_bytes FROM media_assets WHERE id=?",
                (asset_id,),
            ).fetchone()
        self.assertEqual(row["owner_id"], "owner-a")
        self.assertEqual(row["filename"], "narration.wav")
        self.assertEqual(row["size_bytes"], len(wav))

    async def test_audio_upload_rejects_mismatched_file_signature(self):
        response = await self.client.post(
            "/v1/media/assets",
            headers={**self.headers(), "Content-Type": "audio/wav"},
            content=b"not-a-wave-file" * 4,
        )
        self.assertEqual(response.status_code, 400)

    async def test_mp4_assembly_persists_output_and_enforces_owner(self):
        created = await self.submit(owner="owner-a")
        job_id = created.json()["id"]
        source = video.OUTPUT_DIR / f"{job_id}.mp4"
        source.write_bytes(b"fake-video-content" * 100)
        with video.db() as conn:
            conn.execute(
                "UPDATE video_jobs SET status='succeeded', output_path=? WHERE id=?",
                (str(source), job_id),
            )

        def fake_assemble(scenes, output_path, audio_path=None, **kwargs):
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_path.write_bytes(b"assembled-mp4-content" * 100)
            return {
                "id": output_path.stem, "filename": output_path.name,
                "path": str(output_path), "duration_seconds": 9.5,
                "size_bytes": output_path.stat().st_size,
                "video": {"codec": "h264", "width": 1280, "height": 720},
                "audio": None, "scene_count": len(scenes),
                "transition": kwargs["transition"],
                "transition_seconds": kwargs["transition_seconds"],
                "validated": True,
            }

        with patch.object(video, "assemble_mp4", side_effect=fake_assemble) as assemble:
            response = await self.client.post(
                "/v1/media/assemble", headers=self.headers(),
                json={"scenes": [{"video_job_id": job_id}], "transition": "dissolve",
                      "transition_seconds": 0.75},
            )
        self.assertEqual(response.status_code, 201)
        output = response.json()["output"]
        self.assertTrue(output["validated"])
        self.assertEqual(output["scene_count"], 1)
        self.assertEqual(assemble.call_args.kwargs["transition"], "dissolve")
        with video.db() as conn:
            stored = conn.execute(
                "SELECT owner_id FROM media_outputs WHERE id=?",
                (output["id"],),
            ).fetchone()
        self.assertEqual(stored["owner_id"], "owner-a")
        denied = await self.client.get(
            f"/v1/media/outputs/{output['id']}/content",
            headers=self.headers("owner-b"),
        )
        allowed = await self.client.get(
            f"/v1/media/outputs/{output['id']}/content",
            headers=self.headers("owner-a"),
        )
        self.assertEqual(denied.status_code, 404)
        self.assertEqual(allowed.status_code, 200)
        self.assertIn(b"assembled-mp4-content", allowed.content)

    async def test_media_assembly_retries_reuse_idempotent_output(self):
        created = await self.submit(owner="owner-a")
        job_id = created.json()["id"]
        source = video.OUTPUT_DIR / f"{job_id}.mp4"
        source.write_bytes(b"fake-video-content" * 100)
        with video.db() as conn:
            conn.execute(
                "UPDATE video_jobs SET status='succeeded', output_path=? WHERE id=?",
                (str(source), job_id),
            )
        calls = []

        def fake_assemble(scenes, output_path, audio_path=None, **kwargs):
            calls.append(1)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_path.write_bytes(b"assembled-mp4-content" * 100)
            return {
                "id": output_path.stem, "filename": output_path.name,
                "path": str(output_path), "duration_seconds": 5.0,
                "size_bytes": output_path.stat().st_size,
                "video": {"codec": "h264", "width": 1280, "height": 720},
                "audio": None, "scene_count": 1, "transition": "fade",
                "transition_seconds": 0.5, "validated": True,
            }

        payload = {
            "scenes": [{"video_job_id": job_id}],
            "idempotency_key": "execution-1:assemble",
        }
        with patch.object(video, "assemble_mp4", side_effect=fake_assemble):
            first = await self.client.post("/v1/media/assemble", headers=self.headers(), json=payload)
            second = await self.client.post("/v1/media/assemble", headers=self.headers(), json=payload)
        self.assertEqual(first.status_code, 201)
        self.assertEqual(second.status_code, 200)
        self.assertEqual(first.json()["output"]["id"], second.json()["output"]["id"])
        self.assertNotIn("path", first.json()["output"])
        self.assertEqual(len(calls), 1)

if __name__ == "__main__":
    unittest.main()
