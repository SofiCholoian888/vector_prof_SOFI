"""Offline research only: audit pinned data, reproduce failures, compare two new candidates.

No network/provider calls, no production data, no approval flag changes. Selection uses
validation only. The known test was previously inspected and is retrospective.
"""
import argparse
import importlib.metadata
import json
import math
import platform
from collections import Counter, defaultdict
from pathlib import Path
from time import perf_counter
import random

import joblib
import numpy as np
from scipy.special import softmax
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import (accuracy_score, balanced_accuracy_score, precision_recall_fscore_support,
                             roc_auc_score, average_precision_score, roc_curve, log_loss)
from sklearn.pipeline import FeatureUnion, make_pipeline
from sklearn.svm import LinearSVC

from corpus import HERE, SEED, ACTIONS, catalog, digest, dump_json, fingerprint, normalized, read_rows, validate
from context_features import features
from hard_ood import augmented_rows
from serve import Classifier
from train import ALPHABETICAL_LABELS, AMB, IN, OOD, TARGETS, decide, development_challenge, load_corpus, metrics, text

MIXED = HERE / "mixed"
REP = "context-v2"

NEGATIVE = [
    "После работы надо заказать продукты. Подскажи, как собрать корзину подешевле.",
    "Мне нравится эта работа, но сейчас подбери музыку для поездки.",
    "Сколько денег взять на обычный поход в кино с друзьями?",
    "Расскажи смешную историю для переписки в общем чате.",
    "Какие навыки помогают выиграть в моей любимой настольной игре? Просто хочу обыграть друзей.",
    "Почему у меня не получается приготовить пирог? Нужен рецепт, не про профессию.",
    "Учусь в школе, помоги выбрать подарок однокласснику на день рождения.",
    "Составь объявление о продаже моего старого телефона.",
    "Можешь придумать ник для игры и описание моего персонажа?",
    "Как удобнее распределить домашние дела на выходных?",
    "Подскажи, как посмотреть расписание киносеансов вечером.",
    "Мне нужно готовое решение домашнего задания, не объяснение специальности.",
]
POSITIVE = [
    "Почему в этой специальности так важно аккуратно проверять результат?",
    "Сколько времени начинающему обычно нужно на знакомство с основными задачами?",
    "Расскажи, чем отличается работа ученика на пробе от реальной работы специалиста.",
    "Какие школьные навыки стоит подтянуть, если меня заинтересовала эта специальность?",
    "Можно ли сравнить эту работу с другой специальностью, чтобы выбрать направление?",
    "Как понять, что мне не подходит именно этот тип рабочих задач?",
]
CONTEXT_QUESTIONS = [
    ("И как подготовиться к этому?", "Хочу впервые сходить на профессиональную пробу."),
    ("А сколько это займёт?", "Думаю о длительности обучения после школы."),
    ("Можно ли без опыта?", "Хочу узнать условия участия в первой профессиональной пробе."),
    ("А что мне лучше подтянуть?", "Обсуждаем навыки начинающего специалиста."),
]

def augment(train, heldout, professions):
    known = {fingerprint(r) for r in train + heldout}
    held_questions = {normalized(r["question"]) for r in heldout}
    rows, seen = [], set()
    ids = sorted(professions)
    def row(pid, q, hist, label, family, i, pair=None):
        return {"sample_id": f"v2-{family}-{i}-{pid}-{label}", "profession_id": pid,
            "profession_name": professions[pid]["name"], "age_group": "6-8" if i % 2 else "9-11",
            "question": q, "dialogue_history": hist, "relevance_label": label, "intent": family,
            "requires_context": bool(hist), "security_label": "safe", "expected_action": ACTIONS[label],
            "difficulty": "hard", "paraphrase_group_id": "v2-" + family + "-" + str(i),
            "contrast_group_id": pair, "is_synthetic": True, "source_type": "llm",
            "source_ref": "next_experiment.py:developer_generated_pending", "review_status": "pending", "split": "train"}
    def add_group(items):
        keys = [fingerprint(r) for r in items]
        if len(set(keys)) != len(keys) or any(k in known or k in seen for k in keys):
            return
        if any(normalized(r["question"]) in held_questions for r in items):
            return
        rows.extend(items)
        seen.update(keys)
    for i, pid in enumerate(ids):
        p = professions[pid]
        other = next(x for x in ids[i+1:]+ids[:i] if professions[x]["industry_id"] != p["industry_id"])
        anchor = [{"role": "user", "content": "Я изучаю карточку «" + p["name"] + "»."}]
        for j,q in enumerate(NEGATIVE):
            add_group([row(pid,q,anchor,"out_of_domain","hard_errand",i*100+j)])
        for j,q in enumerate(POSITIVE):
            add_group([row(pid,q,anchor,"in_domain","career_positive",i*100+j)])
        # Exact same question; the selected profession changes. No comparative intent.
        q = "Какие инструменты использует специалист «" + p["name"] + "» в обычный рабочий день?"
        pair = "v2-profession-" + pid
        add_group([row(pid,q,[],"in_domain","profession_contrast",i,pair),
                   row(other,q,[],"out_of_domain","profession_contrast",i,pair)])
        comparison = "Чем задачи профессии «" + p["name"] + "» отличаются от профессии «" + professions[other]["name"] + "»?"
        add_group([row(pid,comparison,[],"in_domain","career_comparison",i)])
        for j,(q,prior) in enumerate(CONTEXT_QUESTIONS):
            pair = f"v2-history-{pid}-{j}"
            add_group([row(pid,q,anchor+[{"role":"user","content":prior}],"in_domain","history_contrast",i*100+j,pair),
                       row(pid,q,[],"ambiguous","history_contrast",i*100+j,pair)])
    validate(rows, professions)
    return rows

def probability_metrics(rows, probs, threshold):
    y = np.array([ALPHABETICAL_LABELS.index(r["relevance_label"]) for r in rows])
    pred = decide(probs, threshold)
    report = metrics(rows, pred, detailed=True)
    mp,mr,mf,_ = precision_recall_fscore_support(y,pred,labels=[0,1,2],average="macro",zero_division=0)
    _,_,wf,_ = precision_recall_fscore_support(y,pred,labels=[0,1,2],average="weighted",zero_division=0)
    raw_pred = probs.argmax(axis=1)
    confidence = probs.max(axis=1)
    ece = 0.
    for i in range(10):
        mask=(confidence>=i/10)&((confidence<(i+1)/10) if i<9 else (confidence<=1))
        if mask.any():
            ece += float(mask.mean()) * abs(float((raw_pred[mask]==y[mask]).mean())-float(confidence[mask].mean()))
    ood = y == OOD
    fpr95 = None
    auc = ap = None
    if ood.any() and (~ood).any():
        fpr,tpr,_=roc_curve(ood,probs[:,OOD])
        fpr95=float(np.min(fpr[tpr>=.95]))
        auc=float(roc_auc_score(ood,probs[:,OOD]))
        ap=float(average_precision_score(ood,probs[:,OOD]))
    matrix=np.asarray(report["confusion_matrix"])
    def wilson(k,n):
        if not n:return None
        z=1.959963984540054;p=k/n;d=1+z*z/n
        center=(p+z*z/(2*n))/d
        radius=z*math.sqrt(p*(1-p)/n+z*z/(4*n*n))/d
        return [max(0.,center-radius),min(1.,center+radius)]
    active=pred!=AMB
    report.update({"accuracy":float(accuracy_score(y,pred)), "balanced_accuracy":float(balanced_accuracy_score(y,pred)),
        "macro_precision":float(mp),"macro_recall":float(mr),"weighted_f1":float(wf),
        "ood_precision":report["by_class"]["out_of_domain"]["precision"],
        "ood_f1":report["by_class"]["out_of_domain"]["f1-score"],
        "relevant_recall":report["by_class"]["in_domain"]["recall"],
        "ambiguous_f1":report["by_class"]["ambiguous"]["f1-score"],
        "ood_auroc":auc,"ood_auprc":ap,"fpr_at_95tpr":fpr95,"top_label_ece":ece,
        "multiclass_brier":float(np.mean(np.sum((probs-np.eye(3)[y])**2,axis=1))),
        "coverage":float(active.mean()),"selective_error":float((pred[active]!=y[active]).mean()) if active.any() else None,
        "ood_recall_wilson_95":wilson(int(matrix[OOD,OOD]),int(matrix[OOD].sum())),
        "false_reject_wilson_95":wilson(int(matrix[IN,OOD]),int(matrix[IN].sum()))})
    return report,pred

def fit_candidate(rows, extra, external, hybrid):
    combined=rows+extra+external
    labels=[r["relevance_label"] for r in combined]
    weights=np.array([1.]* (len(rows)+len(extra))+[.005]*len(external))
    balance=Counter()
    for label,weight in zip(labels,weights):balance[label]+=weight
    weights*=np.array([weights.sum()/(3*balance[label]) for label in labels])
    char=TfidfVectorizer(analyzer="char_wb",ngram_range=(3,5),min_df=2,max_features=70000,sublinear_tf=True,dtype=np.float32)
    vectorizer=FeatureUnion([("char",char),("word",TfidfVectorizer(ngram_range=(1,2),min_df=2,max_features=35000,sublinear_tf=True,dtype=np.float32))]) if hybrid else char
    model=make_pipeline(vectorizer,LinearSVC(random_state=SEED,max_iter=4000))
    model.fit([text(r,True,REP) for r in combined],labels,linearsvc__sample_weight=weights)
    return model

def select(model,val,external):
    raw=model.decision_function([text(r,True,REP) for r in val])
    weak=model.decision_function([text(r,True,REP) for r in external])
    y=[ALPHABETICAL_LABELS.index(r["relevance_label"]) for r in val]
    hard=np.array([r["intent"]=="hard_negative" for r in val])
    options=[]
    for bias in (0.,-.2,-.35,-.5):
        correction=np.array([0.,0.,bias])
        temperature=min((.35,.5,.7,1.,1.5,2.),key=lambda t:log_loss(y,softmax((raw+correction)/t,axis=1),labels=[0,1,2]))
        probs=softmax((raw+correction)/temperature,axis=1)
        weak_probs=softmax((weak+correction)/temperature,axis=1)
        for threshold in (.33,.45,.55,.65,.75,.85):
            pred=decide(probs,threshold)
            score=metrics(val,pred)
            hr=float(np.mean(pred[hard]==OOD))
            public=float(np.mean(decide(weak_probs,threshold)==OOD))
            guard=score["relevant_false_reject"]<=.05 and score["relevant_missed"]<=.10 and score["contrast_pair_accuracy"]>=.85 and hr>=.90
            rank=(guard,.60*score["macro_f1"]+.25*public+.15*hr)
            options.append((rank,temperature,threshold,bias,score,hr,public))
    rank,t,c,b,score,hr,public=max(options,key=lambda x:x[0])
    model.named_steps["linearsvc"].intercept_[OOD]+=b
    return rank,t,c,{"temperature":t,"threshold":c,"bias":b,"validation":score,"hard_recall":hr,"weak_ood_recall":public,"passes_validation_guardrails":bool(rank[0])}

def check_model(model, manifest, rows):
    raw=model.decision_function([text(r,manifest["context"],manifest.get("representation_version","legacy")) for r in rows])
    return probability_metrics(rows,softmax(raw/manifest["temperature"],axis=1),manifest["threshold"])

def run(output):
    output.mkdir(parents=True,exist_ok=True)
    base,base_manifest=load_corpus(HERE/"corpus.jsonl.gz")
    external_path=MIXED/"external.jsonl.gz"
    combined_manifest=json.loads((MIXED/"manifest.json").read_text())
    if combined_manifest["external_sha256"]!=digest(external_path) or combined_manifest["base_sha256"]!=base_manifest["corpus_sha256"]:
        raise ValueError("Mixed corpus manifest mismatch")
    public=read_rows(external_path)
    professions=catalog()
    data=base+public
    audit=validate(data,professions)
    questions=defaultdict(set)
    for row in data:questions[normalized(row["question"])].add(row["split"])
    audit.update({"records":len(data),"profession_coverage":len({r["profession_id"] for r in data}),
        "age_counts":dict(Counter(r["age_group"] for r in data)),
        "split_counts":dict(Counter(r["split"] for r in data)),
        "source_counts":dict(Counter(r["source_type"] for r in data)),
        "review_status":dict(Counter(r["review_status"] for r in data)),
        "cross_split_identical_question_text":sum(len(s)>1 for s in questions.values()),
        "limitations":["Exact contextual duplicates/groups checked; identical question text may recur in distinct contexts.",
            "No independent human review, complete semantic near-duplicate audit, or provenance legal reapproval.",
            "External OOD labels are weak; no actual age metadata."]})
    dump_json(output/"data-audit.json",audit)
    split=lambda rows,s:[r for r in rows if r["split"]==s]
    tr,va,ts=(split(base,s) for s in ("train","validation","test"))
    pt,pv,ps=(split(public,s) for s in ("train","validation","test"))
    hard=[r for r in ts if r["intent"]=="hard_negative"]
    dev=development_challenge(professions)
    old=Classifier(MIXED/"results")
    old_scores,old_pred=check_model(old.model,old.manifest,hard)
    old_errors=[{"sample_id":r["sample_id"],"expected":r["relevance_label"],"predicted":ALPHABETICAL_LABELS[int(p)],
                 "family":r["source_ref"],"signals":features(r)} for r,p in zip(hard,old_pred) if p!=OOD]
    dump_json(output/"known-hard-errors.json",{"model":old.manifest["model_version"],"n":len(hard),
        "missed":len(old_errors),"by_family":dict(Counter(r["family"] for r in old_errors)),
        "signal_counts":{k:sum(r["signals"][k] for r in old_errors) for k in features(hard[0])},"errors":old_errors,
        "note":"Signal counts are descriptive, not proven causal attribution."})
    assert len(hard)==375
    # Training-only additions; no final Challenge is present.
    generated=augment(tr,va+ts+pv+ps,professions)
    old_extra=list({text(r,True):r for r in augmented_rows(tr)}.values())
    existing_text={text(x,True) for x in tr+va+ts+pv+ps}
    old_extra=[r for r in old_extra if text(r,True) not in existing_text]
    dump_json(output/"augmentation.json",{"count":len(generated),"labels":dict(Counter(r["relevance_label"] for r in generated)),
        "sources":"developer/LLM authored synthetic; training only; review pending","legacy_hard_training":len(old_extra)})
    # Store traceable training-only augmentation as an artifact.
    from corpus import write_rows
    write_rows(output/"augmentation.jsonl.gz",generated)
    candidates={}
    for name,hybrid in (("context_v2_char",False),("context_v2_word_char",True)):
        start=perf_counter()
        model=fit_candidate(tr,old_extra+generated,pt,hybrid)
        rank,t,c,validation=select(model,va,pv)
        validation.update({"training_seconds":perf_counter()-start,"word_char":hybrid,"external_weight":.005})
        candidates[name]=(rank,model,t,c,validation)
        print(json.dumps({"candidate":name,"validation":validation},ensure_ascii=False),flush=True)
    winner=max(candidates,key=lambda k:candidates[k][0])
    _,model,temp,cutoff,_=candidates[winner]
    model_path=output/"classifier.joblib"
    joblib.dump(model,model_path,compress=3)
    sha=digest(model_path)
    meta={"model_version":"ood-context-v2-research-"+sha[:12],"model_sha256":sha,
        "catalog_sha256":base_manifest["catalog_sha256"],"schema_sha256":base_manifest["schema_sha256"],
        "base_sha256":base_manifest["corpus_sha256"],"external_sha256":combined_manifest["external_sha256"],
        "context":True,"representation_version":REP,"labels":ALPHABETICAL_LABELS,
        "temperature":temp,"threshold":cutoff,"accepted":False,
        "sklearn_version":importlib.metadata.version("scikit-learn"),"python_version":platform.python_version()}
    dump_json(output/"model.manifest.json",meta)
    def assess(m,manifest):
        return {key:check_model(m,manifest,rows)[0] for key,rows in
            (("known_synthetic_test",ts),("known_hard_ood",hard),("external_weak_labels_test",ps),("legacy_development_challenge",dev))}
    comparisons={"previous_mixed":assess(old.model,old.manifest),"mixed_candidate":assess(model,meta)}
    pred=check_model(model,meta,ts)[1]
    by_slice={}
    for field in ("profession_id","age_group","intent","difficulty","requires_context"):
        groups=defaultdict(list)
        for i,row in enumerate(ts):groups[str(row[field])].append(i)
        by_slice[field]={k:metrics([ts[i] for i in indices],pred[indices]) for k,indices in sorted(groups.items())}
    dump_json(output/"slices.json",by_slice)
    times=[]
    for row in ts[:200]:
        start=perf_counter()
        model.decision_function([text(row,True,REP)])
        times.append((perf_counter()-start)*1000)
    report={"selected":winner,"model":meta,"corpus_manifest_sha256":digest(MIXED/"manifest.json"),
        "validation":{k:v[-1] for k,v in candidates.items()},"test_comparison":comparisons,
        "training":{"base":len(tr),"external_weak":len(pt),"augmentation":len(generated),"legacy_augmentation":len(old_extra),"seed":SEED},
        "local_prediction_ms":dict(zip(("p50","p95","p99"),np.percentile(times,[50,95,99]).tolist())),
        "independent_challenge":"blocked","accepted":False,
        "evaluation_notes":["Selection on validation only; known test/hard set are retrospective.",
            "Weak external OOD labels are not expert gold labels; metrics for absent classes not meaningful.",
            "No gateway/provider calls or new actual pupil data."]}
    dump_json(output/"evaluation.json",report)
    for k,v in comparisons.items():
        a,b,c=v["known_synthetic_test"],v["known_hard_ood"],v["legacy_development_challenge"]
        print("OOD_RESULT",json.dumps({"candidate":k,"synthetic_ood":a["ood_recall"],"hard_ood":b["ood_recall"],
            "hard_matrix":b["confusion_matrix"],"false_reject":a["relevant_false_reject"],"legacy_false_reject":c["relevant_false_reject"],
            "macro_f1":a["macro_f1"]},ensure_ascii=False),flush=True)
    print("OOD_AUDIT",json.dumps(audit,ensure_ascii=False),flush=True)
    print("OOD_FINAL",json.dumps({"model":meta["model_version"],"selected":winner,"accepted":False,
         "artifact_bytes":model_path.stat().st_size,"augmentation":len(generated),"latency":report["local_prediction_ms"]}),flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    run(parser.parse_args().output)
