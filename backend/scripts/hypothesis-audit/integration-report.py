"""Summarize the synthetic integration runs without confusing transport and relevance."""

import argparse
import collections
import csv
import json
import math
from pathlib import Path


def read(path):
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines()]


def percentile(values, p):
    return sorted(values)[math.ceil(len(values) * p) - 1]


def summarize(rows):
    times = [row["latencyMs"] for row in rows]
    leaders = collections.Counter(row["hypotheses"][0]["id"] for row in rows if row["hypotheses"])
    slots = collections.Counter(item["id"] for row in rows for item in row["hypotheses"])
    return {
        "profiles": len(rows), "retrieval": dict(collections.Counter(row["generation"]["retrievalMode"] for row in rows)),
        "generation": dict(collections.Counter(row["generation"]["mode"] for row in rows)),
        "with_five_from_llm": sum(len(row["hypotheses"]) == 5 and row["generation"]["mode"] == "llm" for row in rows),
        "latency_ms": {"p50": percentile(times, .5), "p95": percentile(times, .95), "max": max(times)},
        "unique_professions": len(slots), "top1_counts": dict(leaders), "slot_counts": dict(slots),
        "duplicate_profiles": sum(len(row["hypotheses"]) != len({item["id"] for item in row["hypotheses"]}) for row in rows),
    }


def main(directory):
    names = ["ai-02-15-live", "ai-02-prompt-canary", "ai-02-shortlist-12", "ai-02-replication-12", "ai-02-final-live"]
    results = {name: read(directory / f"{name}.jsonl") for name in names}
    final = results["ai-02-final-live"]
    for rows in results.values():
        keys = {(r["profile"], r["variant"]) for r in rows}
        if len(keys) != len(rows):
            raise ValueError("duplicate profile and variant")
        expected = {(row["profile"], row["variant"]): row["inputHash"] for row in final}
        if any(expected.get((row["profile"], row["variant"])) != row["inputHash"] for row in rows):
            raise ValueError("profiles differ from the final run")
    metrics = {name: summarize(rows) for name, rows in results.items()}
    metrics["initial_middle"] = summarize([r for r in results[names[0]] if r["tier"] == "6-8"])
    metrics["final_middle"] = summarize([r for r in final if r["tier"] == "6-8"])
    (directory / "ai-02-metrics.json").write_text(json.dumps(metrics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    with (directory / "ai-02-profiles.csv").open("w", encoding="utf-8", newline="") as fp:
        writer = csv.writer(fp, lineterminator="\n")
        writer.writerow(["profile", "grade", "tier", "retrieval", "generation", "count", "main", "alternatives", "fallback_reason", "latency_ms", "llm_calls", "duplicates", "has_candidate_ref_for_each_hypothesis"])
        for row in final:
            hypotheses = row["hypotheses"]
            ids = [item["id"] for item in hypotheses]
            names = [item["name"] for item in hypotheses]
            validation = all(set(item["evidence_refs"]) & {ref["answerRef"] for ref in row["retrieval"]["evidence"].get(item["id"], [])} for item in hypotheses) if hypotheses else ""
            reasons = [event.get("reason", "") for event in row["generationEvents"] if event["status"] == "fallback"]
            writer.writerow([row["profile"], row["grade"], row["tier"], row["generation"]["retrievalMode"], row["generation"]["mode"],
                             len(ids), " | ".join(names[:3]), " | ".join(names[3:]), " | ".join(reasons), row["latencyMs"],
                             len([event for event in row["httpEvents"] if event.get("raw")]), len(ids) != len(set(ids)), validation])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    main(parser.parse_args().directory)
