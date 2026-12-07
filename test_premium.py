"""Offline contract test with real EXR, SPZ and GLB files at the HTTP boundary."""
import gzip
import io
import json
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import OpenEXR
import requests
import trimesh
from PIL import Image

from atlas import camera_matrix, camera_path
from premium import build_premium
from recommend import recommend
from vision import ROOT


class Providers:
    def __init__(self, folder):
        self.count = {}
        self.last_cameras = []
        self.operations = {}
        self.k = {"width": 960, "height": 720, "fx": 720, "fy": 720, "cx": 480, "cy": 360}
        self.camera = {"intrinsics": self.k, "extrinsics": {
            "coordinateSystem": "rub", "position": [0,0,0], "quaternion": [0,0,0,1]}}
        self.model = trimesh.creation.icosphere(subdivisions=2).export(file_type="glb")
        depth = np.full((720,960), 2, np.float32)
        exr = folder/"fixture.exr"
        OpenEXR.File({}, {"Z": depth}).write(str(exr))
        self.depth = exr.read_bytes()
        # SPZ v2, one visible Gaussian at z=-3 in the capture frame.
        header = struct.pack("<III4B", 0x5053474e, 2, 1, 0, 12, 0, 0)
        pos = b"".join(int(v*4096).to_bytes(3,"little",signed=True) for v in (0,0,-3))
        self.spz = gzip.compress(header+pos+bytes([255,200,160,100,145,145,145,128,128,128]))

    def view(self, camera):
        return {"camera": camera, "imageAsset": {"assetId": "rgb"}, "depth": {"depthAsset": {"assetId": "depth"}}}

    def request(self, method, url, **kwargs):
        path = url.rsplit("/",1)[-1]
        self.count[path] = self.count.get(path,0)+1
        body = kwargs.get("json", {})
        if path == "completions":
            sample = {"objects":[{"name":"咖啡杯","description":"白色陶瓷杯","box":[280,40,700,820]}]}
            data = {"choices":[{"message":{"content":json.dumps(sample)}}]}
        elif path == "assets":
            assert body["asset"]["base64"]
            data = {"id":body["asset"]["displayName"]}
        elif path.startswith("tasks:"):
            assert kwargs["headers"]["Idempotency-Key"]
            if path.endswith("images2PosedRGBD"):
                assert body["targetResolution"] == [960,720]
                out = {"frames":[self.view(self.camera)]}
            elif path.endswith("atlasGenerate"):
                self.last_cameras = body["targetCameras"]
                assert body["returnDepth"] and len(self.last_cameras)==16
                out = {"frames":[self.view(c) for c in self.last_cameras]}
            else:
                assert path.endswith("posedImages2Splats") and body["refine"] and len(body["posedFrames"])==17
                out = {"refinedSplats":{"2000000":{"assetId":"spz"}}}
            op = "op"+str(len(self.operations))
            self.operations[op] = out
            data = {"id":op}
        elif path in self.operations:
            data = {"done":True,"response":self.operations[path]}
        elif path.endswith(":createReadUrl"):
            data = {"readUrl":"https://fixture.invalid/"+path.split(":")[0]}
        elif path in ("depth","spz","mesh"):
            assert "headers" not in kwargs
            data = {"depth":self.depth,"spz":self.spz,"mesh":self.model}[path]
        elif path == "rodin":
            assert kwargs["data"]["tier"]=="Gen-2.5-Extreme-High"
            assert kwargs["data"]["prompt"]=="白色陶瓷杯"
            assert Image.open(io.BytesIO(kwargs["files"]["images"][1])).mode=="RGBA"
            data = {"uuid":"mesh-id","jobs":{"subscription_key":"test-subscription"}}
        elif path=="status":
            data = {"jobs":[{"status":"Done"}]}
        elif path=="download":
            assert body=={"task_uuid":"mesh-id"}
            data = {"list":[{"name":"model.glb","url":"https://fixture.invalid/mesh"}]}
        else:
            raise AssertionError(url)
        result = requests.Response()
        result.status_code = 200
        result._content = data if isinstance(data,bytes) else json.dumps(data).encode()
        result._content_consumed = True
        return result


class PremiumFlow(unittest.TestCase):
    def test_replace_cube_uses_only_saved_world_and_rodin(self):
        import server
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            service = Providers(root)
            photo_id, cube_id = "c"*32, "d"*24
            folder = root/photo_id
            source = folder/cube_id
            source.mkdir(parents=True)
            server.store(folder/"project.json", {"id":photo_id})
            Image.new("RGB", (600,400)).save(folder/"photo.png")
            mask = np.zeros((400,600),np.uint8)
            mask[90:220,200:320] = 255
            Image.fromarray(mask).save(folder/"mask-0.png")
            original = {"mode":"atlas_cube","camera":service.camera,"distance":2.,"name":"杯子",
                        "candidate":0,"description":"白色陶瓷杯","worldToCapture":np.eye(4).tolist(),
                        "environment":"environment.spz","object":"object.glb","objectToCapture":np.eye(4).tolist()}
            server.store(source/"result.json", original)
            server.store(source/"status.json", {"state":"ready","result":original})
            (source/"environment.spz").write_bytes(service.spz)
            (source/"object.glb").write_bytes(trimesh.creation.box().export(file_type="glb"))
            originals = {p.name:p.read_bytes() for p in source.iterdir()}

            with patch.object(server,"data_dir",return_value=root), patch.object(server,"setting",side_effect={"RODIN_API_KEY":"test"}.__getitem__), patch.object(server.executor,"submit") as submit:
                job_id = server.replace_scene_cube(photo_id,cube_id)["job"]
                worker, *args = submit.call_args.args
                with patch("requests.request",side_effect=service.request), patch("time.sleep"):
                    worker(*args)
                status = server.status(photo_id,job_id)
                self.assertEqual(status["state"],"ready",status)
                self.assertEqual(server.replace_scene_cube(photo_id,cube_id)["job"],job_id)
                submit.assert_called_once()
                self.assertEqual(service.count,{"rodin":1,"status":1,"download":1,"mesh":1})
                (source/"environment.spz").rename(source/"missing.spz")
                with self.assertRaises(server.HTTPException) as missing:
                    server.replace_scene_cube(photo_id,cube_id)
                self.assertEqual(missing.exception.status_code,409)
                (source/"missing.spz").rename(source/"environment.spz")
            self.assertEqual(originals,{p.name:p.read_bytes() for p in source.iterdir()})
            with zipfile.ZipFile(folder/job_id/"scene.zip") as bundle:
                self.assertEqual(bundle.read("environment.spz"),service.spz)
                self.assertEqual(bundle.read("object.glb"),service.model)
                scene = json.loads(bundle.read("scene.json"))
                for key in ("camera","distance","worldToCapture","candidate"):
                    self.assertEqual(scene[key],original[key])
                self.assertEqual(scene["sourceJob"],cube_id)
                self.assertEqual(scene["mode"],"premium")

    def test_cube_without_rodin(self):
        import server
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            service = Providers(root)
            photo_id = "c"*32
            folder = root/photo_id
            folder.mkdir()
            with Image.open(ROOT/"assets/coffee.png") as photo:
                photo.save(folder/"photo.png")
            mask = np.zeros((400, 600), np.uint8)
            mask[30:180, 380:510] = 255
            Image.fromarray(mask).save(folder/"mask-0.png")
            item = {"id":0, "name":"杯子", "description":"咖啡杯"}
            server.store(folder/"project.json", {"candidates":[item]})
            selection = server.Selection(candidate=0, description="我的杯子", mode="atlas_cube")
            with patch.object(server,"data_dir",return_value=root), patch.object(server,"setting",side_effect={"WLT_API_KEY":"test"}.__getitem__), patch.object(server.executor,"submit") as submit:
                job_id = server.generate(photo_id,selection)["job"]
                worker, *args = submit.call_args.args
                with patch("requests.request",side_effect=service.request), patch("time.sleep"), patch("premium.rodin",side_effect=AssertionError("Unexpected Rodin request")):
                    worker(*args)
                status = server.status(photo_id,job_id)
                self.assertEqual(status["state"],"ready",status)
            manifest = status["result"]
            self.assertEqual(manifest["mode"],"atlas_cube")
            self.assertEqual(manifest["description"],"我的杯子")
            self.assertEqual(service.count["tasks:atlasGenerate"],1)
            with zipfile.ZipFile(folder/job_id/"scene.zip") as bundle:
                cube = trimesh.load(io.BytesIO(bundle.read("object.glb")),file_type="glb",force="mesh")
                self.assertEqual(len(cube.faces),12)
                np.testing.assert_allclose(cube.extents,[1,1,1])
                self.assertEqual(bundle.read("environment.spz"),service.spz)
                self.assertEqual(json.loads(bundle.read("scene.json"))["objectToCapture"],manifest["objectToCapture"])
            placed = trimesh.transform_points(cube.vertices,manifest["objectToCapture"])
            z = -placed[:,2]
            self.assertAlmostEqual(z.min(),manifest["distance"])
            from atlas import camera_grid
            (gw, gh), crop = camera_grid((600,400),(380,30,510,180))
            u = service.k["fx"]*placed[:,0]/z + service.k["cx"]
            v = service.k["cy"] - service.k["fy"]*placed[:,1]/z
            left = (380-crop[0])*gw/(crop[2]-crop[0])
            right = (510-crop[0])*gw/(crop[2]-crop[0])
            top = (30-crop[1])*gh/(crop[3]-crop[1])
            bottom = (180-crop[1])*gh/(crop[3]-crop[1])
            self.assertTrue(np.all((u>=left-1)&(u<=right+1)&(v>=top-1)&(v<=bottom+1)))

    def test_camera_conventions(self):
        pose = {"extrinsics":{"position":[1,2,3],"quaternion":[1,0,0,0],"coordinateSystem":"rdf"},
                "intrinsics":{"width":960,"height":720,"cx":480,"cy":360}}
        np.testing.assert_allclose(camera_matrix(pose)[:3,:3],np.eye(3))
        cameras = camera_path(pose,2)
        for camera in cameras:
            transform = camera_matrix(camera)
            np.testing.assert_allclose(transform[:3,3]-2*transform[:3,2],[1,2,1],atol=1e-6)

    def test_generate_and_resume(self):
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            service = Providers(folder)
            photo = Image.open(ROOT/"assets/coffee.png").convert("RGB")
            photo.save(folder/"photo.png")
            mask = np.zeros((photo.height,photo.width),np.uint8)
            mask[17:324,170:419] = 255
            path = folder/"mask.png"
            Image.fromarray(mask).save(path)
            job = folder/"job"
            job.mkdir()
            with patch("requests.request",side_effect=service.request), patch("time.sleep"), patch("recommend.setting",return_value="fixture"):
                items = recommend(np.asarray(photo),[(1,"杯子",mask,.9)])
                self.assertEqual(items[0][:2],("咖啡杯","白色陶瓷杯"))
                desc = items[0][1]
                info = build_premium(folder,path,job,"杯子",desc,lambda s:None)
                counts = service.count.copy()
                build_premium(folder,path,job,"杯子",desc,lambda s:None)
                self.assertEqual(counts,service.count)
            self.assertGreater(np.linalg.det(np.array(info["objectToCapture"])[:3,:3]),0)
            self.assertLess(info["objectToCapture"][2][3],0)
            with zipfile.ZipFile(job/"scene.zip") as bundle:
                self.assertEqual(set(bundle.namelist()),{"scene.json","environment.spz","object.glb"})
                self.assertEqual(bundle.read("object.glb"),service.model)
                self.assertEqual(bundle.read("environment.spz"),service.spz)
                self.assertEqual(json.loads(bundle.read("scene.json")),info)


if __name__=="__main__":
    unittest.main()
