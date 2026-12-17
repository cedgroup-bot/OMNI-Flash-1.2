import asyncio
import os
import sys
import unittest
from unittest.mock import patch

import httpx
from httpx import AsyncClient

os.environ["OMNI_MODEL_TOKEN"] = "test-secret"
os.environ["MODEL_URL"] = "http://model:8000"
sys.path.insert(0, os.path.dirname(__file__))
import main


class FakeUpstreamResponse:
    status_code = 200

    def json(self):
        return {"choices": [{"message": {"role": "assistant", "content": "OMNI test response"}}]}


class FakeUpstreamClient:
    def __init__(self, *args, **kwargs):
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *args):
        return False

    async def post(self, url, json, headers):
        self.request = {"url": url, "json": json, "headers": headers}
        return FakeUpstreamResponse()

    async def get(self, url):
        return FakeUpstreamResponse()


class GatewayTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.transport = httpx.ASGITransport(app=main.app)
        self.client = AsyncClient(transport=self.transport, base_url="http://test")

    async def asyncTearDown(self):
        await self.client.aclose()

    async def test_rejects_missing_or_wrong_token(self):
        response = await self.client.post("/v1/chat/completions", json={"messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(response.status_code, 401)

    async def test_rejects_invalid_message_role(self):
        response = await self.client.post(
            "/v1/chat/completions",
            headers={"Authorization": "Bearer test-secret"},
            json={"messages": [{"role": "developer", "content": "bad"}]},
        )
        self.assertEqual(response.status_code, 400)

    async def test_rejects_oversized_content_length(self):
        response = await self.client.post(
            "/v1/chat/completions",
            headers={"Authorization": "Bearer test-secret", "Content-Length": "70000"},
            content=b"{}",
        )
        self.assertEqual(response.status_code, 413)

    async def test_rejects_invalid_generation_settings(self):
        response = await self.client.post(
            "/v1/chat/completions",
            headers={"Authorization": "Bearer test-secret"},
            json={"messages": [{"role": "user", "content": "hi"}], "temperature": 9},
        )
        self.assertEqual(response.status_code, 400)

    async def test_forwards_valid_prompt_to_private_model(self):
        with patch.object(main.httpx, "AsyncClient", FakeUpstreamClient):
            response = await self.client.post(
                "/v1/chat/completions",
                headers={"Authorization": "Bearer test-secret"},
                json={"messages": [{"role": "user", "content": "Say hello"}], "max_tokens": 100},
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["choices"][0]["message"]["content"], "OMNI test response")


if __name__ == "__main__":
    unittest.main()
