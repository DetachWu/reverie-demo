"""Shared courtyard scene and per-visitor editable copies, with no provider calls."""
import shutil
import threading
import zipfile
from pathlib import Path
from tempfile import TemporaryDirectory

from fastapi import HTTPException
from provider import read_json

COURTYARD = Path(__file__).resolve().parent / 'presets' / 'courtyard'
COURTYARD_PHOTO = read_json(COURTYARD / 'project.json')['id']
COURTYARD_WORLD = read_json(COURTYARD / 'preset.json')['world']
_archive_lock = threading.Lock()
_import_lock = threading.Lock()


def scene_files():
    files = {name: COURTYARD / name for name in ('scene.json', 'environment.spz')}
    for index, aid in enumerate(read_json(COURTYARD / 'preset.json')['jobs']):
        files[f'object-{index}.glb'] = COURTYARD / 'studio' / 'assets' / aid / 'object.glb'
    return files


def prepare_archive(name):
    # Render builds these once. Local checkouts can also create them on first download.
    with _archive_lock:
        target = COURTYARD / name
        if target.is_file():
            return target
        files = scene_files()
        if name == 'scene.zip':
            with TemporaryDirectory(dir=COURTYARD) as temp:
                archive = Path(temp) / name
                with zipfile.ZipFile(archive, 'w') as output:
                    for entry, path in files.items():
                        output.write(path, entry)
                archive.replace(target)
        elif name == 'unity.zip':
            from unity_export import export_unity
            scene = read_json(files['scene.json'])
            objects = [{'path': files[obj['file']], 'transform': obj['transform']} for obj in scene['objects']]
            export_unity(COURTYARD, objects, scene)
        return target


def courtyard_file(name):
    if name in ('scene.zip', 'unity.zip'):
        return prepare_archive(name)
    path = scene_files().get(name)
    if not path or not path.is_file():
        raise HTTPException(404)
    return path


def import_courtyard(projects: Path):
    with _import_lock:
        return _import_courtyard(projects)


def _import_courtyard(projects: Path):
    source = COURTYARD
    if not (source / 'preset.json').is_file():
        raise HTTPException(503, 'The courtyard assets are still being prepared. Please try again shortly.')
    preset = read_json(source / 'preset.json')
    project = read_json(source / 'project.json')
    assets = source / 'studio' / 'assets'
    for aid in preset['jobs']:
        if not (assets / aid / 'object.glb').is_file() or not (assets / aid / 'result.json').is_file():
            raise HTTPException(503, 'The courtyard assets are not available yet.')
    destination = projects / project['id']
    destination.mkdir(parents=True, exist_ok=True)
    # Never replace edits or generated worlds when this shortcut is used again.
    for name in ['photo.png', 'source.png', 'mask-0.png', 'mask-1.png']:
        if not (destination / name).exists():
            shutil.copy2(source / name, destination / name)
    jobs = []
    for aid in preset['jobs']:
        target = destination / 'studio' / 'assets' / aid
        target.mkdir(parents=True, exist_ok=True)
        for name in ['object.glb', 'selection.png', 'reference.png', 'preview.jpg', 'request.json', 'result.json', 'status.json']:
            if (assets / aid / name).exists() and not (target / name).exists():
                # Finished models are immutable. Masks, previews and edits stay private.
                if name == 'object.glb':
                    try:
                        (target / name).hardlink_to(assets / aid / name)
                        continue
                    except OSError:
                        pass  # A separate runtime volume may not support hard links.
                shutil.copy2(assets / aid / name, target / name)
        result = read_json(target / 'result.json')
        jobs.append({'id': aid, 'candidate': result['candidate'], 'state': 'ready', 'result': result})
    # Publish the project marker only after both object records are complete.
    if not (destination / 'project.json').is_file():
        temporary = destination / 'project.json.tmp'
        shutil.copy2(source / 'project.json', temporary)
        temporary.replace(destination / 'project.json')
    return {'project': read_json(destination / 'project.json'), 'jobs': jobs, 'title': preset['title'], 'step': 3}


if __name__ == '__main__':
    prepare_archive('scene.zip')
    prepare_archive('unity.zip')
