"""Unity Hub projects with embedded world and MIT-licensed SPZ renderer packages."""
import gzip
import hashlib
import json
import math
import struct
import tempfile
import zipfile
from pathlib import Path

import numpy as np
import trimesh

SUPPORT = Path(__file__).resolve().parent / "unity-support"
EXPORT_VERSION = 11


def renderer_spz(path):
    """Atlas marks some plain v2 streams with 0x40, without a PBR payload.

    Clear that annotation only when the full byte length proves the stream is
    standard SPZ. Preserve every position, scale, rotation, colour and alpha.
    """
    raw = path.read_bytes()
    if raw[:2] != b'\x1f\x8b':
        return raw
    decoded = bytearray(gzip.decompress(raw))
    if len(decoded) < 16:
        raise ValueError("Incomplete SPZ header")
    magic, version, count, degree, fractional, flags, reserved = struct.unpack("<III4B", decoded[:16])
    if version in (2, 3) and flags & 0x40:
        expected = 16 + count * (9 + 7 + (3 if version == 2 else 4) + ((degree + 1)**2 - 1) * 3)
        if len(decoded) != expected or flags & ~0x41:
            raise ValueError("This SPZ contains extended data that the Unity renderer cannot decode.")
        decoded[14] = flags & ~0x40
        return gzip.compress(decoded, compresslevel=3, mtime=0)
    return raw


def ready(job):
    marker = job / "unity-export.json"
    return (job / "unity.zip").exists() and marker.exists() and json.loads(marker.read_text())["version"] == EXPORT_VERSION


def world_settings(job, manifest):
    # SPZ positions are fixed-point signed 24-bit values in versions 2/3.
    # Use robust bounds so a stray distant splat cannot create an enormous floor.
    bounds = np.array([[-10., -2., -10.], [10., 10., 10.]])
    try:
        with gzip.open(job / "environment.spz", "rb") as stream:
            header = stream.read(16)
            magic, version, count, degree, fractional, flags, reserved = struct.unpack("<III4B", header)
            if magic == 0x5053474E and version in (2, 3) and 0 < count < 20_000_000:
                raw = np.frombuffer(stream.read(count * 9), dtype=np.uint8).reshape((-1, 3, 3))[::max(1, count // 30000)].astype(np.int32)
                xyz = raw[:, :, 0] | raw[:, :, 1] << 8 | raw[:, :, 2] << 16
                xyz = ((xyz ^ 0x800000) - 0x800000) / float(1 << fractional)
                bounds = np.percentile(xyz, [1, 99], axis=0)
    except (OSError, ValueError, struct.error):
        pass
    mirror = np.diag([1., 1., -1., 1.])
    capture_to_world = np.linalg.inv(np.asarray(manifest.get("worldToCapture", np.eye(4))))
    pose = mirror @ capture_to_world
    position = pose[:3, 3]
    forward = pose[:3, :3] @ [0., 0., -1.]
    camera_up = pose[:3, :3] @ [0., 1., 0.]
    # Imported Marble examples use an origin-centred initial view.
    floor_y = 0. if position[1] > .2 else float(position[1] - 1.6)
    height = max(.35, min(1.8, float(position[1] - floor_y + .12)))
    position[1] = floor_y + height - .12
    x_extent = max(abs(bounds[0, 0]), abs(bounds[1, 0]), abs(position[0]))
    z_extent = max(abs(bounds[0, 2]), abs(bounds[1, 2]), abs(position[2]))
    return {"floorY": floor_y, "floorWidth": float(np.clip(x_extent * 2 + 4, 20, 240)),
            "floorDepth": float(np.clip(z_extent * 2 + 4, 20, 240)), "playerHeight": height,
            "cameraPosition": position.tolist(), "cameraForward": forward.tolist(), "cameraUp": camera_up.tolist(),
            "verticalFov": manifest.get("verticalFov", 65), "captureToWorld": capture_to_world}


def export_unity(job, objects, manifest):
    """Export a portable Unity project that Unity Hub can add from disk."""
    identity = hashlib.sha256(str(job.resolve()).encode()).hexdigest()[:12]
    namespace = "Reverie.W" + identity
    package_name = "com.reverie.world.w" + identity
    title = manifest.get("title", manifest.get("name", "Reverie world"))
    settings = world_settings(job, manifest)
    capture_to_world = settings.pop("captureToWorld")
    config = {"id": identity, "title": title, "description": manifest.get("description", ""),
              "credit": (f"Original world by {manifest['author']} · Marble · {manifest.get('source', '')}" if manifest.get("author") else manifest.get("attribution", "")),
              "environmentScale": [1., -1., 1.] if manifest.get("kind") == "marble" else [1., 1., -1.], **settings}
    renderer = SUPPORT / "renderer-reference"
    if not (renderer / "package.json").exists():
        raise RuntimeError("The bundled Unity splat renderer is missing.")
    with tempfile.TemporaryDirectory(prefix="reverie-unity-", dir=job) as temp:
        target = Path(temp) / "unity.zip"
        with zipfile.ZipFile(target, "w", zipfile.ZIP_DEFLATED, compresslevel=3, allowZip64=True) as archive:
            project_root = "ReverieWorld/"
            root = project_root + "Packages/" + package_name + "/"
            renderer_root = project_root + "Packages/org.nesnausk.gaussian-splatting/"
            template = SUPPORT / "project-template"
            for file in template.rglob('*'):
                if file.is_file():
                    content = file.read_text(encoding='utf-8')
                    content = content.replace('__PRODUCT_GUID__', hashlib.md5(('project:' + identity).encode()).hexdigest())
                    content = content.replace('__PRODUCT_NAME__', json.dumps(title, ensure_ascii=False))
                    archive.writestr(project_root + file.relative_to(template).as_posix(), content)
            archive.writestr(project_root + "Assets/ReverieWorld.json", json.dumps({"worldPackage": package_name, "id": identity, "autoOpenWorld": True}, indent=2))
            archive.writestr(project_root + ".gitignore", "Library/\nTemp/\nObj/\nLogs/\nUserSettings/\n.vs/\n*.csproj\n*.sln\n")
            archive.writestr(root + "package.json", json.dumps({
                "name": package_name, "version": f"1.0.{EXPORT_VERSION}", "displayName": "Reverie — " + title,
                "description": "An explorable photo world with a standable floor collider and first-person controller.",
                "unity": "2022.3", "author": {"name": "Reverie"},
                "keywords": ["reverie", "world", "gaussian-splatting"]}, indent=2, ensure_ascii=False))
            for folder in ("Runtime", "Editor"):
                template = (SUPPORT / (folder + ".cs.txt")).read_text(encoding="utf-8")
                template = template.replace("__NAMESPACE__", namespace).replace("__PACKAGE__", package_name).replace("__ID__", identity)
                filename = "ReveriePlayer.cs" if folder == "Runtime" else "ReverieSetup.cs"
                archive.writestr(root + folder + "/" + filename, template)
                asmdef = {"name": namespace + "." + folder, "references": [namespace + ".Runtime"] if folder == "Editor" else []}
                if folder == "Editor":
                    asmdef["includePlatforms"] = ["Editor"]
                archive.writestr(root + folder + "/" + namespace + "." + folder + ".asmdef", json.dumps(asmdef))
            archive.writestr(root + "Content/world.json", json.dumps(config, indent=2, ensure_ascii=False))
            archive.writestr(root + "Content/source-scene.json", json.dumps(manifest, indent=2, ensure_ascii=False))
            archive.writestr(root + "Content/environment.spz", renderer_spz(job / "environment.spz"))
            for index, obj in enumerate(objects):
                source = trimesh.load_scene(obj["path"])
                meshes = []
                for node in source.graph.nodes_geometry:
                    local, name = source.graph[node]
                    mesh = source.geometry[name].copy()
                    # Unity's native OBJ importer mirrors X. Precompensate that
                    # import so the final model is mirror-Z(source world).
                    mesh.apply_transform(np.diag([-1., 1., -1., 1.]) @ capture_to_world @ np.asarray(obj["transform"]) @ local)
                    if hasattr(mesh.visual, "material") and hasattr(mesh.visual.material, "to_simple"):
                        mesh.visual.material = mesh.visual.material.to_simple()
                    meshes.append(mesh)
                mesh = trimesh.util.concatenate(meshes)
                text, textures = trimesh.exchange.obj.export_obj(mesh, return_texture=True, write_texture=True)
                prefix = root + f"Content/Objects/object-{index + 1}/"
                archive.writestr(prefix + "object.obj", text)
                for name, payload in (textures or {}).items():
                    archive.writestr(prefix + name, payload)
            for file in renderer.rglob("*"):
                if file.is_file():
                    archive.write(file, renderer_root + file.relative_to(renderer).as_posix())
            instructions = (
                "REVERIE — COMPLETE UNITY PROJECT\n\n"
                "1. Extract this ZIP to a permanent folder.\n"
                "2. Unity Hub > Projects > Add > Add project from disk.\n"
                "3. Select the ReverieWorld FOLDER containing Assets, Packages and ProjectSettings.\n"
                "   Do not select the ZIP, Packages folder, or an individual package.json.\n"
                "4. Open with Unity 2022.3.62f3 or newer. Wait for the initial import.\n"
                "   The scene is prepared and opened automatically; press Play.\n"
                "   Unity may resolve Burst, Collections and Mathematics from its package registry.\n"
                "   WASD / arrows: move. Hold right mouse: look. Space: jump. Escape: release cursor.\n\n"
                "The project contains its own embedded world and GaussianSplatting packages.\n"
                "No absolute paths to the exporting computer are required.\n\n"
                "Scene and streaming assets are created under Assets/ReverieWorlds and\n"
                "Assets/StreamingAssets/Reverie, so desktop player builds also include the world.\n"
                "Walkable Ground is a static BoxCollider covering the complete scene footprint.\n"
                "Its top is the walkable plane. Adjust its height/size in the Inspector to suit\n"
                "the source photograph. It is a flat support plane, not reconstructed terrain.\n"
                "Generated objects also have simple box colliders.\n\n"
                "Supported: Unity 2022.3+ Built-in; Unity 6+ URP (feature added on Open world).\n"
                "Windows splats require Direct3D12 or Vulkan. The setup configures Direct3D12\n"
                "for future launches; restart Unity once if it currently uses Direct3D11.\n"
                "URP on Unity 2022 is not supported by this renderer; use a Built-in project or Unity 6.\n"
                "No existing scene, graphics pipeline asset or build scene is replaced silently.\n\n"
                "Renderer: UnityGaussianSplatting by Aras Pranckevicius et al., MIT.\n"
                "Pinned upstream revision and LICENSE are in Packages/org.nesnausk.gaussian-splatting/.\n"
                "Source-world credits are preserved in the embedded world's Content/source-scene.json.\n"
            )
            archive.writestr("START-HERE.txt", instructions)
            archive.writestr(project_root + "README.txt", instructions)
            archive.writestr(root + "README.md", instructions)
            # Stable GUIDs keep generated scenes intact when a local export is
            # updated in place, and make the source UPM package self-contained.
            paths = set()
            for name in archive.namelist():
                if not name.startswith(root):
                    continue
                paths.add(name)
                for parent in Path(name).parents:
                    if str(parent) != '.' and parent.as_posix().startswith(root.rstrip('/')):
                        paths.add(parent.as_posix() + '/')
            for name in sorted(paths):
                folder = name.endswith('/')
                relative = name[len(root):].rstrip('/')
                if not relative:
                    continue
                guid = hashlib.md5((package_name + '/' + relative).encode()).hexdigest()
                metadata = f"fileFormatVersion: 2\nguid: {guid}\n"
                if folder:
                    metadata += "folderAsset: yes\nDefaultImporter:\n  externalObjects: {}\n"
                else:
                    extension = Path(name).suffix.lower()
                    importer = {'.png':'TextureImporter', '.jpg':'TextureImporter', '.cs':'MonoImporter', '.asmdef':'AssemblyDefinitionImporter', '.obj':'ModelImporter', '.json':'TextScriptImporter', '.md':'TextScriptImporter'}.get(extension,'DefaultImporter')
                    metadata += importer + ":\n  externalObjects: {}\n"
                    if extension in ('.png','.jpg'):
                        metadata += "  serializedVersion: 12\n  maxTextureSize: 4096\n  textureType: 0\n  textureShape: 1\n  mipmaps:\n    enableMipMap: 1\n    sRGBTexture: 1\n"
                    elif extension == '.obj':
                        metadata += "  serializedVersion: 22200\n  materials:\n    materialImportMode: 1\n  meshes:\n    globalScale: 1\n    useFileScale: 0\n    indexFormat: 2\n"
                archive.writestr(name.rstrip('/') + '.meta', metadata)
        target.replace(job / "unity.zip")
    (job / "unity-export.json").write_text(json.dumps({"version": EXPORT_VERSION, "id": identity, "package": package_name}), encoding="utf-8")
    return config
