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

    def test_courtyard_only_appears_in_memories(self):
        home = self.a.get('/')
        self.assertNotIn('courtyard', home.text.lower())
        self.assertIn('id="addPhoto"', home.text)
        self.assertIn('no-cache', home.headers['cache-control'])
        self.assertEqual(self.a.get('/?preset=courtyard', follow_redirects=False).headers['location'], '/#memories')
        self.assertTrue(self.a.get('/sample').content.startswith(b'\x89PNG'))
        memories = self.a.get('/api/studio/memories').json()
        item, = [m for m in memories if m['title'] == 'The osmanthus courtyard']
        self.assertEqual(item['kind'], 'worlds')
        self.assertEqual(item['photo'], '1fd7153d7f362de0c36519d2f2fe7d26')
        self.assertEqual(item['id'], '1b16ebc2fc536fd9821819c6')
        self.assertEqual(item['image'], f"/file/{item['photo']}/photo.png")
        self.assertEqual(self.a.get(item['image']).content, self.b.get('/sample/courtyard').content)
        self.assertEqual(item['description'], item['result']['description'])
        self.assertEqual(item['created'], item['result']['created'])
        self.assertEqual(item['result'], self.b.get('/sample/courtyard/scene.json').json())
        self.assertFalse(list(Path(self.temp.name).rglob('project.json')))

    def test_native_world_files_and_legacy_browser_requests(self):
        item, = [m for m in self.a.get('/api/studio/memories').json() if m['kind'] == 'worlds']
        pid, wid = item['photo'], item['id']
        prefix = f'/api/studio/files/{pid}/worlds/{wid}/'
        legacy = '/api/studio/files/undefined/worlds/courtyard/'
        self.assertEqual(self.b.get(f'/api/studio/photos/{pid}/worlds/{wid}').json(),
                         {'state': 'ready', 'result': item['result']})
        for url in (prefix, legacy):
            self.assertEqual(self.b.get(url + 'scene.json').json(), item['result'])
            for name in ['environment.spz', 'object-0.glb', 'object-1.glb']:
                r = self.b.get(url + name, headers={'Range': 'bytes=0-3'})
                self.assertEqual(r.status_code, 206)
                self.assertIn('private', r.headers['cache-control'])
                self.assertTrue(r.content.startswith(b'glTF' if name.endswith('.glb') else b'\x1f\x8b'))
            for name in ['.env', 'project.json', 'request.json', 'source.png', 'status.json', 'object-2.glb']:
                self.assertEqual(self.a.get(url + name).status_code, 404)
        self.assertEqual(self.a.get(f'/api/studio/files/undefined/worlds/{wid}/scene.json').status_code, 404)
        self.assertFalse(list(Path(self.temp.name).rglob('project.json')))
        self.assertFalse(any(k['configured'] for k in self.a.get('/api/studio/keys').json().values()))

    def test_opening_a_saved_memory_keeps_edits_private(self):
        item, = [m for m in self.a.get('/api/studio/memories').json() if m['kind'] == 'worlds']
        pid = item['photo']
        project = self.a.get('/api/photos/' + pid).json()
        self.assertEqual(self.a.get('/api/photos/' + pid).headers['cache-control'], 'no-store')
        self.assertEqual([c['name'] for c in project['candidates']], ['Osmanthus tree', 'Worn basketball'])
        for obj in item['result']['objects']:
            aid = obj['asset']
            job = self.a.get(f'/api/studio/photos/{pid}/assets/{aid}').json()
            self.assertEqual(job['state'], 'ready')
            self.assertEqual(job['result']['name'], obj['name'])
            url = f'/api/studio/files/{pid}/assets/{aid}/object.glb'
            self.assertEqual(self.a.get(url, headers={'Range': 'bytes=0-3'}).content, b'glTF')
        new = {'name': 'Test edit', 'description': 'Basketball', 'box': [976, 638, 80, 68]}
        self.assertEqual(self.a.put('/api/studio/photos/' + pid + '/objects/1', json=new).status_code, 200)
        for visitor, expected in ((self.a, 'Test edit'), (self.b, 'Worn basketball')):
            self.assertEqual(visitor.get('/api/photos/' + pid).json()['candidates'][1]['name'], expected)
            imported = visitor.post('/api/studio/presets/courtyard').json()
            self.assertEqual(imported['project']['candidates'][1]['name'], expected)
            self.assertEqual([m for m in visitor.get('/api/studio/memories').json() if m['kind']=='worlds'], [item])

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
