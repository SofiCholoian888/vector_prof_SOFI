#!/usr/bin/env python3
"""Describe and verify the four image archives without loading them."""
import hashlib
import json
import os
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

SERVICES = ("postgres", "backend", "ood", "frontend")
SHA = re.compile(r"[a-f0-9]{40}")
DIGEST = re.compile(r"sha256:[a-f0-9]{64}")
FILE = re.compile(r"[A-Za-z0-9._/-]+")


def read_json(path):
    return Path(path).read_text(encoding="utf-8")


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def create(root, inventory, sha, tag):
    require(SHA.fullmatch(sha), "Invalid release SHA.")
    require(re.fullmatch(r"[a-z0-9.-]{1,120}", tag), "Invalid image tag.")
    images = {}
    platforms = set()
    for line in Path(inventory).read_text().splitlines():
        service, name, image_id, registry, archive, platform, unpacked = line.split("\t")
        require(service in SERVICES and service not in images, "Unexpected service inventory.")
        require(name == f"vector-{service}:{tag}", "Unexpected local image reference.")
        require(DIGEST.fullmatch(image_id) and DIGEST.fullmatch(registry), "Missing image digest.")
        require(archive == f"images/{service}.tar.gz", "Unexpected archive path.")
        require(platform in ("linux/amd64", "linux/arm64"), "Unsupported image platform.")
        platforms.add(platform)
        path = root / archive
        images[service] = {
            "tag": name, "configDigest": image_id, "registryManifestDigest": registry,
            "archive": archive, "sha256": digest(path), "archiveBytes": path.stat().st_size,
            "imageBytes": int(unpacked),
        }
    require(set(images) == set(SERVICES) and len(platforms) == 1, "Incomplete or mixed-platform image set.")
    measurement = json.loads(read_json(root / "evidence/mixed-load.json"))
    require(measurement["sha"] == sha, "Workload was recorded on a different commit.")
    require(measurement["coldAdmission"]["first"]["admitted"] == 50, "Missing first NAT result.")
    require(measurement["coldAdmission"]["second"]["admitted"] == 50, "Missing second NAT result.")
    require(measurement.get("postLoadRecovery", {}).get("routeProgress") == "done", "Missing post-load recovery.")
    llm = json.loads(read_json("backend/config/llm.config.json"))
    ood = json.loads(read_json("ml/ood/research/mixed/results/model.manifest.json"))
    run = os.environ.get("GITHUB_RUN_ID")
    docs = {
        "schemaVersion": 1, "candidateId": f"vector-{tag}", "gitSha": sha,
        "productVersion": json.loads(read_json("package.json"))["version"],
        "builtAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "source": "https://github.com/SamDerden/vector_prof", "platform": platforms.pop(),
        "status": "built_source_drill_passed", "images": images,
        "postgres": {"version": "18.7", "volume": "pgdata", "port": 5432, "public": False},
        "components": {"frontend": "frontend", "backend": "backend", "worker": "backend",
                       "migrate": "backend", "ood": "ood", "postgres": "postgres"},
        "migrations": sorted(p.name for p in (root / "backend/migrations").glob("*.sql")),
        "catalog": {"version": "data_freeze_1_json_v1",
                    "exportSha256": digest(root / "backend/data/export/navigator.json")},
        "promptManifestSha256": digest(Path("backend/prompts/manifest.json")),
        "ai": {"model": llm["model"], "configVersion": llm["version"],
               "totalDeadlineMs": llm["total_deadline_ms"], "attemptDeadlineMs": llm["attempt_timeout_ms"],
               "embeddings": "EmbeddingsGigaR", "concurrency": 20, "queueLimit": 180},
        "ood": {"modelVersion": ood["model_version"], "accepted": ood["accepted"]},
        "dependencyLockSha256": {
            "frontend": digest(Path("package-lock.json")),
            "backend": digest(Path("backend/package-lock.json")),
            "ood": digest(Path("ml/ood/runtime-requirements.txt")),
        },
        "configuration": {
            "required": ["POSTGRES_PASSWORD", "SESSION_PROOF_SECRET", "ASSISTANT_OOD_TOKEN"],
            "liveAi": ["AI_API_BASE_URL", "AI_API_KEY", "AI_MODEL", "LLM_EMBEDDINGS_MODEL"],
            "schoolIngress": ["VECTOR_INGRESS_TOKEN", "VECTOR_PILOT_NAT_IPS", "VECTOR_PILOT_TRACK_LIMIT"],
            "email": ["AUTH_CHALLENGE_SECRET", "SMTP_HOST", "SMTP_PORT", "SMTP_FROM", "SMTP_SECURE", "SMTP_USER", "SMTP_PASSWORD"],
            "secretNames": ["POSTGRES_PASSWORD", "SESSION_PROOF_SECRET", "ASSISTANT_OOD_TOKEN",
                            "AI_API_KEY", "VECTOR_INGRESS_TOKEN", "AUTH_CHALLENGE_SECRET", "SMTP_PASSWORD"],
        },
        "network": {"public": "TLS reverse proxy to loopback frontend:3001", "backendPort": 3000,
                    "oodPort": 8090, "private": ["postgres", "backend", "worker", "ood"]},
        "health": {"frontend": "/api/health", "backend": "/api/health", "ood": "/health",
                   "postgres": "pg_isready", "worker": "scripts/worker-health.ts"},
        "checks": {"sourceDrill": "pass", "isolatedMixedLoad": "evidence/mixed-load.json",
                   "registryPullByDigest": "pass", "bundleRehearsal": "separate CI job",
                   "ci": f"https://github.com/SamDerden/vector_prof/actions/runs/{run}" if run else None},
        "rollback": {"baseline": "no traffic switched on first deployment",
                     "existingDatabase": "retain original volume and restore a verified encrypted backup to a separate empty database"},
    }
    (root / "manifest.json").write_text(json.dumps(docs, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def read_manifest(root, expected):
    require(SHA.fullmatch(expected), "Supply the reviewed 40-character Git SHA.")
    manifest = json.loads(read_json(root / "manifest.json"))
    require(manifest["schemaVersion"] == 1 and manifest["gitSha"] == expected, "Manifest revision mismatch.")
    require(set(manifest["images"]) == set(SERVICES), "Incorrect image set.")
    require(manifest["platform"] in ("linux/amd64", "linux/arm64"), "Unsupported bundle platform.")
    for service, image in manifest["images"].items():
        require(re.fullmatch(fr"vector-{service}:{expected}-[a-z0-9.-]+", image["tag"]), "Image tag mismatch.")
        require(image["archive"] == f"images/{service}.tar.gz", "Unexpected archive path.")
        require(DIGEST.fullmatch(image["configDigest"]) and DIGEST.fullmatch(image["registryManifestDigest"]), "Invalid image digest.")
    return manifest


def verify(root, expected, scope="all"):
    require(scope in ("all", "runtime"), "Unknown verification scope.")
    manifest = read_manifest(root, expected)
    entries = {}
    for line in (root / "SHA256SUMS").read_text().splitlines():
        match = re.fullmatch(r"([a-f0-9]{64})  \./(.+)", line)
        require(match, "Malformed checksum entry.")
        sha, name = match.groups()
        require(FILE.fullmatch(name) and not Path(name).is_absolute() and ".." not in Path(name).parts,
                "Unsafe checksum path.")
        require(name not in entries and name != "SHA256SUMS", "Duplicate checksum path.")
        entries[name] = sha
    content = list(root.rglob("*"))
    require(not any(p.is_symlink() for p in content), "Bundle symlinks are forbidden.")
    actual = {p.relative_to(root).as_posix() for p in content if p.is_file()} - {"SHA256SUMS"}
    archives = {image["archive"]: image["sha256"] for image in manifest["images"].values()}
    require(all(entries.get(name) == sha for name, sha in archives.items()), "Image archive checksum mismatch.")
    config_only = scope == "runtime" and not archives.keys() & actual
    expected_files = entries.keys() - archives.keys() if config_only else entries.keys()
    require("manifest.json" in entries and expected_files == actual, "Unlisted or missing bundle files.")
    for name in sorted(expected_files):
        require(digest(root / name) == entries[name], f"Checksum mismatch: {name}")
    print(f"Verified {'registry deployment configuration' if config_only else 'bundle files and image archives'} for {expected}.")


def metadata(root, expected):
    manifest = read_manifest(root, expected)
    print(manifest["platform"])
    migrations = manifest["migrations"]
    require(migrations and all(re.fullmatch(r"\d{3}_[a-z0-9_]+\.sql", m) for m in migrations), "Invalid migration history.")
    for service in SERVICES:
        image = manifest["images"][service]
        print("\t".join((service, image["tag"], image["configDigest"], image["registryManifestDigest"],
                         image["archive"], str(int(image["imageBytes"])))))


if __name__ == "__main__":
    try:
        action, directory, *arguments = sys.argv[1:]
        root = Path(directory).resolve(strict=True)
        {"create": create, "verify": verify, "metadata": metadata}[action](root, *arguments)
    except (ValueError, KeyError, OSError, TypeError) as error:
        raise SystemExit(f"Bundle manifest error: {error}") from None
