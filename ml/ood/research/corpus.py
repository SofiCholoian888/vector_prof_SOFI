"""Build the draft corpus from the repository's canonical catalog."""
import argparse
import gzip
import hashlib
import json
import random
import re
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

from jsonschema import Draft202012Validator

from scenarios import AMBIGUOUS, NEGATIVE, RELEVANT, SUPPLEMENT, TOPICS

HERE = Path(__file__).resolve().parent
CATALOG = HERE.parents[2] / "backend/data/export/navigator.json"
SCHEMA = HERE / "schema.json"
SEED = 27
LABELS = ["in_domain", "out_of_domain", "ambiguous"]
ACTIONS = dict(zip(LABELS, ["answer", "redirect", "clarify"]))
QUOTAS = dict(zip(LABELS, [25000, 17500, 7500]))
NEG_QUOTAS = dict(zip(NEGATIVE, [2500, 2000, 2000, 1500, 2000, 2000, 2500, 3000]))
AMB_QUOTAS = dict(zip(AMBIGUOUS, [2000, 1500, 1000, 1500, 1500]))
SPLITS = ["train", "validation", "test"]
FOLLOWUPS = [
    "А как это проверить заранее?", "И с чего тогда начать?", "Где об этом почитать?",
    "А что об этом спросить?", "Что ещё сравнить?", "А как это попробовать?",
    "И что потом делать?", "Где искать такую возможность?",
]
OPAQUE_HISTORY = [
    "Я пока не решил, что обсудить.", "Я вернусь, когда сформулирую вопрос.",
    "Я пока не уточняю, о чём речь.", "Давай начнём новый разговор.",
]


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def dump_json(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def catalog():
    rows = json.loads(CATALOG.read_text(encoding="utf-8"))["professions"]
    result = {p["profession_id"]: p for p in rows}
    if len(rows) != 152 or len(result) != len(rows):
        raise ValueError("Expected 152 distinct professions in Data Freeze 1")
    return result


def normalized(text):
    chars = unicodedata.normalize("NFKC", text).casefold().replace("ё", "е")
    return " ".join(re.findall(r"\w+", chars))


def fingerprint(row):
    return (
        row["profession_id"],
        normalized(row["question"]),
        tuple((turn["role"], normalized(turn["content"])) for turn in row["dialogue_history"]),
    )


def split_for(form):
    return {6: "validation", 7: "test"}.get(form, "train")


def dialog(user, answer=None):
    turns = [{"role": "user", "content": user}]
    if answer:
        turns.append({"role": "assistant", "content": answer})
    return turns


def validate(rows, professions, *, check_quota=False):
    checker = Draft202012Validator(json.loads(SCHEMA.read_text(encoding="utf-8")))
    groups, texts, contrast, ids = {}, {}, defaultdict(list), set()
    totals = Counter()
    for row in rows:
        checker.validate(row)
        sample_id = row["sample_id"]
        if sample_id in ids:
            raise ValueError(f"Duplicate ID: {sample_id}")
        ids.add(sample_id)
        if professions.get(row["profession_id"], {}).get("name") != row["profession_name"]:
            raise ValueError(f"Profession ID/name mismatch: {sample_id}")
        key = fingerprint(row)
        if key in texts:
            reason = "Conflicting labels" if texts[key] != row["relevance_label"] else "Exact contextual duplicate"
            raise ValueError(f"{reason}: {sample_id}")
        texts[key] = row["relevance_label"]
        for field in ("paraphrase_group_id", "contrast_group_id"):
            if group := row[field]:
                group_key = (field, group)
                if groups.setdefault(group_key, row["split"]) != row["split"]:
                    raise ValueError(f"Group split leakage: {group}")
        if group := row["contrast_group_id"]:
            contrast[group].append(row)
        expected = {"unsafe": "safety_support", "prompt_injection": "block"}.get(
            row["security_label"], ACTIONS[row["relevance_label"]]
        )
        if row["expected_action"] != expected:
            raise ValueError(f"Inconsistent action: {sample_id}")
        totals[row["relevance_label"]] += 1
    for group, members in contrast.items():
        if len(members) != 2 or len({m["relevance_label"] for m in members}) != 2:
            raise ValueError(f"Invalid contrast pair: {group}")
        if len({normalized(m["question"]) for m in members}) != 1:
            raise ValueError(f"Contrast pair has different questions: {group}")
    if check_quota:
        if totals != QUOTAS or {r["profession_id"] for r in rows} != set(professions):
            raise ValueError(f"Corpus quota or catalog coverage mismatch: {totals}")
    return {"rows": len(ids), "labels": dict(totals), "contrast_pairs": len(contrast),
            "exact_context_duplicates": 0, "conflicting_context_labels": 0, "group_split_overlaps": 0}


def build():
    rng = random.Random(SEED)
    professions = catalog()
    entries = list(professions.values())
    peers = defaultdict(list)
    for p in entries:
        peers[p["industry_id"]].append(p)
    rows, seen = [], set()

    def add(p, question, history, label, intent, group, form, contrast=None, needs_context=False):
        row = {
            "sample_id": f"ood-{len(rows)+1:05d}", "profession_id": p["profession_id"],
            "profession_name": p["name"], "age_group": "6-8",
            "question": question, "dialogue_history": history, "relevance_label": label,
            "intent": intent, "requires_context": needs_context,
            "security_label": "safe", "expected_action": ACTIONS[label],
            "difficulty": "hard" if needs_context or label == "ambiguous" else "standard",
            "paraphrase_group_id": group, "contrast_group_id": contrast,
            "is_synthetic": True, "source_type": "scenario_template",
            "source_ref": f"scenarios.py:{intent}:{form}", "review_status": "pending",
            "split": split_for(form),
        }
        key = fingerprint(row)
        if key in seen:
            return False
        seen.add(key)
        rows.append(row)
        return True

    def career_history(p, i):
        anchors = [
            f"Я открыл карточку «{p['name']}».",
            f"Рассматриваю профессию «{p['name']}», хочу узнать о ней больше.",
            f"Мы обсуждали задачи в профессии «{p['name']}».",
            f"Мне интересна отрасль «{p['industry_name']}». Смотрю профессию «{p['name']}».",
        ]
        return dialog(anchors[i % len(anchors)]) if i % 3 else []

    for pi, p in enumerate(entries):
        same_industry = [q["name"] for q in peers[p["industry_id"]] if q != p]
        skill = next((s["name"] for s in p.get("skills", []) if s.get("name")), "планирование работы")
        for intent, prompts in RELEVANT.items():
            for form, template in enumerate(prompts):
                question = template.format(skill=skill, peer=next(iter(same_industry), "Специалист по организации труда"), industry=p["industry_name"])
                history = career_history(p, pi + form)
                if not history and form in (1, 3, 5):
                    question = f"Я смотрю профессию «{p['name']}». {question}"
                if not add(p, question, history, "in_domain", intent, f"{intent}-{form}", form):
                    raise AssertionError(f"Duplicate relevant scenario {intent}/{form}")

    for form, prompt in enumerate(SUPPLEMENT):
        selected = rng.sample(entries, 85)
        for p in selected:
            question = FOLLOWUPS[form]
            group = f"context-pair-{form}-{p['profession_id']}"
            add(p, question, dialog(prompt.format(industry=p["industry_name"])),
                "in_domain", "context_followup", f"followup-{form}", form, group, True)
            add(p, question, dialog(OPAQUE_HISTORY[form % 4]),
                "ambiguous", "short", f"followup-{form}", form, group, True)

    for intent, prompts in NEGATIVE.items():
        quota = NEG_QUOTAS[intent]
        for form, template in enumerate(prompts):
            count = 0
            candidates = [(pi, p, offset) for pi, p in enumerate(entries) for offset in range(6)]
            rng.shuffle(candidates)
            for pi, p, offset in candidates:
                if intent == "unrelated_profession":
                    options = [other["name"] for other in entries if other["industry_id"] != p["industry_id"]]
                else:
                    options = TOPICS[intent]
                topic = options[(pi + form + offset * 3) % len(options)]
                history = career_history(p, pi + offset + form)
                question = template.format(topic)
                if add(p, question, history, "out_of_domain", intent, f"{intent}-{form}", form):
                    count += 1
                if count == quota // 8 + (form < quota % 8):
                    break
            else:
                raise ValueError(f"Insufficient distinct negative candidates: {intent}/{form}")

    for intent, prompts in AMBIGUOUS.items():
        quota = AMB_QUOTAS[intent] - (680 if intent == "short" else 0)
        for form, question in enumerate(prompts):
            count = 0
            candidates = [(p, anchor) for p in entries for anchor in [""] + OPAQUE_HISTORY]
            rng.shuffle(candidates)
            for p, anchor in candidates:
                if add(p, question, dialog(anchor) if anchor else [], "ambiguous", intent,
                       f"{intent}-{form}", form, needs_context=True):
                    count += 1
                if count == quota // 8 + (form < quota % 8):
                    break
            else:
                raise ValueError(f"Insufficient distinct ambiguous candidates: {intent}/{form}")

    # Keep age aligned within contrast pairs, with exact class-level age quotas.
    pairs = sorted({r["contrast_group_id"] for r in rows if r["contrast_group_id"]})
    rng.shuffle(pairs)
    older = set(pairs[:len(pairs)//2])
    for label in LABELS:
        matching = [r for r in rows if r["relevance_label"] == label]
        unpaired = [r for r in matching if not r["contrast_group_id"]]
        rng.shuffle(unpaired)
        paired_older = [r for r in matching if r["contrast_group_id"] in older]
        half = len(matching)//2 - len(paired_older)
        for r in paired_older + unpaired[:half]:
            r["age_group"] = "9-11"
    validate(rows, professions, check_quota=True)
    return rows


def write_rows(path, rows):
    with path.open("wb") as f, gzip.GzipFile(filename="", fileobj=f, mode="wb", mtime=0) as gz:
        for row in rows:
            gz.write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode())


def read_rows(path):
    opener = gzip.open if path.suffix == ".gz" else open
    with opener(path, "rt", encoding="utf-8") as f:
        return [json.loads(line) for line in f if line.strip()]


def manifest(rows, path):
    return {
        "schema_version": "ood-corpus-v1", "seed": SEED,
        "corpus_sha256": digest(path), "catalog_sha256": digest(CATALOG),
        "schema_sha256": digest(SCHEMA), "scenarios_sha256": digest(HERE / "scenarios.py"),
        "profession_count": len({r["profession_id"] for r in rows}),
        "splits": dict(Counter(r["split"] for r in rows)),
        "by_class": dict(Counter(r["relevance_label"] for r in rows)),
        "by_age": dict(Counter(r["age_group"] for r in rows)),
        "by_intent": dict(Counter(r["intent"] for r in rows)),
        "source_types": dict(Counter(r["source_type"] for r in rows)),
        "review_status": dict(Counter(r["review_status"] for r in rows)),
        "with_history": sum(bool(r["dialogue_history"]) for r in rows),
        "context_required": sum(r["requires_context"] for r in rows),
        "different_questions": len({normalized(r["question"]) for r in rows}),
        "formulation_groups": len({r["paraphrase_group_id"] for r in rows}),
        "approved_for_release": False,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=HERE / "corpus.jsonl.gz")
    parser.add_argument("--parquet", type=Path)
    args = parser.parse_args()
    data = build()
    write_rows(args.output, data)
    dump_json(args.output.with_suffix(".manifest.json"), manifest(data, args.output))
    if args.parquet:
        import pyarrow as pa
        import pyarrow.parquet as pq
        pq.write_table(pa.Table.from_pylist(data), args.parquet, compression="zstd")
    print(json.dumps(manifest(data, args.output), ensure_ascii=False))
