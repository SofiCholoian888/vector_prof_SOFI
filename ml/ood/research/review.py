"""Export blind review queues, measure agreement and audit leakage."""
import argparse
import csv
import json
import random
from collections import Counter, defaultdict
from pathlib import Path

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics import cohen_kappa_score

from corpus import HERE, LABELS, SEED, catalog, digest, dump_json, fingerprint, normalized, read_rows, validate

CHALLENGE_QUOTAS = {
    "contrast": 400, "context": 300, "colloquial": 250, "hard_ood": 300,
    "ambiguity": 250, "topic_change": 200, "age": 150, "security": 150,
}


def blind_export(rows, dest, per_class):
    dest.mkdir(parents=True, exist_ok=True)
    rng = random.Random(SEED)
    strata = defaultdict(list)
    for row in rows:
        strata[row["relevance_label"], row["intent"], row["age_group"]].append(row)
    lineup = []
    for label in LABELS:
        buckets = [list(items) for (key, _, _), items in sorted(strata.items()) if key == label]
        for bucket in buckets:
            rng.shuffle(bucket)
        selected = 0
        while selected < per_class and any(buckets):
            for bucket in buckets:
                if bucket and selected < per_class:
                    lineup.append(bucket.pop())
                    selected += 1
    for reviewer in ["a", "b"]:
        lineup = lineup[:]
        rng.shuffle(lineup)
        with (dest / f"review-{reviewer}.csv").open("w", encoding="utf-8-sig", newline="") as f:
            writer = csv.writer(f)
            writer.writerow(["sample_id", "profession", "age_group", "question", "history", "label", "review_reason"])
            for r in lineup:
                writer.writerow([r["sample_id"], r["profession_name"], r["age_group"], r["question"],
                                 json.dumps(r["dialogue_history"], ensure_ascii=False), "", ""])
    return len(lineup)


def read_reviews(path):
    results = {}
    with path.open(encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            label = r["label"].strip()
            if not label:
                continue
            if label not in LABELS or not r["review_reason"].strip() or r["sample_id"] in results:
                raise ValueError(f"Invalid, duplicate or unexplained review: {r['sample_id']}")
            results[r["sample_id"]] = label
    return results


def agreement(a, b, corpus_ids):
    if (a.keys() | b.keys()) - corpus_ids:
        raise ValueError("Unknown reviewed sample")
    overlap = sorted(a.keys() & b.keys())
    disagreement = [sid for sid in overlap if a[sid] != b[sid]]
    kappa = None
    if overlap and len({a[s] for s in overlap} | {b[s] for s in overlap}) > 1:
        kappa = float(cohen_kappa_score([a[s] for s in overlap], [b[s] for s in overlap], labels=LABELS))
    return {"reviewed_by_a": len(a), "reviewed_by_b": len(b), "double_reviewed": len(overlap),
            "kappa": kappa, "adjudication_queue": [
                {"sample_id": sid, "review_a": a[sid], "review_b": b[sid]} for sid in disagreement
            ]}


def adjudicate(a, b, ids, decisions):
    report = agreement(a, b, ids)
    conflicts = {row["sample_id"] for row in report["adjudication_queue"]}
    resolved = {}
    with decisions.open(encoding="utf-8-sig", newline="") as file:
        for item in csv.DictReader(file):
            sid, label = item["sample_id"], item["label"].strip()
            reason = item["reason"].strip()
            if sid not in conflicts or sid in resolved or label not in LABELS or not reason:
                raise ValueError(f"Invalid or unexplained adjudication: {sid}")
            resolved[sid] = {"label": label, "reason": reason}
    outcomes = [
        {"sample_id": sid, "label": a[sid], "reason": "agreement"}
        for sid in sorted(a.keys() & b.keys()) if sid not in conflicts
    ]
    outcomes += [{"sample_id": sid, **decision} for sid, decision in sorted(resolved.items())]
    return {**report, "unresolved": sorted(conflicts - resolved.keys()), "review_overlay": outcomes}


def audit(rows):
    report = validate(rows, catalog(), check_quota=True)
    by_question = defaultdict(set)
    for r in rows:
        by_question[normalized(r["question"])].add(r["split"])
    report["cross_split_identical_questions"] = sum(len(v) > 1 for v in by_question.values())
    texts = list(by_question)
    vectors = TfidfVectorizer(analyzer="char", ngram_range=(3, 5), dtype=np.float32).fit_transform(texts)
    flags = []
    counts = 0
    for offset in range(0, len(texts), 128):
        matches = (vectors[offset:offset + 128] @ vectors.T).tocoo()
        for i, j, score in zip(matches.row + offset, matches.col, matches.data):
            if i >= j or score < .90:
                continue
            if len(by_question[texts[i]] | by_question[texts[j]]) > 1:
                counts += 1
                if len(flags) < 150:
                    flags.append({"left": texts[i], "right": texts[j], "cosine": round(float(score), 4)})
    report["cross_split_near_pairs"] = counts
    report["near_match_threshold"] = .90
    report["near_match_examples"] = flags
    report["near_match_status"] = "requires_human_review" if counts else "none_flagged_by_char_similarity"
    report["expert_approved_rows"] = sum(r["review_status"] == "approved" for r in rows)
    report["rows_by_profession"] = dict(Counter(r["profession_id"] for r in rows))
    return report


def check_challenge(path, rows):
    challenge = read_rows(path)
    report = validate(challenge, catalog())
    if Counter(r["intent"] for r in challenge) != CHALLENGE_QUOTAS:
        raise ValueError("Challenge quotas differ from README")
    if any(r["split"] != "challenge" or r["review_status"] != "approved" for r in challenge):
        raise ValueError("Challenge must be frozen and independently reviewed")
    train_inputs = {fingerprint(r) for r in rows}
    train_groups = {r[k] for r in rows for k in ("paraphrase_group_id", "contrast_group_id") if r[k]}
    if any(fingerprint(r) in train_inputs or any(r[k] in train_groups for k in ("paraphrase_group_id", "contrast_group_id")) for r in challenge):
        raise ValueError("Challenge overlaps the corpus")
    return {**report, "challenge_sha256": digest(path), "independent_authorship_verified_by_tool": False}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["audit", "export", "agreement", "adjudicate", "challenge"])
    parser.add_argument("--corpus", type=Path, default=HERE / "corpus.jsonl.gz")
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--per-class", type=int, default=200)
    parser.add_argument("--review-a", type=Path)
    parser.add_argument("--review-b", type=Path)
    parser.add_argument("--challenge", type=Path)
    parser.add_argument("--decisions", type=Path)
    args = parser.parse_args()
    source = read_rows(args.corpus)
    if args.command == "export":
        print(f"Exported {blind_export(source, args.output, args.per_class)} distinct tasks per reviewer")
    else:
        if args.command == "audit":
            output = audit(source)
        elif args.command == "challenge":
            if not args.challenge:
                parser.error("--challenge is required")
            output = check_challenge(args.challenge, source)
        else:
            if not args.review_a or not args.review_b:
                parser.error("--review-a and --review-b are required")
            a, b = read_reviews(args.review_a), read_reviews(args.review_b)
            ids = {r["sample_id"] for r in source}
            if args.command == "adjudicate":
                if not args.decisions:
                    parser.error("--decisions is required")
                output = adjudicate(a, b, ids, args.decisions)
            else:
                output = agreement(a, b, ids)
            output["corpus_sha256"] = digest(args.corpus)
        dump_json(args.output, output)
        print(json.dumps({k: v for k, v in output.items() if not isinstance(v, (dict, list))}, ensure_ascii=False))
