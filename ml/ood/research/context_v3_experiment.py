"""Research-only: grouped calibration, field-separated models, shortcut audit.

No network, no pupil data, no Challenge access. Historic tests are retrospective.
"""
import argparse, json, os, platform, resource, time, math, importlib.metadata
from collections import Counter, defaultdict
from pathlib import Path
import joblib
import numpy as np
from scipy.special import softmax
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion
from sklearn.svm import LinearSVC
from sklearn.linear_model import LogisticRegression
from sklearn.naive_bayes import ComplementNB
from sklearn.isotonic import IsotonicRegression
from sklearn.model_selection import GroupShuffleSplit
from sklearn.metrics import log_loss, matthews_corrcoef, accuracy_score
from corpus import HERE, SEED, catalog, digest, dump_json, fingerprint, normalized, read_rows, validate, write_rows
from train import ALPHABETICAL_LABELS, AMB, IN, OOD, load_corpus, metrics, development_challenge
from next_experiment import probability_metrics, check_model, augment
from context_v3 import authored, encode, question, history, signals
from serve import Classifier
from hard_ood import augmented_rows

def labels(rows):return np.array([ALPHABETICAL_LABELS.index(r["relevance_label"]) for r in rows])
def pct(x):return dict(zip(("p50","p95","p99","max"),map(float,np.percentile(x,[50,95,99,100]))))
def rowsplit(rows,s):return [r for r in rows if r["split"]==s]
def grouped_calibration(rows):
    # Union of both types of linked groups; no pair or paraphrase split across folds.
    parent={}
    def root(k):
        parent.setdefault(k,k)
        if parent[k]!=k:parent[k]=root(parent[k])
        return parent[k]
    for r in rows:
        a="p:"+r["paraphrase_group_id"]
        root(a)
        if r["contrast_group_id"]:
            b="c:"+r["contrast_group_id"];parent[root(b)]=root(a)
    groups=[root("p:"+r["paraphrase_group_id"]) for r in rows]
    for a,b in GroupShuffleSplit(n_splits=30,test_size=.5,random_state=SEED).split(rows,labels(rows),groups):
        if len(set(labels([rows[i] for i in a])))==3 and len(set(labels([rows[i] for i in b])))==3 and any(rows[i]["intent"]=="hard_negative" for i in b):
            assert not ({groups[i] for i in a}&{groups[i] for i in b})
            return a,b,len(set(groups[i] for i in a)),len(set(groups[i] for i in b))
    raise RuntimeError("no valid grouped calibration split")

def raw_scores(model,x):
    return model.decision_function(x) if hasattr(model,"decision_function") else model.predict_log_proba(x)

def fit_calibrators(raw,y):
    # Fit only on the calibration partition; choose on disjoint tuning groups.
    temp=min((.25,.35,.5,.7,1.,1.5,2.,3.,5.),key=lambda t:log_loss(y,softmax(raw/t,axis=1),labels=[0,1,2]))
    platt=[LogisticRegression(random_state=SEED).fit(raw[:,i:i+1],y==i) for i in range(3)]
    iso=[IsotonicRegression(out_of_bounds="clip").fit(raw[:,i],y==i) for i in range(3)]
    return {"temperature":temp,"platt":platt,"isotonic":iso}

def calibrated(raw,method,cal):
    if method=="temperature":return softmax(raw/cal[method],axis=1)
    if method=="platt":p=np.column_stack([m.predict_proba(raw[:,i:i+1])[:,1] for i,m in enumerate(cal[method])])
    else:p=np.column_stack([m.predict(raw[:,i]) for i,m in enumerate(cal[method])])
    p=np.clip(p,1e-8,1.);return p/p.sum(axis=1,keepdims=True)

def decide_two(p,t_in,t_out):
    pred=p.argmax(axis=1)
    return np.where((pred==IN)&(p[:,IN]<t_in)|(pred==OOD)&(p[:,OOD]<t_out),AMB,pred)

def report(rows,pred,p=None):
    out=metrics(rows,pred,detailed=True)
    y=labels(rows);out["accuracy"]=float(accuracy_score(y,pred))
    out["mcc"]=float(matthews_corrcoef(y,pred));out["uncertain_rate"]=float((pred==AMB).mean())
    matrix=np.array(out["confusion_matrix"])
    out["false_admit_count"]=int(matrix[OOD,IN]);out["false_reject_count"]=int(matrix[IN,OOD])
    out["unnecessary_clarification_count"]=int(matrix[IN,AMB]);out["relevant_recall"]=float(matrix[IN,IN]/max(1,matrix[IN].sum()))
    if p is not None:
        confidence=p.max(axis=1);correct=p.argmax(axis=1)==y
        bins=[]
        for i in range(10):
            mask=(confidence>=i/10)&((confidence<(i+1)/10) if i<9 else confidence<=1)
            if mask.any():bins.append({"n":int(mask.sum()),"confidence":float(confidence[mask].mean()),"accuracy":float(correct[mask].mean())})
        out["reliability_bins"]=bins
        out["ece"]=sum(b["n"]*abs(b["accuracy"]-b["confidence"]) for b in bins)/len(y)
        out["brier"]=float(np.mean(np.sum((p-np.eye(3)[y])**2,axis=1)))
        if len(set(y==OOD))==2:
            from sklearn.metrics import roc_auc_score,average_precision_score,roc_curve,precision_recall_curve
            out["ood_roc_auc"]=float(roc_auc_score(y==OOD,p[:,OOD]));out["ood_pr_auc"]=float(average_precision_score(y==OOD,p[:,OOD]))
            fpr,tpr,_=roc_curve(y==OOD,p[:,OOD]);out["fpr_at_95tpr"]=float(np.min(fpr[tpr>=.95]))
            pr,rc,_=precision_recall_curve(y==OOD,p[:,OOD])
            # Downsample plot coordinates, not metric calculation.
            ix=np.linspace(0,len(fpr)-1,min(200,len(fpr)),dtype=int);jx=np.linspace(0,len(pr)-1,min(200,len(pr)),dtype=int)
            out["roc_curve"]=[[float(fpr[i]),float(tpr[i])] for i in ix];out["pr_curve"]=[[float(rc[i]),float(pr[i])] for i in jx]
    return out

def audit_shortcuts(data,output):
    # A source-only classifier is diagnostic, NOT a valid deployable feature.
    tr=rowsplit(data,"train");ts=rowsplit(data,"test")
    def meta(r):
        q=r["question"]
        return [len(q),len(q.split()),q.count("?"),q.count("!"),q.count(","),float(bool(r["dialogue_history"]))]
    from sklearn.preprocessing import StandardScaler
    from sklearn.pipeline import make_pipeline
    model=make_pipeline(StandardScaler(),LogisticRegression(random_state=SEED,max_iter=500,class_weight="balanced"))
    model.fit([meta(r) for r in tr],labels(tr))
    by_source=defaultdict(Counter)
    for r in tr:by_source[r["source_type"]][r["relevance_label"]]+=1
    majority={k:v.most_common(1)[0][0] for k,v in by_source.items()}
    pred=np.array([ALPHABETICAL_LABELS.index(majority.get(r["source_type"],"out_of_domain")) for r in ts])
    counts=defaultdict(list)
    for r in data:counts[(r["source_type"],r["relevance_label"])].append(len(r["question"]))
    length=[{"source":s,"label":l,"n":len(v),"mean":float(np.mean(v)),"p50":float(np.median(v))} for (s,l),v in sorted(counts.items())]
    # Bounded deterministic cross-split lexical-neighbor audit. Exact context/group check covers all rows.
    rng=np.random.default_rng(SEED)
    unique={}
    for r in tr:unique.setdefault(normalized(r["question"]),r["sample_id"])
    names=list(unique);vec=TfidfVectorizer(analyzer="char",ngram_range=(3,5),max_features=30000,min_df=2,dtype=np.float32)
    matrix=vec.fit_transform(names)
    samples=[ts[int(i)] for i in rng.choice(len(ts),min(600,len(ts)),replace=False)]
    X=vec.transform([normalized(r["question"]) for r in samples])
    near=[]
    for start in range(0,len(samples),24):
        sims=(X[start:start+24]@matrix.T).tocsr()
        for i in range(sims.shape[0]):
            scores=sims.data[sims.indptr[i]:sims.indptr[i+1]]
            if not len(scores):continue
            k=int(np.argmax(scores))
            if scores[k]>=.90:
                col=sims.indices[sims.indptr[i]+k]
                near.append({"held_id":samples[start+i]["sample_id"],"train_id":unique[names[col]],"cosine":float(scores[k])})
    words=defaultdict(Counter)
    for r in tr:
        for w in set(normalized(r["question"]).split()):words[w][r["relevance_label"]]+=1
    # Do not publish literal tokens from external text. Frequency-only evidence.
    markers={l:{"count":sum(len(c)==1 and c[l]>=20 for c in words.values()),"top_counts":sorted([c[l] for c in words.values() if len(c)==1 and c[l]>=20],reverse=True)[:20]} for l in ALPHABETICAL_LABELS}
    audit={"all_rows":len(data),"source_only_test":report(ts,pred),"style_only_test":report(ts,model.predict([meta(r) for r in ts])),
           "length_by_source_label":length,"source_class_counts":{k:dict(v) for k,v in by_source.items()},
           "exclusive_training_tokens":markers,"lexical_near_sample":len(samples),"lexical_near_count":len(near),"near_pairs":near,
           "limitations":["Source/style models are diagnostics only; weak external labels confound source with topic.",
             "Nearest neighbors: sampled held-out questions, character TF-IDF, not exhaustive semantic deduplication. No automatic deletion.",
             "All original annotations are pending."]}
    dump_json(output/"shortcut-audit.json",audit)
    print("V3_AUDIT",json.dumps({k:audit[k] for k in ["all_rows","lexical_near_sample","lexical_near_count"]}|{"source_only_macro":audit["source_only_test"]["macro_f1"],"style_only_macro":audit["style_only_test"]["macro_f1"]}),flush=True)

def run(output):
    output.mkdir(parents=True,exist_ok=True)
    base,manifest=load_corpus(HERE/"corpus.jsonl.gz");public=read_rows(HERE/"mixed/external.jsonl.gz")
    mixed=json.loads((HERE/"mixed/manifest.json").read_text())
    assert digest(HERE/"mixed/external.jsonl.gz")==mixed["external_sha256"]
    professions=catalog();validate(base+public,professions)
    audit_shortcuts(base+public,output)
    tr,va,ts=[rowsplit(base,s) for s in ("train","validation","test")]
    ext_tr,ext_va,ext_ts=[rowsplit(public,s) for s in ("train","validation","test")]
    extra,dev=authored(professions,tr+ext_tr,va+ts+ext_va+ext_ts)
    # Previously introduced training-only additions, with exact-text and contextual overlap checks.
    held=va+ts+ext_va+ext_ts+dev
    known={fingerprint(r) for r in tr+extra+held+ext_tr};held_text={normalized(r["question"]) for r in held}
    # Use v2 group-preserving augment as a whole; exclude entire groups if any member collides.
    more=augment(tr,held+extra,professions)
    # v2 additions are already checked by augment; avoid mixing old hard augment here.
    training=tr+extra+more
    validate(training,professions)
    assert not ({fingerprint(r) for r in training}&{fingerprint(r) for r in held})
    assert not ({normalized(r["question"]) for r in extra+more}&held_text)
    write_rows(output/"augmentation-v3.jsonl.gz",extra+more)
    write_rows(output/"development-v3.jsonl.gz",dev)
    dump_json(output/"development-v3.json",dev)
    cal_idx,tune_idx,cg,tg=grouped_calibration(va)
    cal=[va[i] for i in cal_idx];tune=[va[i] for i in tune_idx]
    dump_json(output/"split-manifest.json",{"seed":SEED,"base":manifest["corpus_sha256"],"external":mixed["external_sha256"],
       "augmentation_sha256":digest(output/"augmentation-v3.jsonl.gz"),"development_sha256":digest(output/"development-v3.jsonl.gz"),
       "calibration_ids":[r["sample_id"] for r in cal],"tuning_ids":[r["sample_id"] for r in tune],
       "calibration_groups":cg,"tuning_groups":tg,"train":len(training),"dev":len(dev),"accepted":False})
    vec=FeatureUnion([
       ("question_char",TfidfVectorizer(preprocessor=question,analyzer="char_wb",ngram_range=(3,5),min_df=2,max_features=50000,dtype=np.float32,sublinear_tf=True)),
       ("question_word",TfidfVectorizer(preprocessor=question,ngram_range=(1,2),min_df=2,max_features=20000,dtype=np.float32)),
       ("history",TfidfVectorizer(preprocessor=history,analyzer="char_wb",ngram_range=(3,4),min_df=2,max_features=20000,dtype=np.float32)),
       ("signals",TfidfVectorizer(preprocessor=signals,token_pattern=r"(?u)\b\w+\b",dtype=np.float32))],
       transformer_weights={"question_char":1.,"question_word":1.,"history":.45,"signals":.65})
    start=time.perf_counter();X=vec.fit_transform([encode(r) for r in training]);train_vec_s=time.perf_counter()-start
    from scipy.sparse import vstack
    E=vec.transform([encode(r) for r in ext_tr]);XE=vstack([X,E],format="csr")
    xc=vec.transform([encode(r) for r in cal]);xt=vec.transform([encode(r) for r in tune])
    y=labels(training);ye=np.concatenate([y,labels(ext_tr)])
    w=np.concatenate([np.ones(len(training)),np.full(len(ext_tr),.005)])
    balance=np.bincount(ye,weights=w,minlength=3);w=w*w.sum()/(3*balance[ye])
    specs=[("field_svm_mixed",LinearSVC(random_state=SEED,max_iter=4000),True),
           ("field_svm_synthetic",LinearSVC(random_state=SEED,max_iter=4000,class_weight="balanced"),False),
           ("field_lr_mixed",LogisticRegression(random_state=SEED,max_iter=300),True),
           ("field_nb_mixed",ComplementNB(alpha=.5),True)]
    candidates=[]
    for name,m,use_ext in specs:
        start=time.perf_counter();m.fit(XE if use_ext else X,ye if use_ext else y,sample_weight=w if use_ext else None)
        seconds=time.perf_counter()-start
        assert list(m.classes_)==[0,1,2]
        calibrators=fit_calibrators(raw_scores(m,xc),labels(cal))
        raw=raw_scores(m,xt)
        losses={k:float(log_loss(labels(tune),calibrated(raw,k,calibrators),labels=[0,1,2])) for k in calibrators}
        method=min(losses,key=losses.get);p=calibrated(raw,method,calibrators)
        options=[]
        for ti in (.35,.5,.65,.8):
            for to in (.35,.5,.65,.8,.9):
                pred=decide_two(p,ti,to);s=metrics(tune,pred)
                # Hard minimum inherited. Proposed stricter targets remain separate.
                good=s["ood_recall"]>=.90 and s["relevant_false_reject"]<=.05 and s["relevant_missed"]<=.10
                rank=(good,s["macro_f1"],-s["relevant_false_reject"])
                options.append((rank,ti,to))
        rank,ti,to=max(options)
        val=report(tune,decide_two(p,ti,to),p)
        candidates.append((rank,name,m,calibrators,method,ti,to,{"fit_seconds":seconds,"calibration_log_loss_tune":losses,"tuning":val}))
        print("V3_VALIDATION",json.dumps({"model":name,"macro":val["macro_f1"],"ood":val["ood_recall"],"false_reject":val["relevant_false_reject"],"uncertain":val["uncertain_rate"],"calibration":method}),flush=True)
    winner=max(candidates,key=lambda x:x[0])
    sets={"known_test":ts,"known_hard_ood":[r for r in ts if r["intent"]=="hard_negative"],"weak_external":ext_ts,"development_v3":dev,"historical_development":development_challenge(professions)}
    transformed={k:vec.transform([encode(r) for r in rows]) for k,rows in sets.items()}
    comparisons={}
    for _,name,m,calibrators,method,ti,to,validation in candidates:
        evaluated={}
        for k,rows in sets.items():
            p=calibrated(raw_scores(m,transformed[k]),method,calibrators);pred=decide_two(p,ti,to)
            evaluated[k]=report(rows,pred,p)
            if k=="development_v3":
                evaluated["development_categories"]={cat:report([r for r in rows if r["intent"]==cat],pred[[i for i,r in enumerate(rows) if r["intent"]==cat]]) for cat in sorted({r["intent"] for r in rows})}
                evaluated["development_errors"]=[{"sample_id":r["sample_id"],"profession":r["profession_id"],"question":r["question"],"history":r["dialogue_history"],"expected":r["relevance_label"],"predicted":ALPHABETICAL_LABELS[int(x)],"confidence":float(p[i,int(x)])} for i,(r,x) in enumerate(zip(rows,pred)) if labels([r])[0]!=x]
        comparisons[name]={"selection":validation,"calibration":method,"threshold_in":ti,"threshold_ood":to,"results":evaluated}
        a=evaluated["known_test"];d=evaluated["development_v3"];h=evaluated["known_hard_ood"]
        print("V3_RESULT",json.dumps({"model":name,"known_macro":a["macro_f1"],"known_ood":a["ood_recall"],"hard_ood":h["ood_recall"],"known_false_reject":a["relevant_false_reject"],"dev_macro":d["macro_f1"],"dev_ood":d["ood_recall"],"dev_false_reject":d["relevant_false_reject"],"dev_recall_in":d["relevant_recall"],"dev_uncertain":d["uncertain_rate"],"dev_matrix":d["confusion_matrix"],"dev_ece":d["ece"]}),flush=True)
    old=Classifier(HERE/"mixed/results")
    old_scores={k:check_model(old.model,old.manifest,rows)[0] for k,rows in sets.items()}
    print("V3_BASELINE",json.dumps({k:{m:v[m] for m in ["macro_f1","ood_recall","relevant_false_reject","confusion_matrix"]} for k,v in old_scores.items()}),flush=True)
    _,name,m,calibrators,method,ti,to,_=winner
    artifact=output/"research-only.joblib";joblib.dump({"vectorizer":vec,"estimator":m,"calibrators":calibrators,"method":method,"threshold_in":ti,"threshold_out":to},artifact,compress=3)
    times=[]
    for r in dev*4:
        start=time.perf_counter();p=calibrated(raw_scores(m,vec.transform([encode(r)])),method,calibrators);decide_two(p,ti,to);times.append((time.perf_counter()-start)*1000)
    meta={"version":"ood-field-v3-research-"+digest(artifact)[:12],"sha256":digest(artifact),"accepted":False,
       "not_runtime_compatible":True,"base":manifest["corpus_sha256"],"external":mixed["external_sha256"],
       "split_manifest":digest(output/"split-manifest.json"),"code_commit":os.getenv("GITHUB_SHA"),"seed":SEED,
       "python":platform.python_version(),"sklearn":importlib.metadata.version("scikit-learn"),"preprocessing":"context-v3 field-separated",
       "vectorizer_fit_seconds":train_vec_s,"artifact_bytes":artifact.stat().st_size,"latency_ms":pct(times),
       "peak_rss_mib_process":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024,
       "development_n":len(dev),"augmentation_n":len(extra+more),"calibration_n":len(cal),"tuning_n":len(tune),
       "selection":"grouped validation only","independent_challenge":"blocked","winner":name}
    dump_json(output/"report.json",{"manifest":meta,"comparisons":comparisons,"previous":old_scores})
    print("V3_FINAL",json.dumps(meta),flush=True)
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--output",type=Path,required=True);run(p.parse_args().output)
