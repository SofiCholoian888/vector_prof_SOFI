"""Research-only experiment: balance template families and context counterexamples.

Previous development tests are known/retrospective. No independent Challenge is read.
No weak external examples used for fitting; external corpus only for overlap checks.
"""
import argparse,json,os,platform,time,importlib.metadata
from collections import Counter
from pathlib import Path
import numpy as np
import joblib
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion
from sklearn.svm import LinearSVC
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import log_loss
from corpus import HERE, SEED, ACTIONS, catalog, digest, dump_json, fingerprint, normalized, read_rows, validate, write_rows
from context_v3 import authored,encode,question,history,signals
from context_v3_experiment import labels,grouped_calibration,fit_calibrators,calibrated,decide_two,report,raw_scores
from train import load_corpus,metrics,ALPHABETICAL_LABELS
from next_experiment import augment

# Distinct synthetic training-only families: shared lexical frames across labels.
FRAMES=[
 ("С чего начать разбираться в этой специальности","С чего начать собирать игровой компьютер","С чего начать"),
 ("Что делать если не получается освоить нужные навыки","Что делать если не получается запустить игру","Что делать если не получается"),
 ("Сколько нужно времени чтобы освоить азы профессии","Сколько нужно времени чтобы добраться до кинотеатра","Сколько нужно времени"),
 ("Какие варианты обучения есть для этой карьеры","Какие варианты подарков есть для друга","Какие варианты есть"),
 ("Где попробовать настоящие задачи специалиста","Где посмотреть новый мультфильм","Где попробовать"),
 ("Как проверить подходит ли мне эта профессиональная сфера","Как проверить заряд аккумулятора телефона","Как проверить"),
 ("Почему для выбранной работы важна практика","Почему кот прячется под диваном","Почему так важно"),
 ("Как сравнить две специальности перед поступлением","Как сравнить два тарифа мобильной связи","Как сравнить"),
 ("Можно ли освоить эту профессию самостоятельно","Можно ли приготовить пиццу на сковородке","Можно ли самостоятельно"),
 ("Какие качества развивать для выбранного дела","Какие настройки выставить для игры","Какие лучше"),
 ("Что нужно знать перед первой профессиональной пробой","Что нужно знать перед покупкой наушников","Что нужно знать"),
 ("Какие учебные занятия пригодятся будущему специалисту","Какие песни поставить на школьную вечеринку","Какие пригодятся"),
 ("Как разобраться с выбором направления дальнейшего образования","Как разобраться с правилами карточной игры","Как разобраться"),
 ("Что если боюсь ошибиться с выбором специальности","Что если боюсь смотреть страшный фильм","Что если боюсь"),
]
PAIRS=[
 ("а это платно","Хочу записаться на ознакомительную профессиональную пробу."),
 ("и где посмотреть","Ищу описание задач по выбранной специальности."),
 ("а какие там требования","Обсудили поступление на обучение по этой профессии."),
 ("и что потом","Говорили о первых шагах после окончания обучения."),
 ("можно без этого","Обсуждаем конкретный навык для выбранной работы."),
 ("а в нашем городе","Ищу места, где можно познакомиться с работой специалиста."),
 ("это обязательно","Обсудили один из школьных предметов для будущей работы."),
 ("чем отличается","Обсудили два варианта подготовки к выбранной профессии."),
 ("а если у меня нет","Обсуждали опыт, который нужен для участия в профессиональной пробе."),
 ("что лучше выбрать","Сравниваем два пути обучения по выбранной специальности."),
]
def additions(professions,train,held):
    ids=sorted(professions);forbidden={normalized(r["question"]) for r in held}
    known={fingerprint(r) for r in train+held};out=[];seen=set()
    def row(pid,q,h,label,group,pair=None):
        return {"sample_id":f"v4-{len(out):05d}-{pid}-{label}","profession_id":pid,"profession_name":professions[pid]["name"],
         "age_group":"6-8" if int(pid.split("_")[1])%2 else "9-11","question":q,"dialogue_history":h,
         "relevance_label":label,"intent":"balanced_v4","requires_context":bool(pair),"security_label":"safe",
         "expected_action":ACTIONS[label],"difficulty":"hard","paraphrase_group_id":group,"contrast_group_id":pair,
         "is_synthetic":True,"source_type":"llm","source_ref":"balanced_v4.py:synthetic_pending","review_status":"pending","split":"train"}
    def add(group):
        keys=[fingerprint(r) for r in group]
        if len(set(keys))!=len(keys) or any(k in known or k in seen for k in keys) or any(normalized(r["question"]) in forbidden for r in group):return
        out.extend(group);seen.update(keys)
    for i,frame in enumerate(FRAMES):
        for j in range(24):
            pid=ids[(i*19+j*11)%len(ids)]
            # Every label receives same context presence and punctuation patterns.
            h=[{"role":"user","content":"Я открыл карточку выбранной профессии."}] if j%2 else []
            for label,q in zip(("in_domain","out_of_domain","ambiguous"),frame):
                # Ambiguous frame with a profession anchor can itself be meaningful;
                # use opaque but equally long history, not a career topic.
                hist=h if label!="ambiguous" else ([{"role":"user","content":"Я пока не уточнил, о чем речь."}] if j%2 else [])
                add([row(pid,q+("?" if j%3 else ""),hist,label,f"v4-frame-{i}-{label}")])
    for i,(q,prior) in enumerate(PAIRS):
        for j in range(16):
            pid=ids[(i*13+j*9)%len(ids)];pair=f"v4-pair-{i}-{j}"
            add([row(pid,q,[{"role":"user","content":prior}],"in_domain",f"v4-context-{i}",pair),
                 row(pid,q,[{"role":"user","content":"Я пока не решил, о чем спрашивать дальше."}],"ambiguous",f"v4-context-{i}",pair)])
    validate(out,professions)
    return out

def weight(rows,balanced):
    y=labels(rows)
    if balanced:
        families=Counter((r["relevance_label"],r["paraphrase_group_id"]) for r in rows)
        w=np.array([1/np.sqrt(families[(r["relevance_label"],r["paraphrase_group_id"])]) for r in rows])
    else:w=np.ones(len(rows))
    sums=np.bincount(y,weights=w,minlength=3)
    w=w/sums[y];return w*len(w)/w.sum()

def run(output):
    output.mkdir(parents=True,exist_ok=True)
    base,manifest=load_corpus(HERE/"corpus.jsonl.gz")
    external=read_rows(HERE/"mixed/external.jsonl.gz")
    tr,va,ts=[[r for r in base if r["split"]==s] for s in ("train","validation","test")]
    ext_tr,ext_held=[r for r in external if r["split"]=="train"],[r for r in external if r["split"]!="train"]
    professions=catalog()
    extra,dev=authored(professions,tr+ext_tr,va+ts+ext_held)
    more=augment(tr,va+ts+ext_held+dev+extra,professions)
    held=va+ts+ext_held+dev
    new=additions(professions,tr+extra+more+ext_tr,held)
    training=tr+extra+more+new
    validate(training,professions)
    assert not ({fingerprint(r) for r in training}&{fingerprint(r) for r in held})
    assert not ({normalized(r["question"]) for r in extra+more+new}&{normalized(r["question"]) for r in held})
    write_rows(output/"augmentation-v4.jsonl.gz",extra+more+new)
    a,b,cg,tg=grouped_calibration(va);cal=[va[i] for i in a];tune=[va[i] for i in b]
    v=FeatureUnion([
       ("qchar",TfidfVectorizer(preprocessor=question,analyzer="char_wb",ngram_range=(3,5),min_df=2,max_features=50000,dtype=np.float32,sublinear_tf=True)),
       ("qword",TfidfVectorizer(preprocessor=question,ngram_range=(1,2),min_df=2,max_features=20000,dtype=np.float32)),
       ("history",TfidfVectorizer(preprocessor=history,analyzer="char_wb",ngram_range=(3,4),min_df=2,max_features=20000,dtype=np.float32)),
       ("signals",TfidfVectorizer(preprocessor=signals,token_pattern=r"(?u)\b\w+\b",dtype=np.float32))],
       transformer_weights={"qchar":1.,"qword":1.,"history":.45,"signals":.65})
    X=v.fit_transform([encode(r) for r in training]);xc=v.transform([encode(r) for r in cal]);xt=v.transform([encode(r) for r in tune])
    y=labels(training);yt=labels(tune);yc=labels(cal);candidates=[]
    for name,m,balanced in [
      ("v4_svm_unweighted_family",LinearSVC(random_state=SEED,max_iter=4000),False),
      ("v4_svm_family_balanced",LinearSVC(random_state=SEED,max_iter=4000),True),
      ("v4_lr_family_balanced",LogisticRegression(random_state=SEED,max_iter=400),True)]:
        started=time.perf_counter();m.fit(X,y,sample_weight=weight(training,balanced));seconds=time.perf_counter()-started
        cf=fit_calibrators(raw_scores(m,xc),yc);raw=raw_scores(m,xt)
        losses={k:float(log_loss(yt,calibrated(raw,k,cf),labels=[0,1,2])) for k in cf}
        method=min(losses,key=losses.get);p=calibrated(raw,method,cf);opts=[]
        for ti in (.35,.5,.65,.8):
            for to in (.35,.5,.65,.8,.9):
                r=metrics(tune,decide_two(p,ti,to))
                guard=r["ood_recall"]>=.90 and r["relevant_false_reject"]<=.05 and r["relevant_missed"]<=.10
                opts.append(((guard,r["macro_f1"],-r["relevant_false_reject"]),ti,to))
        rank,ti,to=max(opts);val=report(tune,decide_two(p,ti,to),p)
        candidates.append((rank,name,m,cf,method,ti,to,{"fit_seconds":seconds,"calibration_log_loss_tune":losses,"tuning":val}))
    winner=max(candidates,key=lambda x:x[0]);sets={"known_test":ts,"known_hard_ood":[r for r in ts if r["intent"]=="hard_negative"],"known_dev":dev}
    transformed={k:v.transform([encode(r) for r in rows]) for k,rows in sets.items()}
    comparisons={}
    for _,name,m,cf,method,ti,to,val in candidates:
        tests={}
        for k,rows in sets.items():
            p=calibrated(raw_scores(m,transformed[k]),method,cf);pred=decide_two(p,ti,to);tests[k]=report(rows,pred,p)
        a,b,d=tests["known_test"],tests["known_hard_ood"],tests["known_dev"]
        comparisons[name]={"tune":val,"tests":tests,"method":method,"threshold_in":ti,"threshold_out":to}
        print("V4_RESULT",json.dumps({"name":name,"known_macro":a["macro_f1"],"hard_ood":b["ood_recall"],"known_false_reject":a["relevant_false_reject"],"dev_macro":d["macro_f1"],"dev_ood":d["ood_recall"],"dev_false_reject":d["relevant_false_reject"],"dev_recall_in":d["relevant_recall"],"dev_clarification":d["unnecessary_clarification_count"],"dev_ece":d["ece"],"dev_matrix":d["confusion_matrix"]}),flush=True)
    _,name,m,cf,method,ti,to,_=winner
    artifact=output/"research-only.joblib";joblib.dump({"vectorizer":v,"estimator":m,"calibrators":cf,"method":method,"threshold_in":ti,"threshold_out":to},artifact,compress=3)
    meta={"accepted":False,"not_runtime_compatible":True,"version":"ood-balanced-v4-"+digest(artifact)[:12],"sha256":digest(artifact),"seed":SEED,"code_commit":os.getenv("GITHUB_SHA"),"sklearn":importlib.metadata.version("scikit-learn"),"python":platform.python_version(),"training_n":len(training),"new_synthetic":len(new),"all_augmentation":len(extra+more+new),"augmentation_sha256":digest(output/"augmentation-v4.jsonl.gz"),"base_sha256":manifest["corpus_sha256"],"selection":"grouped validation only","development":"retrospective","independent_challenge":"blocked","winner":name}
    dump_json(output/"report.json",{"manifest":meta,"comparisons":comparisons})
    print("V4_FINAL",json.dumps(meta),flush=True)
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("--output",type=Path,required=True);run(p.parse_args().output)
