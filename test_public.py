"""Public deployment security contracts, with no provider calls."""
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch
import os

from fastapi.testclient import TestClient
import public_sessions as sessions
from server import app


class PublicDeployment(TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.root = patch.object(sessions, '_root', Path(self.temp.name))
        self.root.start()
        self.a = TestClient(app)
        self.b = TestClient(app)

    def tearDown(self):
        self.a.close()
        self.b.close()
        self.root.stop()
        self.temp.cleanup()

    def test_owner_environment_is_never_used(self):
        with patch.dict(os.environ, {'OPENAI_API_KEY': 'owner-key-must-not-be-used'}):
            result = self.a.get('/api/studio/keys')
        self.assertFalse(result.json()['openai']['configured'])
        self.assertIn('httponly', result.headers['set-cookie'].lower())
        self.assertEqual(result.headers['cache-control'], 'no-store')

    def test_existing_courtyard_shortcut_uses_the_bundled_photo_and_models(self):
        home = self.a.get('/').text
        self.assertIn('href="/?preset=courtyard"', home)
        self.assertIn('src="/sample/courtyard"', home)
        self.assertFalse(list(Path(self.temp.name).rglob('project.json')))
        sample = self.a.post('/api/studio/presets/courtyard').json()
        pid = sample['project']['id']
        photo = self.a.get(f'/file/{pid}/photo.png')
        self.assertEqual(photo.status_code, 200)
        self.assertEqual(self.a.get('/sample/courtyard').content, photo.content)
        self.assertEqual(self.b.get(f'/file/{pid}/photo.png').status_code, 404)
        self.assertEqual([j['result']['name'] for j in sample['jobs']], ['Osmanthus tree', 'Worn basketball'])
        for job in sample['jobs']:
            self.assertEqual(job['state'], 'ready')
            url = f"/api/studio/files/{pid}/assets/{job['id']}/object.glb"
            self.assertEqual(self.a.get(url, headers={'Range': 'bytes=0-3'}).content, b'glTF')
            self.assertEqual(self.b.get(url).status_code, 404)
        self.assertFalse(any(key['configured'] for key in self.a.get('/api/studio/keys').json().values()))

    def test_keys_are_isolated_masked_not_written_and_clearable(self):
        secret = 'visitor-a-private-key-12345'
        result = self.a.post('/api/studio/keys', json={'openai': secret})
        self.assertEqual(result.status_code, 200)
        self.assertNotIn(secret, result.text)
        self.assertTrue(self.a.get('/api/studio/keys').json()['openai']['configured'])
        self.assertFalse(self.b.get('/api/studio/keys').json()['openai']['configured'])
        for file in Path(self.temp.name).rglob('*'):
            if file.is_file():
                self.assertNotIn(secret.encode(), file.read_bytes())
        self.assertFalse(self.a.delete('/api/studio/keys').json()['openai']['configured'])

    def test_profiles_and_projects_are_private(self):
        self.assertEqual(self.a.post('/api/studio/profile', json={'name': 'Visitor A'}).status_code, 200)
        self.assertEqual(self.b.get('/api/studio/profile').json()['name'], 'Your studio')
        visitor = sessions._sessions[self.a.cookies.get(sessions.COOKIE)]
        pid = 'a' * 32
        folder = visitor.directory / 'projects' / pid
        folder.mkdir()
        (folder / 'project.json').write_text('{"id":"' + pid + '","candidates":[]}')
        self.assertEqual(self.a.get('/api/photos/' + pid).status_code, 200)
        self.assertEqual(self.b.get('/api/photos/' + pid).status_code, 404)

    def test_provider_context_reaches_background_threads(self):
        visitor = sessions.Visitor(Path(self.temp.name), {'RODIN_API_KEY': 'visitor-thread-key'})
        token = sessions._visitor.set(visitor)
        try:
            with ThreadPoolExecutor(1) as pool:
                value = pool.submit(copy_context().run, sessions.provider_setting, 'RODIN_API_KEY').result()
            self.assertEqual(value, 'visitor-thread-key')
        finally:
            sessions._visitor.reset(token)

    def test_cross_origin_updates_and_legacy_generation_are_blocked(self):
        for method in ('post', 'put', 'delete'):
            response = getattr(self.a, method)('/api/studio/keys', headers={'Origin': 'https://untrusted.example'})
            self.assertEqual(response.status_code, 403)
        self.assertEqual(self.a.post('/api/photos').status_code, 404)
        self.assertEqual(self.a.post('/api/studio/analyze', content=b'photo').status_code, 409)
        self.assertEqual(self.a.get('/.env').status_code, 404)
        self.assertEqual(self.a.get('/reverie/.env').status_code, 404)


if __name__ == '__main__':
    main()
