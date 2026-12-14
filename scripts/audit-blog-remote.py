#!/usr/bin/env python3
"""Read-only audit of the existing Land in Korea GitLab connection. Never publishes."""
import os,json,urllib.request,urllib.parse,urllib.error
PROJECT="land-in-korea/land-in-korea-blog"
BASE="https://gitlab.com/api/v4/projects/"+urllib.parse.quote(PROJECT,safe="")
token=os.environ.get("BLOG_REPO_PAT")
def get(suffix):
    request=urllib.request.Request(BASE+suffix,headers={"PRIVATE-TOKEN":token or ""})
    try:
        with urllib.request.urlopen(request,timeout=15) as response:
            return {"ok":True,"data":json.load(response)}
    except urllib.error.HTTPError as exc:return {"ok":False,"httpStatus":exc.code}
    except Exception as exc:return {"ok":False,"errorType":type(exc).__name__}
def select(value,fields):return {k:value.get(k) for k in fields}
def read_list(suffix,fields):
    result=get(suffix)
    if not result["ok"]:return result
    return {"ok":True,"items":[select(x,fields) for x in result["data"]],"bounded":True}
result={"project":PROJECT,"readOnly":True,"tokenConfigured":bool(token)}
if token:
    result["pipelines"]=read_list("/pipelines?per_page=10",["id","sha","ref","status","created_at","updated_at","web_url"])
    result["schedules"]=read_list("/pipeline_schedules?per_page=100",["id","active","cron","cron_timezone","next_run_at","ref"])
    mr=get("/merge_requests/3")
    result["mr3"]={"ok":True,**select(mr["data"],["iid","state","merged_at","merge_commit_sha","squash_commit_sha","web_url"])} if mr["ok"] else mr
    recent=result["pipelines"].get("items",[])[:3]
    result["recentJobs"]=[{"pipelineId":p["id"],"jobs":read_list("/pipelines/"+str(p["id"])+"/jobs?per_page=100",["id","name","stage","status","started_at","finished_at","web_url"])} for p in recent]
    for directory in ["content/posts","content/drafts"]:
        rows=[];complete=False;failure=None
        for page in range(1,4):
            response=get("/repository/tree?path="+urllib.parse.quote(directory,safe="")+"&recursive=true&per_page=100&page="+str(page))
            if not response["ok"]:failure=response;break
            batch=response["data"];rows += [x["path"] for x in batch if x.get("type")=="blob" and x.get("name","").endswith(".md")]
            if len(batch)<100:complete=True;break
        result[directory]={"paths":rows,"complete":complete,"failure":failure}
    slugs=[v for k,v in json.load(open("data/topic_blog_links.json")).items() if any(x in k for x in ["Han River picnics","War Memorial of Korea","Chuncheon day trip","Busan Blueline","Taebaeksan","Pyeongchang Trout"])]
    result["knownDrafts"]=[]
    for slug in slugs:
        hits=[]
        for directory in ["content/posts","content/drafts","content/drafts/_pending_review"]:
            path=directory+"/"+slug+".md";meta=get("/repository/files/"+urllib.parse.quote(path,safe="")+"?ref=main")
            if meta["ok"]:hits.append({"path":path,**select(meta["data"],["last_commit_id","content_sha256","size"])})
            elif meta.get("httpStatus")!=404:hits.append({"path":path,"readError":meta})
        result["knownDrafts"].append({"slug":slug,"locations":hits})

# Read selected diagnostics only; never output credentials or full private source files.
if token:
    def text_get(suffix):
        try:
            req=urllib.request.Request(BASE+suffix,headers={"PRIVATE-TOKEN":token})
            with urllib.request.urlopen(req,timeout=15) as response:return response.read().decode("utf-8",errors="replace")
        except Exception:return None
    import re
    def safe_reasons(trace):
        if trace is None:return None
        rows=[]
        for line in trace.splitlines():
            line=re.sub(r"\\x1b\\[[0-9;]*m","",line)
            if re.search(r"token|password|secret|authorization|PRIVATE-TOKEN|export |curl |CLOUDFLARE_|access.key",line,re.I):continue
            if re.search(r"skip|publish|draft|held|hold|quality|quota|limit|error|exception|validation|검수|발행|보류|검증",line,re.I):
                rows.append(line[:400])
        return rows[-60:]
    result["latestJobReasons"]=safe_reasons(text_get("/jobs/18931028592/trace"))
    result["mr3Pipelines"]=read_list("/pipelines?per_page=5&sha=f284440476d755b2774fb825242b2a23bc158dbb",["id","status","created_at","updated_at","web_url","sha"])


# Inspect only file paths, publishing commands, and cover metadata.
if token:
    import base64
    for directory in ["scripts","lib"]:
        result["tree:"+directory]=read_list("/repository/tree?path="+directory+"&recursive=true&per_page=100",["path","type"])
    ci=get("/repository/files/.gitlab-ci.yml?ref=main")
    if ci["ok"]:
        txt=base64.b64decode(ci["data"]["content"]).decode()
        result["publishingCommands"]=[x.strip() for x in txt.splitlines() if any(v in x for v in ["python","node ","npm ","wrangler","script:"]) and not re.search(r"token|secret|password|export|CLOUDFLARE_",x,re.I)]
    result["draftCovers"]=[]
    for p in result["content/drafts"]["paths"]:
        if "/_pending_review/" in p or p.endswith("README.md"):continue
        obj=get("/repository/files/"+urllib.parse.quote(p,safe="")+"?ref=main")
        if not obj["ok"]:continue
        txt=base64.b64decode(obj["data"]["content"]).decode()
        front=txt.split("---",2)[1] if txt.startswith("---") else ""
        result["draftCovers"].append({"path":p,"fields":[x for x in front.splitlines() if re.match(r"^(title|date|image|cover|status|review|publish)",x)],"last_commit_id":obj["data"]["last_commit_id"]})

print(json.dumps(result,ensure_ascii=False))
