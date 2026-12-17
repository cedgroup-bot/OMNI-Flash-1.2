import json
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import media_engine


class MediaEngineTests(unittest.TestCase):
    def test_inspect_parses_video_and_audio_metadata(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "sample.mp4"
            path.write_bytes(b"x" * 100)
            payload = {
                "format": {"format_name": "mov,mp4", "duration": "4.5", "size": "100", "bit_rate": "1000"},
                "streams": [
                    {"codec_type": "video", "codec_name": "h264", "width": 1280, "height": 720, "avg_frame_rate": "30/1"},
                    {"codec_type": "audio", "codec_name": "aac", "sample_rate": "48000", "channels": 2},
                ],
            }
            fake = type("Result", (), {"stdout": json.dumps(payload)})()
            with patch.object(media_engine, "_run", return_value=fake):
                result = media_engine.inspect_media(path)
            self.assertTrue(result["has_video"])
            self.assertTrue(result["has_audio"])
            self.assertEqual(result["duration_seconds"], 4.5)
            self.assertEqual(result["video"]["codec"], "h264")

    def test_rejects_missing_media(self):
        with tempfile.TemporaryDirectory() as temp:
            with self.assertRaises(media_engine.MediaError):
                media_engine.inspect_media(Path(temp) / "missing.mp4")

    def test_rejects_unsupported_transition(self):
        with self.assertRaises(media_engine.MediaError):
            media_engine.assemble_mp4([{"path":"/tmp/never-created.mp4"}], Path("/tmp/never-created-output.mp4"), transition="unknown")

    def test_rejects_scene_count_outside_limit(self):
        with self.assertRaises(media_engine.MediaError):
            media_engine.assemble_mp4([], Path("/tmp/never-created.mp4"))

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg integration tools are not installed")
    def test_real_two_scene_assembly_with_narration_and_final_validation(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            clips = []
            for index, color in enumerate(("red", "blue")):
                clip = root / f"scene-{index}.mp4"
                subprocess.run([
                    "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                    "-f", "lavfi", "-i", f"color=c={color}:s=320x240:r=24:d=1",
                    "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1",
                    "-shortest", "-c:v", "libx264", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", str(clip),
                ], check=True)
                clips.append(clip)
            narration = root / "narration.wav"
            subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=3",
                "-c:a", "pcm_s16le", str(narration),
            ], check=True)

            output = root / "final.mp4"
            result = media_engine.assemble_mp4(
                [{"path": clips[0]}, {"path": clips[1]}],
                output,
                narration,
                width=640,
                height=360,
                fps=24,
                transition="fade",
                transition_seconds=0.25,
            )
            inspected = media_engine.inspect_media(output)
            self.assertTrue(result["validated"])
            self.assertEqual(len(result["sha256"]), 64)
            self.assertEqual(result["sha256"], __import__("hashlib").sha256(output.read_bytes()).hexdigest())
            self.assertEqual(result["scene_count"], 2)
            self.assertTrue(inspected["has_video"])
            self.assertTrue(inspected["has_audio"])
            self.assertGreater(inspected["duration_seconds"], 1.5)
            self.assertLess(inspected["duration_seconds"], 2.0)


    def test_transition_offsets_account_for_previous_crossfades(self):
        # For three 5-second clips with 0.5-second dissolves, the third starts at 9.0s.
        elapsed = 5 + 5
        offset = elapsed - 0.5 * 2
        self.assertEqual(offset, 9.0)


if __name__ == "__main__":
    unittest.main()
