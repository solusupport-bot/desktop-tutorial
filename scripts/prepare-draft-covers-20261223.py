#!/usr/bin/env python3
"""Prepare two reviewed real covers for existing drafts; never publish or alter schedules."""
import base64, hashlib, importlib.util, json, os, tempfile, urllib.error, urllib.parse, urllib.request
from pathlib import Path
PROJECT="land-in-korea/land-in-korea-blog"
BASE="https://gitlab.com/api/v4/projects/"+urllib.parse.quote(PROJECT,safe="")
TOKEN=os.environ["BLOG_REPO_PAT"]
TARGETS={
"korea-dumulmeori-and-semiwon-in-yangpyeong-yangsu-station-exit-1-the-free-riverside-and-the-garden-fees-that-sources-disagree-on":{
"key":"dumulmeori-2019","downloads":["https://upload.wikimedia.org/wikipedia/commons/5/54/Yangpyeong_Dumulmeori_2019-11-11.jpg"],
"original_sha256":"aa285eba1d4f61b9858c28dfbb4c0e4964c28d6bbf75aff908d4749e089afa2a",
"alt":"Riverside photo frame at Dumulmeori, Yangpyeong, photographed in November 2019",
"author":"Foxy1219","source":"https://commons.wikimedia.org/wiki/File:Yangpyeong_Dumulmeori_2019-11-11.jpg",
"license":"CC BY-SA 4.0","license_url":"https://creativecommons.org/licenses/by-sa/4.0/",
"capture_date":"2019-11-11","label":"Photo","prepared":True},
"korea-heyri-art-village-and-paju-book-city-from-seoul-bus-2200-from-hapjeong-monday-closures-and-how-to-plan-the-day":{
"key":"heyri-studio-2010","downloads":["https://upload.wikimedia.org/wikipedia/commons/d/d4/Art-Service_Studio%2C_Heyri.jpg"],
"original_sha256":"5abc2c2ab74ba1fda87158166c41fe0995cba4fe287c56eb698c2a7d93155813",
"alt":"Art-Service Studio exterior in Heyri Art Village, photographed in September 2010",
"author":"Seongbin Im","source":"https://commons.wikimedia.org/wiki/File:Art-Service_Studio,_Heyri.jpg",
"license":"CC BY-SA 2.0","license_url":"https://creativecommons.org/licenses/by-sa/2.0/",
"capture_date":"2010-09-12","label":"Photo","prepared":True}
}
def api(path, payload=None):
    data=None if payload is None else json.dumps(payload).encode()
    request=urllib.request.Request(BASE+path,data=data,headers={"PRIVATE-TOKEN":TOKEN,"Content-Type":"application/json"})
    try:
        with urllib.request.urlopen(request,timeout=60) as response:return json.load(response)
    except urllib.error.HTTPError as exc:
        raise RuntimeError("GitLab request failed: HTTP "+str(exc.code)) from None
def file(path,ref="main"):
    return api("/repository/files/"+urllib.parse.quote(path,safe="")+"?ref="+urllib.parse.quote(ref,safe=""))
def exists(path):
    request=urllib.request.Request(BASE+"/repository/files/"+urllib.parse.quote(path,safe="")+"?ref=main",headers={"PRIVATE-TOKEN":TOKEN})
    try:
        with urllib.request.urlopen(request,timeout=20):return True
    except urllib.error.HTTPError as exc:
        if exc.code==404:return False
        raise RuntimeError("GitLab existence check failed: HTTP "+str(exc.code)) from None
def main():
    manifest_path="automation/editorial-covers.json"
    saved=file(manifest_path);manifest=json.loads(base64.b64decode(saved["content"]))
    module_file=file("automation/editorial_covers.py")
    if module_file["last_commit_id"]!="380506ffd271cf98d27b585d6eda8447838dc71e":
        raise RuntimeError("Cover module changed; inspect before running recovery")
    actions=[];prepared=[]
    with tempfile.TemporaryDirectory() as work:
        directory=Path(work);module_path=directory/"editorial_covers.py"
        module_path.write_bytes(base64.b64decode(module_file["content"]))
        spec=importlib.util.spec_from_file_location("deployed_editorial_covers",module_path)
        module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
        destination=directory/"reviewed";destination.mkdir()
        for slug,entry in TARGETS.items():
            if slug in manifest:
                print(json.dumps({"slug":slug,"state":"existing cover preserved"}));continue
            if exists("content/posts/"+slug+".md"):
                raise RuntimeError("Target is already public; do not change as draft preparation")
            if not exists("content/drafts/"+slug+".md"):
                raise RuntimeError("Target draft is missing; do not recreate it")
            original=module.fetch_bytes(entry["downloads"][0])
            if hashlib.sha256(original).hexdigest()!=entry["original_sha256"]:
                raise RuntimeError("Photo bytes changed; visual verification required")
            from PIL import Image
            import io
            with Image.open(io.BytesIO(original)) as image:
                image.load()
                if image.width<2000:raise RuntimeError("Photo width below verified minimum")
            variants=module.prepare_variants(entry,destination)
            for variant in variants:
                name=Path(variant["path"]).name
                path="automation/assets/reviewed/"+name
                data=(destination/name).read_bytes()
                if exists(path):
                    current=file(path)
                    if hashlib.sha256(base64.b64decode(current["content"])).hexdigest()!=variant["sha256"]:
                        raise RuntimeError("Existing asset differs; preserve and inspect")
                else:
                    actions.append({"action":"create","file_path":path,"encoding":"base64","content":base64.b64encode(data).decode()})
            manifest[slug]={**entry,"reviewed_at":"2026-12-23","review_note":"Original image visually inspected; place, capture date and Commons license checked. Responsive copies use the deployed cover module."}
            prepared.append(slug)
        if not prepared:
            print(json.dumps({"prepared":0,"published":0}));return
        actions.append({"action":"update","file_path":manifest_path,"content":json.dumps(manifest,ensure_ascii=False,indent=2)+"\n","last_commit_id":saved["last_commit_id"]})
        # One guarded commit. No retries on an uncertain write; no CI dispatch.
        commit=api("/repository/commits",{"branch":"main","commit_message":"fix: prepare reviewed real covers for two existing drafts [skip ci]","actions":actions})
        check=json.loads(base64.b64decode(file(manifest_path,commit["id"])["content"]))
        if not all(check.get(slug)==manifest[slug] for slug in prepared):
            raise RuntimeError("Saved cover manifest readback differs")
        print(json.dumps({"commit":commit["id"],"prepared":prepared,"asset_count":len(actions)-1,"published":0,"schedules_changed":False}))
if __name__=="__main__":
    main()
