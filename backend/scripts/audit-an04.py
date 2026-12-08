"""Verify the AN-04 source archive and report eligible facts without publishing content."""
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

root = Path(__file__).resolve().parents[2] / "docs/source/an04"
manifest = json.loads((root / "manifest.json").read_text())
with ZipFile(root / "an04-v7-originals.zip") as archive:
    entries = manifest["files"]
    names = [entry["name"] for entry in entries]
    if sorted(archive.namelist()) != sorted(names):
        raise ValueError("AN-04 archive membership differs from manifest")
    for entry in entries:
        raw = archive.read(entry["name"])
        if len(raw) != entry["bytes"] or hashlib.sha256(raw).hexdigest() != entry["sha256"]:
            raise ValueError(f"AN-04 checksum mismatch: {entry['name']}")
    data = json.loads(archive.read(next(name for name in names if name.endswith(".json"))))
if any(len(data[key]) != expected for key, expected in manifest["counts"].items()):
    raise ValueError("AN-04 record counts do not match the manifest")
freeze = json.loads((Path(__file__).resolve().parents[1] / "data/export/navigator.json").read_text())
catalog_ids = [item["profession_id"] for item in data["professions"]]
canonical_ids = {item["profession_id"] for item in freeze["professions"]}
if len(set(catalog_ids)) != len(catalog_ids) or set(catalog_ids) != canonical_ids:
    raise ValueError("AN-04 profession IDs do not match the canonical Freeze")
if any(item["profession_id"] not in canonical_ids for key in ("facts", "starter_qa") for item in data[key]):
    raise ValueError("AN-04 references an unknown profession")
# Both explicit record approval and overall school approval are necessary.
approved = data["known_issues"].get("school_pilot_approved") is True
permitted_gates = {"ALLOW_WITH_SCOPE", "ALLOW_WITH_UNCERTAINTY"}
eligible = sum(
    item.get("safe_for_autonomous_response") is True and
    item.get("v6_audit", {}).get("release_gate") in permitted_gates for item in data["facts"]
)
print(json.dumps({
    "status": manifest["status"], "counts": manifest["counts"], "school_pilot_approved": approved,
    "eligible_for_automated_school_use": eligible if approved else 0,
}, ensure_ascii=False))

if __name__ == "__main__":
    import argparse
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--demo-output", type=Path)
    options = parser.parse_args()
    if options.demo_output:
        by_source = {row["source_id"]: row for row in data["source_registry"]}
        scoped = []
        for row in data["facts"]:
            audit = row.get("v6_audit", {})
            if (row["category"], audit.get("release_gate"), audit.get("evidence_tier")) != (
                "education_pathways", "ALLOW_WITH_SCOPE", "A_SCOPED_DOCUMENT"
            ):
                continue
            source = by_source[row["reference_id"]]
            scoped.append({
                "id": row["fact_id"], "professionId": row["profession_id"], "text": row["text"],
                "sourceTitle": source["title"], "url": source["url"], "scope": source["scope"],
            })
        options.demo_output.write_text(json.dumps({
            "version": data["manifest"]["package_version"], "schoolPilotApproved": approved,
            "records": scoped,
        }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
