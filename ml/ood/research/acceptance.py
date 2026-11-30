"""Evaluate a frozen research classifier on a separately supplied challenge."""
import argparse
import json
from pathlib import Path

from corpus import HERE, dump_json, read_rows
from review import check_challenge
from serve import Classifier
from train import TARGETS, evaluate, group_bootstrap, load_corpus


def gates(result):
    return {
        "macro_f1": result["macro_f1"] >= TARGETS["macro_f1_min"],
        "ood_recall": result["ood_recall"] >= TARGETS["ood_recall_min"],
        "relevant_false_reject": result["relevant_false_reject"] is not None
        and result["relevant_false_reject"] <= TARGETS["relevant_false_reject_max"],
    }


def run(corpus, results, challenge):
    candidate = Classifier(results)
    metrics = json.loads((results / "metrics.json").read_text(encoding="utf-8"))
    rows, manifest = load_corpus(corpus)
    if (candidate.manifest != metrics["model"] or
            candidate.manifest["corpus_sha256"] != manifest["corpus_sha256"]):
        raise ValueError("Evaluation report, dataset and pinned model do not match")
    report = {
        "model_version": candidate.manifest["model_version"], "test_gates": gates(metrics["test"]),
        "challenge": {"status": "blocked", "reason": "Independent human-reviewed challenge required"},
        "approved_for_release": False,
    }
    if challenge:
        validated = check_challenge(challenge, rows)
        imported = read_rows(challenge)
        topical = [r for r in imported if r["intent"] != "security" and r["security_label"] == "safe"]
        model, config = candidate.model, candidate.manifest
        scores, pred = evaluate(model, topical, config["context"], config["temperature"], config["threshold"], detailed=True)
        report["challenge"] = {"status": "evaluated", **validated, "metrics": scores,
                               "topical_gates": gates(scores), "group_bootstrap_95pct": group_bootstrap(topical, pred),
                               "security_held_separately": len(imported) - len(topical)}
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corpus", type=Path, default=HERE / "corpus.jsonl.gz")
    parser.add_argument("--results", type=Path, default=HERE / "results")
    parser.add_argument("--challenge", type=Path)
    parser.add_argument("--output", type=Path, default=HERE / "results/acceptance.json")
    args = parser.parse_args()
    result = run(args.corpus, args.results, args.challenge)
    dump_json(args.output, result)
    print(json.dumps(result, ensure_ascii=False))
