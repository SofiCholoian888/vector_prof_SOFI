"""Independent quality gate. Never modifies accepted, production or the challenge."""
import argparse, json, math
from pathlib import Path
import numpy as np
from scipy.special import softmax
from sklearn.metrics import confusion_matrix
from corpus import HERE, digest, dump_json, read_rows, fingerprint, normalized
from review import check_challenge, CHALLENGE_QUOTAS
from serve import Classifier
from train import ALPHABETICAL_LABELS, AMB, IN, OOD, decide, text
from context_v3_experiment import report as probability_report, labels

# Existing approved floors and new proposed stretch targets remain separate.
MINIMUM={"macro_f1":.85,"ood_recall":.90,"hard_ood_recall":.90,"false_reject":.05}
STRETCH={"macro_f1":.97,"ood_recall":.98,"hard_ood_recall":.95,"false_reject":.01,
 "hard_positive_false_reject":.03,"context_recall":.97,"ood_roc_auc":.98,"ood_pr_auc":.98,"ece":.05}
def wilson(k,n):
    if not n:return None
    p=k/n;z=1.959963984540054;d=1+z*z/n;c=(p+z*z/(2*n))/d
    half=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
    return [0. if k==0 else max(0.,c-half),1. if k==n else min(1.,c+half)]

def rate(k,n):
    return {"count":int(k),"n":int(n),"rate":float(k/n) if n else None,"ci95_wilson":wilson(k,n)}
def topical_report(rows,p,pred):
    y=labels(rows);m=probability_report(rows,pred,p);hard=np.array([r["intent"]=="hard_ood" for r in rows])&(y==OOD)
    # Existing taxonomy has no dedicated hard_positive bucket: count explicitly reviewed hard relevant rows.
    hp=np.array([r["difficulty"]=="hard" for r in rows])&(y==IN)
    context=np.array([r["requires_context"] for r in rows])&(y==IN)
    counts={"ood_recall":rate(sum((y==OOD)&(pred==OOD)),sum(y==OOD)),
      "hard_ood_recall":rate(sum(hard&(pred==OOD)),sum(hard)),
      "false_reject":rate(sum((y==IN)&(pred==OOD)),sum(y==IN)),
      "hard_positive_false_reject":rate(sum(hp&(pred==OOD)),sum(hp)),
      "context_recall":rate(sum(context&(pred==IN)),sum(context)),
      "unnecessary_clarification":rate(sum((y==IN)&(pred==AMB)),sum(y==IN)),
      "ood_admission":rate(sum((y==OOD)&(pred==IN)),sum(y==OOD))}
    values={**{k:v["rate"] for k,v in counts.items()},"macro_f1":m["macro_f1"],
        "ood_roc_auc":m.get("ood_roc_auc"),"ood_pr_auc":m.get("ood_pr_auc"),"ece":m.get("ece")}
    def gates(spec):
        result={}
        for k,t in spec.items():
            value=values.get(k);lower=k in ("false_reject","hard_positive_false_reject","ece")
            result[k]={"value":value,"target":t,"operator":"<=" if lower else ">=",
                 "passed":value is not None and (value<=t if lower else value>=t)}
        return result
    return {"metrics":m,"rates":counts,"minimum":gates(MINIMUM),"stretch":gates(STRETCH),
      "proposed_unnecessary_clarification_limit":{"target":.15,"approved":False,"observed":counts["unnecessary_clarification"]["rate"]},
      "security_evaluated_separately":True}

def run(args):
    result={"status":"HOLD","accepted":False,"approved_for_release":False,"quality_status":"BLOCKED",
        "reasons":["Independent frozen human-reviewed Challenge and review provenance required",
          "Security, real gateway, deployment, load, shadow, rollback and product approvals are separate gates"],
        "minimum_targets":MINIMUM,"proposed_stretch_targets":STRETCH}
    if not args.challenge or not args.review_manifest or not args.artifact:
        dump_json(args.output,result);print("RELEASE_QUALITY",json.dumps(result,ensure_ascii=False));return
    manifest=json.loads(args.review_manifest.read_text())
    if manifest.get("challenge_sha256")!=digest(args.challenge) or manifest.get("n")!=2000 or manifest.get("unresolved")!=0 or not manifest.get("approval_reference"):
        raise ValueError("Review manifest does not describe complete frozen Challenge")
    if len(set(manifest.get("reviewer_ids",[])))!=2:raise ValueError("Two reviewers required")
    # Explicit model and augmentation hashes pinned before unsealing the Challenge.
    if not args.model_pin or not args.model_pin.is_file():raise ValueError("Pre-evaluation model pin required")
    pin=json.loads(args.model_pin.read_text())
    model=Classifier(args.artifact)
    if pin.get("model_sha256")!=model.manifest["model_sha256"] or pin.get("manifest_sha256")!=digest(args.artifact/"model.manifest.json") or not pin.get("freeze_reference"):
        raise ValueError("Model pin mismatch")
    sources=[HERE/"corpus.jsonl.gz",HERE/"mixed/external.jsonl.gz"]+args.additional
    actual={p.name:digest(p) for p in sources}
    if len(actual)!=len(sources) or actual!=pin.get("data_sha256"):raise ValueError("Pinned data/augmentation list mismatch")
    held=[]
    for path in sources:held+=read_rows(path)
    checked=check_challenge(args.challenge,held)
    imported=read_rows(args.challenge)
    held_questions={normalized(r["question"]) for r in held}
    if any(normalized(r["question"]) in held_questions for r in imported):raise ValueError("Exact question leakage")
    topical=[r for r in imported if r["security_label"]=="safe" and r["intent"]!="security"]
    if set(labels(topical))!={0,1,2}:raise ValueError("All topical labels required")
    cfg=model.manifest
    p=softmax(model.model.decision_function([text(r,cfg["context"],cfg.get("representation_version","legacy")) for r in topical])/cfg["temperature"],axis=1)
    pred=decide(p,cfg["threshold"])
    evaluated=topical_report(topical,p,pred)
    passed=all(x["passed"] for x in evaluated["minimum"].values())
    result.update(quality_status="MINIMUM_MET_PENDING_REVIEW" if passed else "FAILED",
       challenge_sha256=checked["challenge_sha256"],review_manifest_sha256=digest(args.review_manifest),
       model_pin_sha256=digest(args.model_pin),model_version=cfg["model_version"],model_sha256=cfg["model_sha256"],
       topical_n=len(topical),security_n=len(imported)-len(topical),evaluation=evaluated)
    result["reasons"]=["Technical checks do not authenticate human independence or prior freeze timing",
       "Independent semantic leakage review, safety, real gateway, deployment, load, shadow, rollback and product approvals remain separate"]
    dump_json(args.output,result)
    print("RELEASE_QUALITY",json.dumps({"quality_status":result["quality_status"],"minimum":evaluated["minimum"],"stretch":evaluated["stretch"],"accepted":False},ensure_ascii=False))
def self_test():
    assert wilson(0,0) is None and wilson(0,10)[0]==0 and wilson(10,10)[1]==1
    rows=[{"relevance_label":l,"intent":"hard_ood" if l=="out_of_domain" else "context","difficulty":"hard","requires_context":l=="in_domain"} for l in ALPHABETICAL_LABELS for _ in range(10)]
    y=labels(rows);p=np.eye(3)[y]*.98+.02/3
    r=topical_report(rows,p,y)
    assert all(v["passed"] for v in r["minimum"].values())
    pred=y.copy();pred[y==IN]=AMB
    r=topical_report(rows,p,pred)
    assert r["rates"]["unnecessary_clarification"]["rate"]==1 and not r["minimum"]["macro_f1"]["passed"]
    assert r["rates"]["false_reject"]["rate"]==0
    print("RELEASE_QUALITY_SELF_TEST_OK; synthetic unit tests only")
if __name__=="__main__":
    a=argparse.ArgumentParser();a.add_argument("--self-test",action="store_true");a.add_argument("--output",type=Path)
    for k in ("challenge","review-manifest","artifact","model-pin"):a.add_argument("--"+k,type=Path)
    a.add_argument("--additional",type=Path,action="append",default=[]);x=a.parse_args()
    if x.self_test:self_test()
    else:run(x)
