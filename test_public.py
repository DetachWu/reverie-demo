"""Public deployment security contracts, with no provider calls."""
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main
from unittest.mock import patch
import os
import zipfile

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

    def test_courtyard_is_a_saved_world_without_importing_a_project(self):
        memories = self.a.get('/api/studio/memories').json()
        courtyard, = [m for m in memories if m['id'] == 'courtyard']
        self.assertEqual(courtyard['image'], '/sample/courtyard')
        self.assertEqual(courtyard['result'], self.a.get('/sample/courtyard/scene.json').json())
        self.assertEqual([o['name'] for o in courtyard['result']['objects']],
                         ['Osmanthus tree', 'Worn basketball'])
        self.assertEqual(courtyard['result']['environment'], 'environment.spz')
        self.assertEqual(len(courtyard['result']['worldToCapture']), 4)
        self.assertFalse(list(Path(self.temp.name).rglob('project.json')))
        self.assertFalse(any(k['configured'] for k in self.a.get('/api/studio/keys').json().values()))
        self.assertEqual(self.a.get('/sample').status_code, 200)

    def test_courtyard_public_files_and_private_edits(self):
        data = self.a.post('/api/studio/presets/courtyard').json()
        pid = data['project']['id']
        prefix = '/sample/courtyard/'
        scene = self.b.get(prefix + 'scene.json').json()
        self.assertEqual([o['asset'] for o in scene['objects']], [j['id'] for j in data['jobs']])
        for name in ['environment.spz', 'object-0.glb', 'object-1.glb']:
            r = self.b.get(prefix + name, headers={'Range': 'bytes=0-3'})
            self.assertEqual(r.status_code, 206)
            self.assertTrue(r.content.startswith(b'glTF' if name.endswith('.glb') else b'\x1f\x8b'))
        for name in ['.env', 'project.json', 'request.json', 'source.png', 'status.json', 'object-2.glb']:
            self.assertEqual(self.a.get(prefix + name).status_code, 404)
        self.assertEqual(self.b.get('/api/photos/' + pid).status_code, 404)
        new = {'name': 'Test edit', 'description': 'Basketball', 'box': [976, 638, 80, 68]}
        self.assertEqual(self.a.put('/api/studio/photos/' + pid + '/objects/1', json=new).status_code, 200)
        for visitor, expected in ((self.a, 'Test edit'), (self.b, 'Worn basketball')):
            imported = visitor.post('/api/studio/presets/courtyard').json()
            self.assertEqual(imported['project']['candidates'][1]['name'], expected)
            self.assertTrue(all(j['state'] == 'ready' for j in imported['jobs']))
            self.assertEqual(len([m for m in visitor.get('/api/studio/memories').json() if m['id']=='courtyard']), 1)

    def test_courtyard_archive_contains_only_the_world(self):
        import preset_library
        with patch.object(preset_library, 'COURTYARD', Path(self.temp.name)):
            for name in ('environment.spz', 'scene.json', 'misc.log'):
                (Path(self.temp.name) / name).write_bytes(b'sample')
            (Path(self.temp.name) / 'preset.json').write_text('{"jobs":[]}')
            with zipfile.ZipFile(preset_library.courtyard_file('scene.zip')) as archive:
                self.assertEqual(set(archive.namelist()), {'environment.spz', 'scene.json'})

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
