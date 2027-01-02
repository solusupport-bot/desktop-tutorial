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
        error_context=0
        for line in trace.splitlines():
            line=re.sub(r"\\x1b\\[[0-9;]*m","",line)
            if '"errors":' in line:error_context=16
            if error_context:
                error_context-=1
                if not re.search(r"token|password|secret|authorization|PRIVATE-TOKEN|export |curl |CLOUDFLARE_|access.key",line,re.I):
                    rows.append(line[:400])
                continue
            if re.search(r"token|password|secret|authorization|PRIVATE-TOKEN|export |curl |CLOUDFLARE_|access.key",line,re.I):continue
            if re.search(r"skip|publish|draft|held|hold|quality|quota|limit|error|exception|validation|검수|발행|보류|검증|sha256|mismatch|cover|image|photo|license|missing|caption",line,re.I):
                rows.append(line[:400])
        return rows[-60:]
    result["latestJobReasons"]=[]
    for pipeline in result.get("recentJobs", []):
        for job in pipeline.get("jobs", {}).get("items", []):
            if job.get("status") in ["failed", "success"] and re.search(r"publish|review|build|deploy",job.get("name",""),re.I):
                result["latestJobReasons"].append({"jobId":job["id"],"pipelineId":pipeline["pipelineId"],"name":job["name"],"reasons":safe_reasons(text_get("/jobs/"+str(job["id"])+"/trace"))})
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



# Inspect the deployed cover contract without changing drafts or publishing.
if token:
    result["coverAutomationTree"]=read_list("/repository/tree?path=automation&per_page=100",["path","type"])
    result["coverContract"]={}
    paths=["automation/build.py","automation/publish_queue.py","automation/editorial_covers.py"]+[x["path"] for x in result["coverAutomationTree"].get("items",[]) if x.get("type")=="blob" and re.search(r"cover",x["path"],re.I) and x["path"].endswith(".py")]
    for path in dict.fromkeys(paths):
        obj=get("/repository/files/"+urllib.parse.quote(path,safe="")+"?ref=main")
        if not obj["ok"]:continue
        source=base64.b64decode(obj["data"]["content"]).decode()
        lines=source.splitlines();indexes=set()
        for i,line in enumerate(lines):
            if re.search(r"image_alt|image_caption|image_credit|image_source|image_license|date_taken|cover unavailable|prepare_draft|photo_review|cover_ready",line,re.I):
                indexes.update(range(max(0,i-4),min(len(lines),i+7)))
        result["coverContract"][path]={"last_commit_id":obj["data"]["last_commit_id"],"lines":[str(i+1)+": "+lines[i] for i in (sorted(indexes) if path=="automation/build.py" else range(len(lines))) if not re.search(r"password|secret|authorization|PRIVATE-TOKEN|export ",lines[i],re.I)]}

# Public verification is independent of GitLab authentication and never sends its token.
from concurrent.futures import ThreadPoolExecutor
from html.parser import HTMLParser
from urllib.parse import urljoin,urlparse
import re
class PublicHTML(HTMLParser):
    def __init__(self):
        super().__init__();self.links=[];self.images=[];self.text=[]
    def handle_starttag(self,tag,attrs):
        a=dict(attrs)
        if tag=="a" and a.get("href"):self.links.append(a["href"])
        if tag=="img":self.images.append(a.get("src"))
    def handle_data(self,data):self.text.append(data)
def public_get(url):
    try:
        with urllib.request.urlopen(urllib.request.Request(url,headers={"User-Agent":"LandInKoreaReadOnlyAudit/1.0"}),timeout=15) as response:
            data=response.read();return {"url":url,"status":response.status,"finalUrl":response.url,"bytes":len(data),"html":data.decode("utf-8","replace") if "text/html" in response.headers.get("Content-Type","") else ""}
    except urllib.error.HTTPError as exc:return {"url":url,"status":exc.code}
    except Exception as exc:return {"url":url,"errorType":type(exc).__name__}
def parse_public(page):
    parser=PublicHTML();parser.feed(page.get("html",""));return parser
guides=public_get("https://landinkorea.com/guides")
# Compare the newest queue entries with the actual public destinations.
recent_checks=[]
with open("data/topic_blog_links.json", encoding="utf-8") as stream:
    recent_slugs=list(dict.fromkeys(json.load(stream).values()))[-3:]
for slug in recent_slugs:
    if not isinstance(slug,str) or not __import__("re").fullmatch("[a-z0-9-]+",slug):continue
    target="https://landinkorea.com/posts/"+slug+".html"
    page=public_get(target)
    html=page.get("html","").lower()
    import re
    final=urlparse(page.get("finalUrl",""))
    match=re.search(r"<h1\b[^>]*>(.*?)</h1>",page.get("html",""),re.I|re.S)
    heading=re.sub(r"<[^>]*>","",match.group(1)).strip()[:180] if match else ""
    same=final.scheme=="https" and final.hostname=="landinkorea.com" and final.path.rstrip("/").removesuffix(".html")=="/posts/"+slug
    recent_checks.append({"slug":slug,"http":page.get("status"),"sameUrl":same,"heading":heading,"bodyPresent":len(" ".join(parse_public(page).text))>1800,"creditPresent":any(tag in page.get("html","") for tag in ("CC BY-SA 4.0","CC0 1.0","CC BY 4.0","KOGL Type 1")),"final":page.get("finalUrl"),
                          "hasHeading":"<h1" in html,"listed":any(urlparse(a).path.rstrip("/").removesuffix(".html")=="/posts/"+slug for a in parse_public(guides).links),
                          "locations":[folder for folder in ("content/posts","content/drafts") if folder+"/"+slug+".md" in result.get(folder,{}).get("paths",[])]})
result["recentChecks"]=recent_checks
print("QUEUE_CHECK "+json.dumps({"recent":recent_checks,"schedules":result.get("schedules"),"pipelines":result.get("pipelines",{}).get("items",[])[:3]}),flush=True)
parser=parse_public(guides)
urls=sorted(set(urljoin(guides["url"],u).split("?")[0].split("#")[0] for u in parser.links if urlparse(urljoin(guides["url"],u)).netloc=="landinkorea.com" and urlparse(urljoin(guides["url"],u)).path.startswith("/posts/")))
with ThreadPoolExecutor(max_workers=12) as pool:posts=list(pool.map(public_get,urls))
# Verify one long, newly edited passage per guide, not just status codes.
from pathlib import Path
bundle=Path("scripts/editorial-refresh-20270102.json")
if bundle.is_file():
    import gzip,unicodedata
    batch=json.loads(bundle.read_text())
    patch=json.loads(gzip.decompress(base64.b64decode(batch["patch"])))
    candidates={name[:-3]:[s for s in rows if isinstance(s,str)] for name,(_,_,rows) in patch.items()}
    for e in batch["entries"]:
        candidates[e["name"][:-3]]=[s for s in e["to"].splitlines() if s not in e["from"]]
    def words(txt):return " ".join(re.findall(r"[a-z0-9가-힣]+",unicodedata.normalize("NFKC",txt).lower()))
    live={urlparse(p["url"]).path.split("/")[-1].removesuffix(".html"):words(" ".join(parse_public(p).text)) for p in posts if p.get("status")==200}
    misses=[]
    for slug,lines in candidates.items():
        matches=[]
        for line in lines:
            if line.startswith(("description:","title:","##","- [")):continue
            cleaned=words(re.sub(r"https?://[^) ]+"," ",line)).split()
            if len(cleaned)>=12:matches.append(" ".join(cleaned[:12]))
        if not any(s in live.get(slug,"") for s in matches):
            if not re.fullmatch("[a-z0-9-]+",slug) or len(misses)>3:
                misses.append(slug)
                continue
            fresh=public_get("https://landinkorea.com/posts/"+slug+"?revision=641ed34f")
            print("PUBLIC_DIFF",slug,fresh.get("status"),fresh.get("finalUrl"),matches[:1],words(" ".join(parse_public(fresh).text))[:600],flush=True)
            if fresh.get("status")!=200 or not any(s in words(" ".join(parse_public(fresh).text)) for s in matches):misses.append(slug)
    result["revisions"]={"publicMatches":len(candidates)-len(misses),"misses":misses}
    print("REVISION_CHECK",json.dumps(result["revisions"]),flush=True)
images=set();missing=[];dates={}
for page in [guides]+posts:
    parsed=parse_public(page)
    if not parsed.images or any(not src for src in parsed.images):missing.append(page["url"])
    for src in parsed.images:
        if src:images.add(urljoin(page["url"],src))
    for date in re.findall(r'"datePublished"\s*:\s*"([^"]+)',page.get("html","")):dates[date[:10]]=dates.get(date[:10],0)+1
with ThreadPoolExecutor(max_workers=12) as pool:image_reads=list(pool.map(public_get,sorted(images)))
result["publicAudit"]={"guidesStatus":guides.get("status"),"posts":len(posts),"publicDateMetadata":dates,"postFailures":[{k:v for k,v in p.items() if k!="html"} for p in posts if p.get("status")!=200],"missingImagePages":missing,"uniqueImages":len(images),"imageFailures":[{k:v for k,v in p.items() if k!="html"} for p in image_reads if p.get("status")!=200],"completedAtUTC":__import__("datetime").datetime.now(__import__("datetime").timezone.utc).isoformat()}
print(json.dumps(result,ensure_ascii=False))
