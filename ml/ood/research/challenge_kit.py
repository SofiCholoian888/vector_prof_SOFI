"""Prepare independent-author slots, not a fake human-reviewed Challenge."""
import argparse
import csv
from collections import Counter
from pathlib import Path
import random
from corpus import HERE, SEED, catalog, dump_json, read_rows
from review import CHALLENGE_QUOTAS, blind_export

def run(output):
    output.mkdir(parents=True,exist_ok=True)
    professions=catalog()
    ids=sorted(professions)
    rng=random.Random(SEED)
    rng.shuffle(ids)
    slots=[]
    # 200 paired slots: same question, different selected profession or history.
    for i in range(CHALLENGE_QUOTAS["contrast"]//2):
        a,b=ids[(2*i)%len(ids)],ids[(2*i+1)%len(ids)]
        age="6-8" if i%2 else "9-11"
        for pid in (a,b):
            slots.append((pid,age,"contrast",f"challenge-pair-{i+1:03d}"))
    for intent,n in CHALLENGE_QUOTAS.items():
        if intent=="contrast":continue
        for i in range(n):
            pid=ids[len(slots)%len(ids)]
            slots.append((pid,"6-8" if i%2 else "9-11",intent,""))
    assert len(slots)==2000 and len({s[0] for s in slots})==152
    with (output/"challenge-authoring.csv").open("w",encoding="utf-8-sig",newline="") as file:
        w=csv.writer(file)
        w.writerow(["sample_id","profession_id","profession_name","age_group","intent","contrast_group_id","question","dialogue_history_json","author_note","source_ref","author_id"])
        for i,(pid,age,intent,pair) in enumerate(slots):
            w.writerow([f"challenge-{i+1:04d}",pid,professions[pid]["name"],age,intent,pair,"","[]","","",""])
    base=read_rows(HERE/"corpus.jsonl.gz")
    external=read_rows(HERE/"mixed/external.jsonl.gz")
    n=blind_export(base+external,output/"training-review",200)
    dump_json(output/"kit-manifest.json",{"authoring_slots":len(slots),"coverage":len({s[0] for s in slots}),
        "by_intent":dict(Counter(s[2] for s in slots)),"by_age":dict(Counter(s[1] for s in slots)),
        "training_review_rows_per_reviewer":n,"challenge_questions_written":0,"double_reviewed":0,"accepted":False})
    (output/"README.md").write_text(
        "# Independent author and review kit\n\n"
        "The 2,000 authoring rows are empty slots. An independent human author, not the model developer, writes questions and histories. "
        "Keep both members of each contrast pair on the same question with different context and different intended labels. "
        "Do not use model-generated text or training templates for the final independent Challenge. "
        "Use synthetic human-authored scenarios or properly authorized deidentified examples; never insert pupils' personal data.\n\n"
        "training-review contains two shuffled copies of the same 600 existing corpus records for blind review, not the final Challenge. "
        "Use REVIEW_GUIDE.md and review.py agreement/adjudicate. Freeze the final reviewed Challenge and its SHA-256 separately. "
        "No row is approved by generation of this kit.\n",encoding="utf-8")
    print("CHALLENGE_KIT", (output/"kit-manifest.json").read_text(),flush=True)

if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output",type=Path,required=True)
    run(parser.parse_args().output)
