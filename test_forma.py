"""Offline checks of the public editor and credential boundaries."""
import json
import os
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

from server import app


class FormaTest(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(app)
        self.addCleanup(self.client.close)
        self.plan = {"context": {"instruction": "把单椅换成深绿色"}}
        self.headers = {"X-Room-Key": "sk-visitor-test"}

    def test_page_and_assets(self):
        self.assertIn('href="/forma/"', self.client.get("/").text)
        self.assertIn('id="viewport"', self.client.get("/forma").text)
        for file in ("app.js", "vendor/three.module.min.js", "assets/studio_garden_hdri.hdr"):
            self.assertEqual(self.client.get("/forma/" + file).status_code, 200)
        self.assertEqual(self.client.get("/forma/forma_api.py").status_code, 404)

    @patch.dict(os.environ, {"OPENAI_API_KEY": "sk-no-server-fallback"})
    @patch("forma_api.openai")
    def test_no_shared_credentials(self, upstream):
        for route in ("plan", "voice"):
            response = self.client.post("/forma/api/" + route, json=self.plan)
            self.assertEqual(response.status_code, 401)
            self.assertEqual(response.headers["cache-control"], "no-store")
        bad_origin = {**self.headers, "origin": "https://example.org"}
        self.assertEqual(self.client.post("/forma/api/plan", headers=bad_origin, json=self.plan).status_code, 403)
        upstream.assert_not_called()

    @patch("forma_api.openai")
    def test_edit_and_voice(self, upstream):
        change = {"title": "改色", "message": "", "actions": [
            {"op": "finish", "id": "chair", "part": "", "color": "#214d40", "material": ""}]}
        upstream.return_value = {"output": [{"content": [
            {"type": "output_text", "text": json.dumps(change)}]}]}
        response = self.client.post("/forma/api/plan", json=self.plan, headers=self.headers)
        self.assertEqual(response.json(), change)
        path, key, body = upstream.call_args.args
        self.assertEqual((path, key), ("responses", self.headers["X-Room-Key"]))
        self.assertTrue(json.loads(body)["text"]["format"]["strict"])
        self.assertFalse(json.loads(body)["store"])
        self.assertEqual(json.loads(json.loads(body)["input"]), self.plan["context"])
        upstream.return_value = {"text": "把单椅换成深绿色"}
        wav = b"RIFF" + bytes(4) + b"WAVE" + bytes(256)
        voice = self.client.post("/forma/api/voice", content=wav,
                                 headers={**self.headers, "content-type": "audio/wav"})
        self.assertEqual(voice.json(), upstream.return_value)
        self.assertEqual(upstream.call_args.args[0], "audio/transcriptions")
        self.assertIn(wav, upstream.call_args.args[2])
        self.assertEqual(self.client.post("/forma/api/plan", json=self.plan).status_code, 401)

    @patch("forma_api.openai")
    def test_invalid_input(self, upstream):
        for data, status in (({}, 400), ({**self.plan, "model": "local"}, 422),
                             ({"context": {"instruction": "a" * 120001}}, 413)):
            response = self.client.post("/forma/api/plan", headers=self.headers, json=data)
            self.assertEqual(response.status_code, status)
        upstream.assert_not_called()
