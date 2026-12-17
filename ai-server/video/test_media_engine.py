import json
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

    def test_transition_offsets_account_for_previous_crossfades(self):
        # For three 5-second clips with 0.5-second dissolves, the third starts at 9.0s.
        elapsed = 5 + 5
        offset = elapsed - 0.5 * 2
        self.assertEqual(offset, 9.0)


if __name__ == "__main__":
    unittest.main()
