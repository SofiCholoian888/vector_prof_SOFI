"""Train calibrated OOD candidates on the mixed corpus, leaving runtime unchanged."""
import argparse
import importlib.metadata
import json
import platform
from collections import Counter
from pathlib import Path
from time import perf_counter

import joblib
import numpy as np
from scipy.special import softmax
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.pipeline import FeatureUnion, make_pipeline
from sklearn.svm import LinearSVC

from corpus import HERE, SEED, catalog, digest, dump_json, read_rows
from hard_ood import augmented_rows
from import_external import MIXED, SPLIT_SIZE
from train import ALPHABETICAL_LABELS, AMB, IN, OOD, TARGETS, calibrate, decide, development_challenge, load_corpus, metrics, text

CANDIDATES = (
    ("hard_only", 0, False),
    ("mixed_char_005", .005, False),
    ("mixed_char_025", .025, False),
    ("mixed_char_080", .08, False),
    ("mixed_char_200", .20, False),
    ("mixed_word_char_025", .025, True),
)


def slices(rows):
    return {split: [r for r in rows if r["split"] == split] for split in SPLIT_SIZE}


def scores(model, rows):
    return model.decision_function([text(row, True) for row in rows])


def fit_model(original, harder, external, weak_weight, hybrid):
    active = external if weak_weight else []
    items = original + harder + active
    labels = [row["relevance_label"] for row in items]
    weights = np.array([1.] * len(original) + [1.] * len(harder) + [weak_weight] * len(active))
    balance = Counter()
    for label, weight in zip(labels, weights):
        balance[label] += weight
    weights *= np.array([weights.sum() / (len(balance) * balance[label]) for label in labels])
    char = TfidfVectorizer(analyzer="char_wb", ngram_range=(3, 5), min_df=2,
                           max_features=70000, sublinear_tf=True)
    features = char
    if hybrid:
        word = TfidfVectorizer(ngram_range=(1, 2), min_df=2, max_features=35000, sublinear_tf=True)
        features = FeatureUnion([("char", char), ("word", word)])
    model = make_pipeline(features, LinearSVC(random_state=SEED, max_iter=4000))
    model.fit([text(row, True) for row in items], labels, linearsvc__sample_weight=weights)
    return model


def external_metrics(rows, pred):
    def summarize(p):
        return {
            "n": len(p), "out_of_domain": int(np.sum(p == OOD)),
            "false_admit": int(np.sum(p == IN)), "clarify": int(np.sum(p == AMB)),
            "ood_recall": float(np.mean(p == OOD)) if len(p) else 0.0,
        }
    families = sorted({r["source_ref"].split(":", 1)[0] for r in rows})
    result = summarize(pred)
    result["by_source"] = {
        name: summarize(pred[[r["source_ref"].startswith(name + ":") for r in rows]]) for name in families
    }
    return result


def blended_metric(rows, hard, preds, public_preds):
    normal = metrics(rows, preds)
    hard_recall = float(np.mean(preds[hard] == OOD))
    public_recall = float(np.mean(public_preds == OOD))
    score = .60 * normal["macro_f1"] + .25 * public_recall + .15 * hard_recall
    safe = (normal["relevant_false_reject"] <= TARGETS["relevant_false_reject_max"]
            and normal["relevant_missed"] <= .10
            and normal["contrast_pair_accuracy"] >= .85
            and hard_recall >= TARGETS["ood_recall_min"])
    return (safe, score), normal


def calibration(model, val, ext_val, *, mixed):
    temperature, nll = calibrate(model, val, True)
    raw = scores(model, val)
    public_raw = scores(model, ext_val)
    hard = [i for i, row in enumerate(val) if row["intent"] == "hard_negative"]
    options = []
    for bias in ((0., -.10, -.20, -.35, -.50, -.70, -1.0) if mixed else (0.,)):
        correction = np.array([0., 0., bias])
        probs = softmax((raw + correction) / temperature, axis=1)
        public_probs = softmax((public_raw + correction) / temperature, axis=1)
        for cutoff in (.33, .45, .55, .65, .75, .85):
            pred, public = decide(probs, cutoff), decide(public_probs, cutoff)
            rank, observed = blended_metric(val, hard, pred, public)
            options.append((rank, cutoff, bias, observed, pred[hard], public))
    rank, threshold, bias, observed, hard_pred, public_pred = max(options, key=lambda item: item[0])
    model.named_steps["linearsvc"].intercept_[OOD] += bias
    report = {
        "known": observed, "public": external_metrics(ext_val, public_pred),
        "hard_ood": metrics([val[i] for i in hard], hard_pred),
        "objective": rank[1], "passes_validation_guardrails": bool(rank[0]),
    }
    return rank, temperature, threshold, nll, bias, report


def assessment(model, temperature, threshold, test, public, legacy):
    base, ext, demo = [decide(softmax(scores(model, rows) / temperature, axis=1), threshold)
                       for rows in (test, public, legacy)]
    hard = [i for i, row in enumerate(test) if row["intent"] == "hard_negative"]
    return {
        "known_synthetic_test": metrics(test, base, detailed=True),
        "known_hard_ood": metrics([test[i] for i in hard], base[hard]),
        "external_weak_labels_test": external_metrics(public, ext),
        "legacy_development_challenge": metrics(legacy, demo),
    }


def run(external, output):
    base, base_manifest = load_corpus(HERE / "corpus.jsonl.gz")
    manifest = json.loads((external.parent / "manifest.json").read_text(encoding="utf-8"))
    if (manifest["base_sha256"] != base_manifest["corpus_sha256"]
            or manifest["external_sha256"] != digest(external)
            or manifest["catalog_sha256"] != base_manifest["catalog_sha256"]
            or manifest["schema_sha256"] != base_manifest["schema_sha256"]):
        raise ValueError("Corpus/version mismatch")
    public = read_rows(external)
    if any(row["is_synthetic"] or row["review_status"] != "pending"
           or row["source_type"] != "licensed_open_data" or row["relevance_label"] != "out_of_domain"
           for row in public):
        raise ValueError("Public validation requires explicitly weak OOD supplements")
    synth, ext = slices(base), slices(public)
    if {key: len(rows) for key, rows in ext.items()} != SPLIT_SIZE:
        raise ValueError("External split cardinality mismatch")
    keys = {text(row, True) for row in synth["validation"] + synth["test"] + synth["train"]}
    harder = list({text(row, True): row for row in augmented_rows(synth["train"])
                   if text(row, True) not in keys}.values())
    artifact_meta = json.loads((HERE / "results/model.manifest.json").read_text(encoding="utf-8"))
    previous_file = HERE / "results/classifier.joblib"
    if digest(previous_file) != artifact_meta["model_sha256"]:
        raise ValueError("Historical artifact hash mismatch")
    previous = joblib.load(previous_file)
    candidates = {}
    for name, weight, hybrid in CANDIDATES:
        current = fit_model(synth["train"], harder, ext["train"], weight, hybrid)
        rank, temperature, threshold, nll, bias, report = calibration(
            current, synth["validation"], ext["validation"], mixed=bool(weight))
        candidates[name] = (rank, current, temperature, threshold, {
            "external_sample_weight": weight, "word_char": hybrid, "validation_nll": nll,
            "temperature": temperature, "threshold": threshold, "ood_logit_bias": bias, "metrics": report,
        })
        print(name, bool(rank[0]), round(report["objective"], 4),
              round(report["public"]["ood_recall"], 4), flush=True)
    mixed_names = [name for name, weight, _ in CANDIDATES if weight]
    name = max(mixed_names, key=lambda key: candidates[key][0])
    _, chosen, temperature, threshold, selected = candidates[name]
    legacy = development_challenge(catalog())
    baseline = assessment(previous, artifact_meta["temperature"], artifact_meta["threshold"],
                          synth["test"], ext["test"], legacy)
    _, control, control_temperature, control_cutoff, _ = candidates["hard_only"]
    results = {
        "baseline_v1": baseline,
        "hard_only_control": assessment(control, control_temperature, control_cutoff, synth["test"], ext["test"], legacy),
        "mixed_candidate": assessment(chosen, temperature, threshold, synth["test"], ext["test"], legacy),
    }
    times = []
    for row in (synth["test"][:150] + ext["test"][:150]):
        start = perf_counter()
        scores(chosen, [row])
        times.append((perf_counter() - start) * 1000)
    output.mkdir(parents=True, exist_ok=True)
    item = output / "classifier.joblib"
    joblib.dump(chosen, item, compress=3)
    hash_value = digest(item)
    metadata = {
        "model_version": f"ood-mixed-research-{hash_value[:12]}", "model_sha256": hash_value,
        "catalog_sha256": manifest["catalog_sha256"], "schema_sha256": manifest["schema_sha256"],
        "base_sha256": manifest["base_sha256"], "external_sha256": manifest["external_sha256"],
        "context": True, "labels": ALPHABETICAL_LABELS, "temperature": temperature, "threshold": threshold,
        "accepted": False, "sklearn_version": importlib.metadata.version("scikit-learn"),
        "python_version": platform.python_version(),
    }
    dump_json(output / "model.manifest.json", metadata)
    dump_json(output / "evaluation.json", {
        "selected": name, "model": metadata, "corpus_manifest_sha256": digest(external.parent / "manifest.json"),
        "training": {"base_train": len(synth["train"]), "public_train": len(ext["train"]),
                     "additional_hard_templates": len(harder), "external_sample_weight": selected["external_sample_weight"]},
        "validation_guardrails": {"synthetic_relevant_false_reject_max": TARGETS["relevant_false_reject_max"],
                                  "synthetic_relevant_missed_max": .10, "synthetic_contrast_pair_accuracy_min": .85,
                                  "synthetic_hard_ood_recall_min": TARGETS["ood_recall_min"]},
        "evaluation_notes": [
            "Only validation is used to choose the mixed weights, OOD logit bias and confidence threshold.",
            "The legacy hard scenario family and its earlier failed test are known; evaluation is retrospective.",
            "Public test examples carry weak OOD labels only. They do not form an expert-labelled Challenge.",
        ],
        "validation": {k: v[-1] for k, v in candidates.items()},
        "test_comparison": results, "local_prediction_ms": {
            k: float(val) for k, val in zip(("p50", "p95", "p99"), np.percentile(times, [50, 95, 99]))
        },
    })
    print(json.dumps({"selected": name, "model": metadata["model_version"], "accepted": False}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--external", type=Path, default=MIXED / "external.jsonl.gz")
    parser.add_argument("--output", type=Path, default=MIXED / "results")
    args = parser.parse_args()
    run(args.external, args.output)
