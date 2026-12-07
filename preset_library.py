"""Import a public, pre-generated photo and models without provider calls."""
import shutil
from pathlib import Path

from fastapi import HTTPException
from provider import read_json


def import_courtyard(projects: Path):
    source = Path(__file__).resolve().parent / 'presets' / 'courtyard'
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
    for name in ['photo.png', 'source.png', 'mask-0.png', 'mask-1.png', 'project.json']:
        if not (destination / name).exists():
            shutil.copy2(source / name, destination / name)
    jobs = []
    for aid in preset['jobs']:
        target = destination / 'studio' / 'assets' / aid
        target.mkdir(parents=True, exist_ok=True)
        for name in ['object.glb', 'selection.png', 'reference.png', 'preview.jpg', 'request.json', 'result.json', 'status.json']:
            if (assets / aid / name).exists() and not (target / name).exists():
                shutil.copy2(assets / aid / name, target / name)
        result = read_json(target / 'result.json')
        jobs.append({'id': aid, 'candidate': result['candidate'], 'state': 'ready', 'result': result})
    return {'project': read_json(destination / 'project.json'), 'jobs': jobs, 'title': preset['title'], 'step': 3}
