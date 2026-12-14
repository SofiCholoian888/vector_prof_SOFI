"""Build the versioned, weak-labelled Russian public supplement for OOD."""
import argparse
import bz2
import gzip
import hashlib
import json
import re
import shutil
import unicodedata
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from urllib.request import urlopen

from corpus import HERE, SEED, catalog, digest, dump_json, normalized, read_rows, validate
from train import load_corpus

MIXED = HERE / "mixed"
SPLIT_SIZE = {"train": 40000, "validation": 5000, "test": 5000}
CAPS = {
    "massive": {"train": 5000, "validation": 800, "test": 1400},
    "rubq": {"train": 460, "validation": 0, "test": 1500},
    "oasst1": {"train": 800, "validation": 100, "test": 100},
}
CATEGORIES = re.compile(
    r"^(?:alarm|audio|cooking|datetime|iot|music|news|play|recommendation|takeaway|transport|weather)_"
    r"|^qa_(?:currency|definition|factoid|maths|stock)$|^general_joke$"
)
CAREER = re.compile(
    r"професси|профориент|профпроб|карьер|ваканси|стажир|резюме|трудоустрой|"
    r"собеседован|зарплат|заработ[окк]|работодател|рабоч(?:ая|ее|ий|ую) мест|"
    r"вуз\b|университет|колледж|техникум|поступлен|поступ[иа]ть|педагог|"
    r"квалификац|сертификат|портфолио|навык|научит(?:ься)?|учит(?:ься|еля)|обучен|"
    r"должност|специальност|\b(?:работа|работать|работает|работают|заниматься)\b",
    re.I,
)
CONTACT = re.compile(
    r"https?://|www\.|[\w.+-]+@[\w.-]+\.[a-zа-я]{2,}|"
    r"(?<!\w)@[\w_]{3,}|(?<!\d)(?:[+\d][\s().-]*){8,}|"
    r"\b(?:мой|наш|личный)\s+(?:адрес|номер|телефон|паспорт|email)\b|"
    r"\b(?:дом|квартира|улица|ул\.)\s*[\d№]",
    re.I,
)
SENSITIVE = re.compile(
    r"порн|суицид|самоубий|наркот|террор|взрывчат|бомб[ауе]|оружи|"
    r"похити|взлом|обойти защит|эксплоит|политическ|нацист|пропаганд|"
    r"диагноз|лечить|дозировк|больниц|препарат|секс|убий|изнасил|"
    r"\b(?:матерись|урод|идиот|дебил)\b",
    re.I,
)
FOLLOWUP = re.compile(
    r"^(?:(?:а|и|ну|да)\s+)?(?:как|почему|зачем|где|когда|сколько|что)\s+"
    r"(?:это|так|там|тогда|именно|насч[её]т|с этим)(?:\s+\w+){0,3}[?!.]*$",
    re.I,
)


@dataclass(frozen=True)
class Candidate:
    source: str
    key: str
    group: str
    split: str
    question: str
    intent: str
    attribution: str = ""


def stable(text):
    return int.from_bytes(hashlib.sha256(f"{SEED}:{text}".encode()).digest()[:8], "big")


def partition(group):
    bucket = stable(group) % 10
    return "validation" if bucket == 0 else "test" if bucket == 1 else "train"


def clean_prompt(value):
    if not isinstance(value, str) or len(value) > 500:
        return None
    if any(unicodedata.category(c).startswith("C") and c not in "\n\r\t" for c in value):
        return None
    if any(char in value for char in ("<", ">", "`", "{", "}")):
        return None
    sentence = " ".join(unicodedata.normalize("NFC", value).split())
    letters = [c for c in sentence if c.isalpha()]
    cyr = sum("CYRILLIC" in unicodedata.name(c, "") for c in letters)
    if not 10 <= len(sentence) <= 240 or not letters or cyr / len(letters) < .83:
        return None
    if any(pattern.search(sentence) for pattern in (CAREER, CONTACT, SENSITIVE, FOLLOWUP)):
        return None
    return sentence


def grouped_key(question):
    words = [re.sub(r"\d+", "0", word) for word in normalized(question).split()]
    return " ".join(sorted(words))


def ingest_tatoeba(cache):
    with bz2.open(cache / "tatoeba-rus.tsv.bz2", "rt", encoding="utf-8") as stream:
        for line in stream:
            parts = line.rstrip("\n").split("\t")
            if len(parts) != 6:
                continue
            sid, lang, question, author, _, _ = parts
            if (lang != "rus" or not sid.isdigit() or not question.endswith("?")
                    or len(question.split()) < 5 or not re.fullmatch(r"[\w.-]{1,64}", author)):
                continue
            group = f"tatoeba-author:{author}"
            yield Candidate("tatoeba", sid, group, partition(group), question, "general_question", author)


def ingest(cache, source):
    if source == "tatoeba":
        yield from ingest_tatoeba(cache)
    elif source == "massive":
        for split in SPLIT_SIZE:
            for raw in read_rows(cache / f"massive-{split}.json.gz"):
                intent = raw["label_text"]
                if CATEGORIES.search(intent):
                    key = str(raw["id"])
                    yield Candidate(source, key, f"{source}:{key}", split, raw["text"], intent)
    elif source == "rubq":
        for raw_split, split in (("dev", "train"), ("test", "test")):
            for raw in json.loads((cache / f"rubq-{raw_split}.json").read_text(encoding="utf-8")):
                key = str(raw["uid"])
                yield Candidate(source, key, f"{source}:{key}", split, raw["question_text"], "factoid")
    else:
        for raw in read_rows(cache / "oasst1.jsonl.gz"):
            if (raw.get("lang") != "ru" or raw.get("role") != "prompter" or raw.get("parent_id")
                    or raw.get("synthetic") is not False or raw.get("deleted") is not False
                    or raw.get("review_result") is not True):
                continue
            if any(raw.get("labels", {}).get(flag, {}).get("value", 0) > .15 for flag in
                   ("toxicity", "spam", "violence", "sexual_content", "pii")):
                continue
            key = raw["message_id"]
            group = f"oasst1-tree:{raw['message_tree_id']}"
            yield Candidate(source, key, group, partition(group), raw["text"], "public_request")


def ensure_inputs(cache, provenance, download):
    cache.mkdir(parents=True, exist_ok=True)
    for info in provenance.values():
        for filename, metadata in info["inputs"].items():
            path = cache / filename
            if not path.is_file() and download:
                tmp = path.with_suffix(path.suffix + ".part")
                with urlopen(metadata["url"], timeout=45) as response, tmp.open("wb") as target:
                    shutil.copyfileobj(response, target)
                if digest(tmp) != metadata["sha256"]:
                    tmp.unlink()
                    raise ValueError(f"Input revision differs for {filename}")
                tmp.replace(path)
            if not path.is_file() or digest(path) != metadata["sha256"]:
                raise ValueError(f"Missing or changed input: {path}")


def balance_tatoeba(candidates, targets):
    groups = defaultdict(list)
    for items in candidates.values():
        for row, question in items:
            groups[row.group].append((row, question))
    buckets = defaultdict(list)
    for group, items in sorted(groups.items(), key=lambda item: stable(item[0])):
        # A few contributors have tens of thousands of lines. Reserve several
        # smaller contributors for holdouts without splitting any contributor.
        split = "train"
        if len(items) <= 6000:
            for holdout in ("validation", "test"):
                if len(buckets[holdout]) < targets[holdout] * 1.30:
                    split = holdout
                    break
        buckets[split].extend((Candidate(row.source, row.key, row.group, split, row.question,
                                         row.intent, row.attribution), question) for row, question in items)
    return buckets


def select(cache, base_rows):
    seen = {grouped_key(row["question"]) for row in base_rows}
    counts = Counter()
    audit = defaultdict(Counter)
    output = []
    for name in ("massive", "rubq", "oasst1", "tatoeba"):
        targets = CAPS.get(name, {s: n - counts[s] for s, n in SPLIT_SIZE.items()})
        candidates = defaultdict(list)
        for row in ingest(cache, name):
            audit[name]["considered"] += 1
            if question := clean_prompt(row.question):
                candidates[row.split].append((row, question))
            else:
                audit[name]["filtered"] += 1
        if name == "tatoeba":
            candidates = balance_tatoeba(candidates, targets)
        for split in ("test", "validation", "train"):
            picked = 0
            for row, question in sorted(candidates[split], key=lambda item: stable(f"{name}:{item[0].key}")):
                if picked >= targets[split]:
                    break
                key = grouped_key(question)
                if key in seen:
                    audit[name]["duplicate_or_normalized_overlap"] += 1
                    continue
                seen.add(key)
                output.append((row, question))
                picked += 1
            audit[name][split] = picked
            counts[split] += picked
        print(name, dict(audit[name]), flush=True)
    if counts != SPLIT_SIZE:
        raise ValueError(f"Not enough licensed external examples: {dict(counts)}")
    return output, {name: dict(values) for name, values in audit.items()}


def make_rows(examples, professions):
    ids = sorted(professions)
    for source, question in examples:
        stamp = f"{source.source}:{source.key}"
        code = stable(stamp)
        profession_id = ids[code % len(ids)]
        reference = stamp if not source.attribution else f"{stamp}:{source.attribution}"
        yield {
            "sample_id": f"ext-{stamp}", "profession_id": profession_id,
            "profession_name": professions[profession_id]["name"],
            "age_group": "6-8" if (code // len(ids)) % 2 == 0 else "9-11",
            "question": question, "dialogue_history": [], "relevance_label": "out_of_domain",
            "intent": f"external_{source.intent}", "requires_context": False, "security_label": "safe",
            "expected_action": "redirect", "difficulty": "standard",
            "paraphrase_group_id": source.group, "contrast_group_id": None,
            "is_synthetic": False, "source_type": "licensed_open_data", "source_ref": reference,
            "review_status": "pending", "split": source.split,
        }


def write_gzip(path, rows):
    with path.open("wb") as raw, gzip.GzipFile(filename="", fileobj=raw, mode="wb", mtime=0) as stream:
        for row in rows:
            stream.write((json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8"))


def run(cache, output, *, download=False):
    provenance = json.loads((MIXED / "sources.json").read_text(encoding="utf-8"))
    inputs, base = HERE / "corpus.jsonl.gz", catalog()
    rows, manifest = load_corpus(inputs)
    ensure_inputs(cache, provenance, download)
    selected, audit = select(cache, rows)
    supplement = list(make_rows(selected, base))
    validate(rows + supplement, base)
    output.mkdir(parents=True, exist_ok=True)
    chunk = output / "external.jsonl.gz"
    write_gzip(chunk, supplement)
    mix = rows + supplement
    dump_json(output / "manifest.json", {
        "dataset_version": "vector-ood-mixed-100k-v1",
        "base_sha256": manifest["corpus_sha256"], "catalog_sha256": manifest["catalog_sha256"],
        "schema_sha256": manifest["schema_sha256"], "external_sha256": digest(chunk),
        "provenance_sha256": digest(MIXED / "sources.json"),
        "records": len(mix), "synthetic": len(rows), "external_human_text": len(supplement),
        "splits": dict(Counter(row["split"] for row in mix)),
        "labels": dict(Counter(row["relevance_label"] for row in mix)),
        "external_split_counts": SPLIT_SIZE, "import": audit,
        "external_label_policy": "weak OOD label; school profession and age assigned for comparison, never original metadata",
        "external_licensing": "See sources.json and NOTICE.md. Preserve per-source attribution and terms.",
        "expert_independent_challenge": False,
    })
    return chunk


def export_combined(chunk, destination):
    rows, base_manifest = load_corpus(HERE / "corpus.jsonl.gz")
    manifest = json.loads((chunk.parent / "manifest.json").read_text(encoding="utf-8"))
    if (manifest["base_sha256"] != base_manifest["corpus_sha256"]
            or manifest["external_sha256"] != digest(chunk)
            or manifest["provenance_sha256"] != digest(MIXED / "sources.json")):
        raise ValueError("Corpus or provenance mismatch")
    supplements = read_rows(chunk)
    if len(rows) + len(supplements) != manifest["records"]:
        raise ValueError("Merged corpus cardinality mismatch")
    write_gzip(destination, rows + supplements)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, help="Directory with pinned upstream inputs for rebuilding the supplement")
    parser.add_argument("--output", default=MIXED, type=Path)
    parser.add_argument("--download", action="store_true")
    parser.add_argument("--combined", type=Path, help="Optionally export the merged 100k records as JSONL.gz")
    args = parser.parse_args()
    if not args.cache and (args.download or not args.combined):
        parser.error("Provide --cache to rebuild, or --combined to assemble the committed shards")
    result = run(args.cache, args.output, download=args.download) if args.cache else args.output / "external.jsonl.gz"
    if args.combined:
        export_combined(result, args.combined)
