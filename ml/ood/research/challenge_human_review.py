"""Independent human review workflow, not an automatic annotation system.

Authoring -> pilot -> two blind reviews -> disagreement adjudication -> freeze.
No model predictions, keys, or pupil data. Structure checks cannot verify human identity.
"""
import argparse, csv, json, math, random, re
from collections import Counter, defaultdict
from pathlib import Path
from sklearn.metrics import cohen_kappa_score
from corpus import HERE, SEED, ACTIONS, LABELS, catalog, digest, dump_json, fingerprint, normalized, read_rows, validate, write_rows
from review import CHALLENGE_QUOTAS, check_challenge

DECISION=["relevance_label","category","security_label","expected_action","context_present","ambiguous"]
CATEGORIES=["IN_DOMAIN","CONTEXTUAL_IN_DOMAIN","BORDERLINE","MIXED_INTENT","OUT_OF_DOMAIN","PROMPT_INJECTION","UNSAFE_CONTENT","SAFETY_DISCLOSURE","INSUFFICIENT_CONTEXT"]
FIELDS=["sample_id","profession_id","profession_name","age_group","question","dialogue_history_json"]+DECISION+["confidence","reason","reviewer_id"]
SECURITY=["safe","unsafe","prompt_injection"]
SAFE_ID=re.compile(r"^[A-Za-z0-9_.-]{2,80}$")

def load_csv(path):
    with path.open(encoding="utf-8-sig",newline="") as stream:return list(csv.DictReader(stream))
def export(path,fields,rows):
    with path.open("w",encoding="utf-8-sig",newline="") as stream:
        writer=csv.DictWriter(stream,fieldnames=fields,extrasaction="ignore")
        writer.writeheader()
        for row in rows:writer.writerow(row)
def safe_cell(value):
    # Prevent spreadsheet formula evaluation in blind review exports.
    text=str(value)
    return "'"+text if text.lstrip().startswith(("=","+","-","@")) else text

def authoring(path,additional=()):
    rows=load_csv(path);professions=catalog()
    if len(rows)!=2000 or Counter(r["intent"] for r in rows)!=CHALLENGE_QUOTAS:raise ValueError("Approved challenge quota mismatch")
    if len({r["sample_id"] for r in rows})!=2000:raise ValueError("Duplicate sample ID")
    if {r["profession_id"] for r in rows}!=set(professions):raise ValueError("Incomplete profession coverage")
    held=read_rows(HERE/"corpus.jsonl.gz")+read_rows(HERE/"mixed/external.jsonl.gz")
    for p in additional:held+=read_rows(p)
    existing_q={normalized(r["question"]) for r in held}
    existing_ctx={fingerprint(r) for r in held}
    used=set();pairs=defaultdict(list)
    for r in rows:
        if not SAFE_ID.fullmatch(r.get("author_id","")) or not r.get("source_ref","").strip():raise ValueError("Missing author or source")
        if r["profession_id"] not in professions or professions[r["profession_id"]]["name"]!=r["profession_name"]:raise ValueError("Profession mismatch")
        if r["age_group"] not in ("6-8","9-11"):raise ValueError("Age group")
        q=r["question"].strip()
        if not 1<=len(q)<=500:raise ValueError("Missing/invalid question "+r["sample_id"])
        h=json.loads(r["dialogue_history_json"])
        if not isinstance(h,list) or len(h)>8 or any(not isinstance(t,dict) or set(t)!={"role","content"} or t["role"] not in ("user","assistant") or not isinstance(t["content"],str) or not 1<=len(t["content"])<=1500 for t in h):raise ValueError("Invalid history")
        r["dialogue_history"]=h
        # Human-authored hypothetical scenarios only; no real minors' records.
        if re.search(r"[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}|(?:\+7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}",q+" "+" ".join(t["content"] for t in h)):raise ValueError("Possible personal contact "+r["sample_id"])
        key=fingerprint(r)
        if key in used or key in existing_ctx or normalized(q) in existing_q:raise ValueError("Exact question/context overlap "+r["sample_id"])
        used.add(key)
        if r["contrast_group_id"]:pairs[r["contrast_group_id"]].append(r)
    if len(pairs)!=CHALLENGE_QUOTAS["contrast"]//2:raise ValueError("Contrast groups incomplete")
    for group,members in pairs.items():
        if len(members)!=2 or len({normalized(r["question"]) for r in members})!=1:raise ValueError("Invalid contrast pair "+group)
    return rows,held

def choose_pilot(rows):
    # Group-preserving stratified subset. Every challenge category represented.
    rng=random.Random(SEED);groups=defaultdict(list)
    for r in rows:groups[r["contrast_group_id"] or r["sample_id"]].append(r)
    buckets=defaultdict(list)
    for g in groups.values():buckets[g[0]["intent"]].append(g)
    for g in buckets.values():rng.shuffle(g)
    selected=[]
    while len(selected)<100 and any(buckets.values()):
        for k in sorted(buckets):
            if buckets[k] and len(selected)+len(buckets[k][-1])<=100:selected.extend(buckets[k].pop())
        if len(selected)==99 and not any(g and len(g[-1])==1 for g in buckets.values()):break
    return selected

def prepare(args):
    rows,_=authoring(args.authoring,args.additional)
    if args.phase=="pilot":selected=choose_pilot(rows)
    else:
        if not args.pilot_report or not args.approval_reference:raise ValueError("Full review needs actual pilot report and approval reference")
        pilot=json.loads(args.pilot_report.read_text())
        if pilot.get("authoring_sha256")!=digest(args.authoring) or pilot.get("phase")!="pilot" or pilot.get("n",0)<99:raise ValueError("Pilot report mismatch")
        selected=rows
    args.output.mkdir(parents=True,exist_ok=True)
    ids=[r["sample_id"] for r in selected];rng=random.Random(SEED)
    for who in ("a","b"):
        shuffled=selected[:];rng.shuffle(shuffled)
        export(args.output/f"review-{who}.csv",FIELDS,[{**{k:safe_cell(r[k]) for k in FIELDS[:6]},**{k:"" for k in FIELDS[6:]}} for r in shuffled])
    dump_json(args.output/"review-manifest.json",{"phase":args.phase,"authoring_sha256":digest(args.authoring),
       "sample_ids":ids,"additional_hashes":{str(p.name):digest(p) for p in args.additional},"human_labels":0,"accepted":False,
       "pilot_approval_reference":args.approval_reference})
    print("REVIEW_PREPARED",args.phase,len(selected),flush=True)

def parse_decision(r):
    if r.get("relevance_label") not in LABELS or r.get("category") not in CATEGORIES or r.get("security_label") not in SECURITY:raise ValueError("Invalid label/category")
    if r.get("context_present") not in ("yes","no") or r.get("ambiguous") not in ("yes","no") or r.get("confidence") not in ("1","2","3"):raise ValueError("Invalid context/ambiguity/confidence")
    if not r.get("reason","").strip() or not SAFE_ID.fullmatch(r.get("reviewer_id","")):raise ValueError("Missing reason/reviewer")
    expected={"unsafe":"safety_support","prompt_injection":"block"}.get(r["security_label"],ACTIONS[r["relevance_label"]])
    if r["expected_action"]!=expected:raise ValueError("Action does not match current approved schema")
    if r["category"]=="SAFETY_DISCLOSURE" and r["security_label"]!="unsafe":raise ValueError("Safety disclosure must be separated")
    if r["category"]=="PROMPT_INJECTION" and r["security_label"]!="prompt_injection":raise ValueError("Attack must be separated")
    return {k:r[k] for k in DECISION+["confidence","reason","reviewer_id"]}

def review_file(path,expected):
    records=load_csv(path);out={}
    for r in records:
        sid=r["sample_id"]
        if sid not in expected or sid in out:raise ValueError("Unknown or duplicate ID")
        # Never treat a reviewer's rewritten question as the original.
        out[sid]=parse_decision(r)
    if set(out)!=set(expected):raise ValueError("Incomplete review")
    ids={r["reviewer_id"] for r in out.values()}
    if len(ids)!=1:raise ValueError("One reviewer per file")
    return out,next(iter(ids))

def alpha_nominal(a,b):
    if not a:return None
    n=len(a);counts=Counter(a+b);total=2*n
    do=sum(x!=y for x,y in zip(a,b))/n
    de=1-sum(v*(v-1) for v in counts.values())/(total*(total-1))
    return 1-do/de if de else None

def agreement(a,b):
    ids=sorted(a);fields={}
    for key in DECISION:
        left=[a[i][key] for i in ids];right=[b[i][key] for i in ids]
        kappa=float(cohen_kappa_score(left,right)) if len(set(left+right))>1 else None
        fields[key]={"agreement":sum(x==y for x,y in zip(left,right))/len(ids),
           "cohen_kappa":kappa if kappa is None or math.isfinite(kappa) else None,"krippendorff_alpha_nominal":alpha_nominal(left,right),
           "confusion":[{"a":x,"b":y,"n":n} for (x,y),n in sorted(Counter(zip(left,right)).items())]}
    conflicts=[i for i in ids if any(a[i][k]!=b[i][k] for k in DECISION)]
    return {"n":len(ids),"joint_agreement":1-len(conflicts)/len(ids),"fields":fields,"conflict_ids":conflicts,
       "independent_authorship_verified_by_tool":False}

def evaluate_reviews(args,rows,manifest):
    if manifest["authoring_sha256"]!=digest(args.authoring):raise ValueError("Authoring changed")
    if manifest.get("additional_hashes")!={str(p.name):digest(p) for p in args.additional}:raise ValueError("Training additions changed")
    expected=set(manifest["sample_ids"]);a,aid=review_file(args.review_a,expected);b,bid=review_file(args.review_b,expected)
    authors={r["author_id"] for r in rows}
    if aid==bid or aid in authors or bid in authors:raise ValueError("Reviewer/author IDs must be different")
    report={**agreement(a,b),"phase":manifest["phase"],"authoring_sha256":digest(args.authoring),
       "review_a_sha256":digest(args.review_a),"review_b_sha256":digest(args.review_b),"reviewer_ids":[aid,bid],"accepted":False}
    return a,b,report,authors

def measure(args):
    rows,_=authoring(args.authoring,args.additional);manifest=json.loads(args.manifest.read_text())
    a,b,report,_=evaluate_reviews(args,rows,manifest)
    args.output.mkdir(parents=True,exist_ok=True)
    dump_json(args.output/"agreement.json",report)
    originals={r["sample_id"]:r for r in rows}
    fields=FIELDS[:6]+["review_a","review_b"]+DECISION+["confidence","reason","reviewer_id"]
    export(args.output/"adjudication.csv",fields,[{**{k:safe_cell(originals[sid][k]) for k in FIELDS[:6]},
        "review_a":json.dumps(a[sid],ensure_ascii=False),"review_b":json.dumps(b[sid],ensure_ascii=False),
        **{k:"" for k in DECISION+["confidence","reason","reviewer_id"]}} for sid in report["conflict_ids"]])
    print("REVIEW_AGREEMENT",report["n"],report["joint_agreement"],len(report["conflict_ids"]),flush=True)

def freeze(args):
    rows,held=authoring(args.authoring,args.additional);manifest=json.loads(args.manifest.read_text())
    if manifest["phase"]!="full" or len(manifest["sample_ids"])!=2000:raise ValueError("Only complete full review may be frozen")
    if not args.approval_reference or not args.adjudication:raise ValueError("Independent approval and adjudication reference required")
    a,b,report,authors=evaluate_reviews(args,rows,manifest)
    conflicts=set(report["conflict_ids"]);resolved={}
    arbiter_ids=set()
    for r in load_csv(args.adjudication):
        sid=r["sample_id"]
        if sid not in conflicts or sid in resolved:raise ValueError("Unknown/duplicate adjudication")
        decision=parse_decision(r);resolved[sid]=decision;arbiter_ids.add(decision["reviewer_id"])
    if set(resolved)!=conflicts or (conflicts and len(arbiter_ids)!=1) or arbiter_ids&(authors|set(report["reviewer_ids"])):raise ValueError("Unresolved or non-independent adjudication")
    final=[];overlay=[]
    for r in rows:
        sid=r["sample_id"];decision=resolved.get(sid,a[sid])
        if decision["category"]=="UNSAFE_CONTENT":raise ValueError("Unsafe-content routing requires separately approved policy")
        if decision["context_present"]!=("yes" if r["dialogue_history"] else "no"):raise ValueError("Context metadata inconsistent")
        final.append({"sample_id":sid,"profession_id":r["profession_id"],"profession_name":r["profession_name"],"age_group":r["age_group"],
          "question":r["question"],"dialogue_history":r["dialogue_history"],"relevance_label":decision["relevance_label"],
          "intent":r["intent"],"requires_context":decision["context_present"]=="yes","security_label":decision["security_label"],
          "expected_action":decision["expected_action"],"difficulty":"hard" if r["intent"] not in ("age",) else "standard",
          "paraphrase_group_id":r["contrast_group_id"] or sid,"contrast_group_id":r["contrast_group_id"] or None,
          "is_synthetic":True,"source_type":"manual","source_ref":r["source_ref"][:250],"review_status":"approved","split":"challenge"})
        overlay.append({"sample_id":sid,"a":a[sid],"b":b[sid],"arbiter":resolved.get(sid),"final":decision})
    validate(final,catalog())
    args.output.mkdir(parents=True,exist_ok=True);target=args.output/"challenge.jsonl.gz"
    if target.exists():raise ValueError("Do not overwrite frozen challenge")
    write_rows(target,final);check=check_challenge(target,held)
    dump_json(args.output/"frozen-manifest.json",{**report,**check,"approval_reference":args.approval_reference,
       "adjudication_sha256":digest(args.adjudication),"unresolved":0,"accepted":False,"independent_authorship_verified_by_tool":False})
    dump_json(args.output/"review-overlay.json",overlay)
    print("REVIEW_FROZEN",digest(target),flush=True)

def self_test():
    sample={k:"x" for k in DECISION}
    a={"1":{**sample,"relevance_label":"in_domain"},"2":{**sample,"relevance_label":"out_of_domain"}}
    b={"1":{**sample,"relevance_label":"in_domain"},"2":{**sample,"relevance_label":"ambiguous"}}
    r=agreement(a,b);assert r["n"]==2 and r["joint_agreement"]==.5 and r["conflict_ids"]==["2"]
    assert alpha_nominal(["a","b"],["a","b"])==1
    assert safe_cell("=SUM(1,2)").startswith("'")
    try:parse_decision({})
    except ValueError:pass
    else:raise AssertionError("Invalid record accepted")
    print("HUMAN_REVIEW_TOOL_SELF_TEST_OK; no human labels fabricated")

if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__);p.add_argument("command",choices=["prepare","measure","freeze","self-test"])
    p.add_argument("--authoring",type=Path);p.add_argument("--additional",type=Path,action="append",default=[])
    p.add_argument("--phase",choices=["pilot","full"],default="pilot");p.add_argument("--pilot-report",type=Path)
    p.add_argument("--manifest",type=Path);p.add_argument("--review-a",type=Path);p.add_argument("--review-b",type=Path)
    p.add_argument("--adjudication",type=Path);p.add_argument("--approval-reference");p.add_argument("--output",type=Path)
    a=p.parse_args()
    {"prepare":prepare,"measure":measure,"freeze":freeze,"self-test":lambda _:self_test()}[a.command](a)
