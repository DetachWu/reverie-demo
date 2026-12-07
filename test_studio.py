"""Staged generation and export contracts. No external requests or paid tasks."""
import io
import gzip
import struct
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import numpy as np
import trimesh
from PIL import Image
from pydantic import ValidationError

import studio_api as studio
from fastapi import HTTPException
from provider import read_json, store
from unity_export import renderer_spz


class StudioContracts(unittest.TestCase):
    def test_atlas_spz_compatibility_preserves_all_splat_attributes(self):
        with tempfile.TemporaryDirectory() as temp:
            file=Path(temp)/'environment.spz'
            header=struct.pack('<III4B',0x5053474e,2,2,0,12,0x40,0)
            attributes=bytes(range(38))
            file.write_bytes(gzip.compress(header+attributes))
            normalized=gzip.decompress(renderer_spz(file))
            self.assertEqual(normalized[14],0)
            self.assertEqual(normalized[16:],attributes)
            self.assertEqual(gzip.decompress(file.read_bytes())[14],0x40)
            file.write_bytes(gzip.compress(header+attributes+b'extended-data'))
            with self.assertRaises(ValueError):renderer_spz(file)
    def test_parameter_limits_follow_topology_and_tier(self):
        self.assertEqual(studio.Parameters().quality_override, 60000)
        for data in ({"mesh_mode": "Quad", "quality_override": 200001},
                     {"quality_override": 1000001}, {"seed": 65536}, {"tier": "invented"}):
            with self.assertRaises(ValidationError):
                studio.Parameters(**data)
        self.assertEqual(studio.Parameters(tier="Gen-2.5-High", quality_override=2000000).quality_override,2000000)

    def test_keys_are_masked_and_secret_not_returned(self):
        router=studio.make_router(None,None)
        endpoint=next(r.endpoint for r in router.routes if r.path.endswith('/keys') and 'GET' in r.methods)
        secret='test-secret-with-a-private-middle-1234'
        with patch.object(studio,'setting',return_value=secret):
            result=endpoint()
        self.assertNotIn(secret,str(result))
        self.assertTrue(all(x['configured'] and x['masked'].startswith('test') and x['masked'].endswith('1234') for x in result.values()))

    def test_asset_cache_changes_with_parameters_and_masks(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            store(folder/'project.json',{'candidates':[{'id':0,'name':'Cup'}]})
            Image.new('L',(40,40),255).save(folder/'mask-0.png')
            router=studio.make_router(lambda pid:folder,None)
            endpoint=next(r.endpoint for r in router.routes if r.path.endswith('/assets') and 'POST' in r.methods)
            with patch.object(studio,'setting',return_value='fixture'),patch.object(studio,'schedule') as schedule,patch.object(studio,'job_status',return_value={'state':'queued'}):
                a=endpoint('photo',studio.AssetBatch(objects=[studio.AssetInput(candidate=0,description='ceramic cup')]))
                b=endpoint('photo',studio.AssetBatch(objects=[studio.AssetInput(candidate=0,description='ceramic cup')]))
                c=endpoint('photo',studio.AssetBatch(objects=[studio.AssetInput(candidate=0,description='ceramic cup',parameters=studio.Parameters(seed=43))]))
            self.assertEqual(a['jobs'][0]['id'],b['jobs'][0]['id'])
            self.assertNotEqual(a['jobs'][0]['id'],c['jobs'][0]['id'])
            saved=folder/'studio/assets'/a['jobs'][0]['id']/'selection.png'
            first=saved.read_bytes()
            Image.new('L',(40,40),0).save(folder/'mask-0.png')
            self.assertEqual(saved.read_bytes(),first)

    def test_multi_object_world_reuses_approved_models_and_individual_depths(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp);job=folder/'world';job.mkdir()
            Image.new('RGB',(960,720),'#7f6342').save(folder/'photo.png')
            assets=[]
            for i,(x0,x1) in enumerate([(150,330),(550,750)]):
                mask=np.zeros((720,960),np.uint8);mask[200:450,x0:x1]=255
                Image.fromarray(mask).save(folder/f'mask-{i}.png')
                asset=folder/f'asset-{i}';asset.mkdir();trimesh.creation.box().export(asset/'object.glb')
                store(asset/'result.json',{'candidate':i,'name':f'Object {i}','description':'An approved object','faces':12,'parameters':studio.Parameters().model_dump()})
                assets.append(asset)
            camera={'intrinsics':{'width':960,'height':720,'fx':720,'fy':720,'cx':480,'cy':360},'extrinsics':{'coordinateSystem':'rub','position':[0,0,0],'quaternion':[0,0,0,1]}}
            def environment(cache,photo,clean,union,progress):
                (cache/'environment.spz').write_bytes(b'fixture-world')
                store(cache/'background-pose.json',{'result':{'frames':[{'depth':{'depthAsset':{'assetId':'depth'}}}]}})
                store(cache/'original-pose.json',{'result':{'frames':[{'depth':{'depthAsset':{'assetId':'depth'}}}]}})
                return camera,2.,np.asarray(union)>127
            depth=np.full((720,960),2.);depth[:,480:]=3.
            measured=[]
            def align(model,mask,intr,value):
                measured.append(value);return np.eye(4).tolist()
            with patch('atlas.environment',side_effect=environment),patch('atlas.depth_image',return_value=depth),patch('premium.fit_object',side_effect=align),patch.object(studio,'repair',side_effect=lambda photo,mask:photo):
                studio.world_worker(job,folder,assets,{'title':'A real memory','description':'Two objects'})
            status=read_json(job/'status.json')
            self.assertEqual(status['state'],'ready',status)
            self.assertEqual(measured,[2.,3.])
            self.assertEqual(len(status['result']['objects']),2)
            with zipfile.ZipFile(job/'scene.zip') as archive:
                self.assertEqual(set(archive.namelist()),{'object-0.glb','object-1.glb','scene.json','environment.spz'})
            with zipfile.ZipFile(job/'unity.zip') as archive:
                self.assertTrue(any(p.endswith('object.obj') for p in archive.namelist()))
                self.assertIn('ReverieWorld/ProjectSettings/ProjectVersion.txt',archive.namelist())
                self.assertIn('ReverieWorld/ProjectSettings/ProjectSettings.asset',archive.namelist())
                self.assertIn('ReverieWorld/Packages/manifest.json',archive.namelist())
                self.assertIn('ReverieWorld/Assets/ReverieWorld.json',archive.namelist())
                self.assertIn('ReverieWorld/Packages/org.nesnausk.gaussian-splatting/package.json',archive.namelist())
                self.assertIn('ReverieWorld/Packages/org.nesnausk.gaussian-splatting/LICENSE.md',archive.namelist())
                setup=archive.read(next(p for p in archive.namelist() if p.endswith('/Editor/ReverieSetup.cs'))).decode()
                self.assertIn('REVERIE_PROJECT_AUTO_OPENED',setup)
                self.assertIn('Walkable Ground',setup)
                self.assertIn('AddComponent<BoxCollider>',setup)
                self.assertIn('AddComponent<CharacterController>',setup)

    def test_add_multiple_objects_and_edit_without_overwriting_other_masks(self):
        with tempfile.TemporaryDirectory() as temp:
            folder=Path(temp)
            Image.new('RGB',(100,80),'tan').save(folder/'photo.png')
            store(folder/'project.json',{'id':'fixture','width':100,'height':80,'candidates':[]})
            router=studio.make_router(lambda pid:folder,None)
            add=next(r.endpoint for r in router.routes if r.path.endswith('/objects') and 'POST' in r.methods)
            edit=next(r.endpoint for r in router.routes if r.path.endswith('/objects/{cid}') and 'PUT' in r.methods)
            def mask(image,box):
                x,y,w,h=box;result=np.zeros(image.shape[:2],np.uint8);result[y:y+h,x:x+w]=255;return result
            with patch('vision.manual_mask',side_effect=mask),patch('recommend.locate_object',return_value=('Automatic lamp',[45,10,20,25])) as locate:
                a=add('fixture',studio.ObjectInput(description='a cup',box=[5,5,20,20]))
                first=(folder/'mask-0.png').read_bytes()
                b=add('fixture',studio.ObjectInput(description='the lamp on the right'))
                c=add('fixture',studio.ObjectInput(description='a book',box=[10,40,25,20]))
                changed=edit('fixture',1,studio.ObjectInput(description='a brass lamp',box=[40,8,25,30]))
            self.assertEqual([a['candidate']['id'],b['candidate']['id'],c['candidate']['id']],[0,1,2])
            self.assertEqual(len(changed['project']['candidates']),3)
            self.assertEqual((folder/'mask-0.png').read_bytes(),first)
            self.assertEqual(locate.call_count,1)
            with self.assertRaises(HTTPException):
                add('fixture',studio.ObjectInput(description='outside',box=[95,5,20,20]))

    def test_community_publish_preserves_world_id_and_creator_and_updates_caption(self):
        with tempfile.TemporaryDirectory() as temp:
            root=Path(temp);(root/'projects').mkdir();(root/'imports/marble').mkdir(parents=True)
            store(root/'imports/marble/index.json',[{'id':'original-world','kind':'marble','author':'Original artist','title':'A study','description':'Original','created':'2026-01-01','image':'cover.jpg'}])
            router=studio.make_router(None,None)
            publish=next(r.endpoint for r in router.routes if r.path.endswith('/community') and 'POST' in r.methods)
            with patch.object(studio,'ROOT',root), patch.object(studio,'workspace',return_value=root):
                a=publish(studio.PublishInput(memory_id='original-world',description='My first caption'))
                b=publish(studio.PublishInput(memory_id='original-world',description='Revised caption'))
                self.assertEqual(a['id'],b['id'])
                self.assertEqual(b['world_id'],'original-world')
                self.assertEqual(b['author'],'Original artist')
                self.assertEqual(len(read_json(root/'community-posts.json')),1)
                with self.assertRaises(HTTPException):publish(studio.PublishInput(memory_id='missing',description='caption'))


if __name__=='__main__':
    unittest.main()
