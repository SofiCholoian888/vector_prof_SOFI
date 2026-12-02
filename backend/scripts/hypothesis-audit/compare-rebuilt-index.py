"""Compare two index builds using retrieval runs with a shared query-vector cache."""
import argparse
import csv
import hashlib
import json
import math
import statistics
from pathlib import Path


def records(path):
    result = {}
    for line in path.read_text().splitlines():
        row = json.loads(line)
        key = (row["profile"], row["variant"])
        if key in result or row["technicalFailure"] or row["semanticSkipped"] or row["retrieval"]["mode"] != "semantic":
            raise ValueError(f"Duplicate profile or failed semantic run: {path} {key}")
        result[key] = row
    if not result:
        raise ValueError(f"Empty result: {path}")
    return result


def indexed(path):
    index = json.loads(path.read_text())
    entries = {row["chunkId"]: row for row in index.pop("entries")}
    if len(entries) != index["chunk_count"]:
        raise ValueError(f"Duplicate or missing chunks: {path}")
    return index, entries


def summarize(old_index, new_index, old_run, new_run, output):
    old_meta, old = indexed(old_index)
    new_meta, new = indexed(new_index)
    if old_meta != new_meta or old.keys() != new.keys():
        raise ValueError("Index metadata or chunk IDs differ")
    cosine = []
    for key in old:
        before, after = old[key], new[key]
        if before["metadata"] != after["metadata"] or before["type"] != after["type"]:
            raise ValueError(f"Chunk provenance differs: {key}")
        left, right = before["vector"], after["vector"]
        if len(left) != len(right) or len(left) != old_meta["dimensions"]:
            raise ValueError(f"Vector dimensions differ: {key}")
        cosine.append(max(-1.0, min(1.0, math.fsum(a * b for a, b in zip(left, right)) / (math.hypot(*left) * math.hypot(*right)))))

    first, second = records(old_run), records(new_run)
    if first.keys() != second.keys():
        raise ValueError("The runs contain different profiles")
    metrics = []
    for key, before in first.items():
        after = second[key]
        if any(before[field] != after[field] for field in ("inputHash", "tier", "grade", "municipality", "catalogVersion", "expected")):
            raise ValueError(f"Profile or catalog differs: {key}")
        left = before["retrieval"]["professionIds"][:20]
        right = after["retrieval"]["professionIds"][:20]
        union = set(left) | set(right)
        metrics.append({
            "profile": key[0], "variant": key[1], "grade": before["grade"], "input_hash": before["inputHash"],
            "expected": before["expected"] or "",
            "retrieval_top1_old": next(iter(left), ""), "retrieval_top1_new": next(iter(right), ""),
            "retrieval_top20_jaccard": len(set(left) & set(right)) / len(union) if union else 1.0,
            "displayed_ids_old": " ".join(item["id"] for item in before["hypotheses"]),
            "displayed_ids_new": " ".join(item["id"] for item in after["hypotheses"]),
        })
    output.mkdir(parents=True, exist_ok=True)
    with (output / "index-comparison.csv").open("w", newline="") as file:
        writer = csv.DictWriter(file, fieldnames=metrics[0], lineterminator="\n")
        writer.writeheader()
        writer.writerows(metrics)
    report = {
        "old_index_sha256": hashlib.sha256(old_index.read_bytes()).hexdigest(),
        "new_index_sha256": hashlib.sha256(new_index.read_bytes()).hexdigest(),
        "same_query_vectors": "shared embedding cache required by the run commands",
        "catalog_version": new_meta["catalog_version"], "model": new_meta["embedding_model"],
        "dimensions": new_meta["dimensions"], "matching_chunk_ids_and_metadata": len(cosine),
        "exact_equal_vectors": sum(old[key]["vector"] == new[key]["vector"] for key in old),
        "vector_cosine_min": min(cosine), "vector_cosine_median": statistics.median(cosine),
        "paired_profiles": len(metrics),
        "same_retrieval_top1": sum(m["retrieval_top1_old"] == m["retrieval_top1_new"] for m in metrics),
        "same_retrieval_top20_sets": sum(m["retrieval_top20_jaccard"] == 1 for m in metrics),
        "mean_retrieval_top20_jaccard": statistics.mean(m["retrieval_top20_jaccard"] for m in metrics),
        "same_displayed_order": sum(m["displayed_ids_old"] == m["displayed_ids_new"] for m in metrics),
    }
    (output / "index-comparison.json").write_text(json.dumps(report, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for arg in ("old_index", "new_index", "old_run", "new_run", "output"):
        parser.add_argument(arg, type=Path)
    summarize(**vars(parser.parse_args()))
