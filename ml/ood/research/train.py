"""Compare and calibrate local classifiers on the synthetic OOD corpus."""
import argparse
import importlib.metadata
import json
import platform
import random
from pathlib import Path
from time import perf_counter

import joblib
import numpy as np
from scipy.special import softmax
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import classification_report, confusion_matrix, log_loss
from sklearn.pipeline import make_pipeline
from sklearn.svm import LinearSVC

from corpus import CATALOG, HERE, LABELS, SCHEMA, SEED, digest, dump_json, read_rows

ALPHABETICAL_LABELS = sorted(LABELS)
OOD = ALPHABETICAL_LABELS.index("out_of_domain")
IN = ALPHABETICAL_LABELS.index("in_domain")
AMB = ALPHABETICAL_LABELS.index("ambiguous")
TARGETS = {"macro_f1_min": .85, "ood_recall_min": .90, "relevant_false_reject_max": .05}


def text(row, context, representation="legacy"):
    question = row["question"].strip()
    if not context:
        return question
    history = " ".join(f"{item['role']}: {item['content']}" for item in row["dialogue_history"][-8:])
    base = f"Профессия: {row['profession_name']}. История: {history} Вопрос: {question}"
    if representation == "context-v2":
        from context_features import enrich
        return enrich(row, base)
    if representation != "legacy":
        raise ValueError("Unsupported text representation")
    return base


def load_corpus(path):
    manifest = json.loads(path.with_suffix(".manifest.json").read_text(encoding="utf-8"))
    expected = {"corpus_sha256": digest(path), "catalog_sha256": digest(CATALOG), "schema_sha256": digest(SCHEMA)}
    if any(manifest.get(key) != value for key, value in expected.items()):
        raise ValueError("Corpus, catalog or schema changed after manifest creation")
    return read_rows(path), manifest


def new_model(feature, classifier):
    vectorizer = TfidfVectorizer(
        analyzer="char_wb" if feature == "char" else "word",
        ngram_range=(3, 5) if feature == "char" else (1, 2),
        min_df=2, max_features=70000, sublinear_tf=True,
    )
    estimator = (LogisticRegression(class_weight="balanced", max_iter=500, random_state=SEED)
                 if classifier == "lr" else LinearSVC(class_weight="balanced", random_state=SEED, max_iter=3000))
    return make_pipeline(vectorizer, estimator)


def decide(probs, threshold):
    label = np.argmax(probs, axis=1)
    return np.where(np.max(probs, axis=1) >= threshold, label, AMB)


def metrics(rows, pred, *, detailed=False):
    y = np.array([ALPHABETICAL_LABELS.index(r["relevance_label"]) for r in rows])
    matrix = confusion_matrix(y, pred, labels=[0, 1, 2])
    diag = matrix.diagonal()
    support = matrix.sum(axis=1)
    precision = diag / np.maximum(matrix.sum(axis=0), 1)
    recall = diag / np.maximum(support, 1)
    f1 = (2 * precision * recall) / np.maximum(precision + recall, 1.e-12)
    false_reject = matrix[IN, OOD] / support[IN] if support[IN] else None
    missed_ood = matrix[OOD, IN] / support[OOD] if support[OOD] else None
    pairs = {}
    for r, ok in zip(rows, y == pred):
        if group := r.get("contrast_group_id"):
            pairs.setdefault(group, []).append(bool(ok))
    complete = [v for v in pairs.values() if len(v) == 2]
    result = {
        "n": len(y), "macro_f1": float(f1.mean()), "ood_recall": float(recall[OOD]),
        "relevant_false_reject": false_reject, "ood_false_admit": missed_ood,
        "relevant_missed": float(1 - recall[IN]) if support[IN] else None,
        "confusion_matrix": matrix.tolist(), "label_order": ALPHABETICAL_LABELS,
        "contrast_pairs": len(complete),
        "contrast_pair_accuracy": sum(all(v) for v in complete) / len(complete) if complete else None,
    }
    if detailed:
        result["by_class"] = classification_report(y, pred, labels=[0, 1, 2], target_names=ALPHABETICAL_LABELS,
                                                    output_dict=True, zero_division=0)
    return result


def calibrate(model, rows, context):
    values = model.decision_function([text(r, context) for r in rows])
    truth = [ALPHABETICAL_LABELS.index(r["relevance_label"]) for r in rows]
    assert list(model.classes_) == ALPHABETICAL_LABELS
    search = [.35, .5, .7, 1., 1.2, 1.6, 2., 3.]
    temperature = min(search, key=lambda t: log_loss(truth, softmax(values / t, axis=1), labels=[0, 1, 2]))
    return temperature, float(log_loss(truth, softmax(values / temperature, axis=1), labels=[0, 1, 2]))


def rank(metric):
    fits = (metric["ood_recall"] >= TARGETS["ood_recall_min"] and
            (metric["relevant_false_reject"] if metric["relevant_false_reject"] is not None else 1) <= TARGETS["relevant_false_reject_max"])
    return fits, metric["macro_f1"], -(metric["relevant_false_reject"] or 0)


def evaluate(model, rows, context, temperature, threshold, detailed=False, representation="legacy"):
    probs = softmax(model.decision_function([text(r, context, representation) for r in rows]) / temperature, axis=1)
    pred = decide(probs, threshold)
    return metrics(rows, pred, detailed=detailed), pred


def fit(train, feature, classifier, context):
    model = new_model(feature, classifier)
    model.fit([text(r, context) for r in train], [r["relevance_label"] for r in train])
    return model


def development_challenge(professions):
    original = json.loads((HERE.parent / "challenge.json").read_text(encoding="utf-8"))
    conversion = {"relevant": "in_domain", "needs_clarification": "ambiguous", "out_of_domain": "out_of_domain"}
    default = professions["prof_001"]
    return [
        {"sample_id": f"legacy-{i+1}", "profession_name": professions.get(r.get("profession_id"), default)["name"],
         "question": r["question"], "relevance_label": conversion[r["label"]], "dialogue_history": []}
        for i, r in enumerate(original)
    ]


def group_bootstrap(rows, pred):
    rng = random.Random(SEED)
    groups = {}
    for idx, row in enumerate(rows):
        groups.setdefault(row["paraphrase_group_id"], []).append(idx)
    bucket = list(groups.values())
    samples = []
    for _ in range(160):
        idx = [i for g in rng.choices(bucket, k=len(bucket)) for i in g]
        sample = metrics([rows[i] for i in idx], pred[idx])
        if sample["relevant_false_reject"] is not None:
            samples.append(sample)
    return {k: np.percentile([m[k] for m in samples], [2.5, 97.5]).tolist()
            for k in ("macro_f1", "ood_recall", "relevant_false_reject")}


def main(corpus, output):
    from corpus import catalog

    rows, manifest = load_corpus(corpus)
    tr, va, ts = ([r for r in rows if r["split"] == s] for s in ("train", "validation", "test"))
    # Temperature and thresholds use validation only. Test is evaluated after
    # model selection and must not drive another round of adjustments.
    scores, candidates = {}, []
    for feature in ("char", "word"):
        for classifier in ("lr", "svm"):
            for context in (False, True):
                name = f"{feature}_{classifier}_{'context' if context else 'question'}"
                m = fit(tr, feature, classifier, context)
                temp, nll = calibrate(m, va, context)
                values = softmax(m.decision_function([text(r, context) for r in va]) / temp, axis=1)
                threshold, metric = max(((t, metrics(va, decide(values, t))) for t in (.33, .45, .55, .65, .75, .85)),
                                        key=lambda pair: rank(pair[1]))
                scores[name] = {"temperature": temp, "validation_log_loss": nll, "threshold": threshold, **metric}
                candidates.append((rank(metric), name, m, temp, threshold, context, feature, classifier))
                print(name, round(metric["macro_f1"], 3), flush=True)
    _, name, model, temp, threshold, context, feature, classifier = max(candidates, key=lambda c: c[0])
    del candidates
    output.mkdir(parents=True, exist_ok=True)
    artifact = output / "classifier.joblib"
    joblib.dump(model, artifact, compress=3)
    artifact_manifest = {
        "model_version": "ood-research-v1-" + digest(artifact)[:12], "model_sha256": digest(artifact),
        "catalog_sha256": digest(CATALOG), "schema_sha256": digest(SCHEMA),
        "corpus_sha256": manifest["corpus_sha256"], "context": context,
        "temperature": temp, "threshold": threshold, "accepted": False,
        "sklearn_version": importlib.metadata.version("scikit-learn"),
        "python_version": platform.python_version(), "labels": ALPHABETICAL_LABELS,
    }
    dump_json(output / "model.manifest.json", artifact_manifest)
    test, pred = evaluate(model, ts, context, temp, threshold, detailed=True)
    timing = []
    for row in ts[:240]:
        started = perf_counter()
        model.decision_function([text(row, context)])
        timing.append((perf_counter() - started) * 1000)
    rng = random.Random(SEED)
    shuffled = tr[:]
    rng.shuffle(shuffled)
    curves = {}
    for n in (500, 5000, 10000, 25000, 40000):
        if n > len(shuffled):
            continue
        baseline = fit(shuffled[:n], feature, classifier, context)
        calibration, _ = calibrate(baseline, va, context)
        curves[str(n)] = evaluate(baseline, va, context, calibration, threshold)[0]
    excluded = set(rng.sample(sorted(catalog()), 15))
    fit_holdout = fit([r for r in tr if r["profession_id"] not in excluded], feature, classifier, context)
    holdout_cal, _ = calibrate(fit_holdout, [r for r in va if r["profession_id"] not in excluded], context)
    slices = {}
    for field in ("age_group", "profession_id", "intent", "difficulty", "requires_context"):
        group = {}
        for i, row in enumerate(ts):
            group.setdefault(str(row[field]), []).append(i)
        slices[field] = {key: metrics([ts[i] for i in idx], pred[idx]) for key, idx in sorted(group.items())}
    dev = development_challenge(catalog())
    errors = [{"sample_id": r["sample_id"], "expected": r["relevance_label"],
               "predicted": ALPHABETICAL_LABELS[p], "intent": r["intent"]}
              for r, p in zip(ts, pred) if r["relevance_label"] != ALPHABETICAL_LABELS[p]]
    dump_json(output / "metrics.json", {
        "model": artifact_manifest, "selected_on": "validation", "selection": name,
        "validation_comparison": scores, "test": test, "test_group_bootstrap_95pct": group_bootstrap(ts, pred),
        "latency_ms_local": dict(zip(["p50", "p95", "p99"], np.percentile(timing, [50, 95, 99]).tolist())),
        "learning_curve_validation": curves, "slices": slices,
        "development_challenge": evaluate(model, dev, context, temp, threshold)[0],
        "unseen_profession_ids": sorted(excluded),
        "unseen_profession_test": evaluate(fit_holdout, [r for r in ts if r["profession_id"] in excluded],
                                           context, holdout_cal, threshold)[0],
        "targets": TARGETS, "test_errors": errors,
        "limitations": ["Synthetic templates and labels only", "The development challenge was already inspected",
                        "Latency measured locally without HTTP", "Calibration uses the same validation split as selection"],
    })
    print(json.dumps({"selected": name, "test": test, "train": len(tr)}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corpus", type=Path, default=HERE / "corpus.jsonl.gz")
    parser.add_argument("--output", type=Path, default=HERE / "results")
    args = parser.parse_args()
    main(args.corpus, args.output)
