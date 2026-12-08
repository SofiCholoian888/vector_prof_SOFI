"""Label-independent catalog/context features for a new research representation.

Legacy artifacts are unchanged. Only a manifest declaring context-v2 uses these
features; inference and training use exactly the same implementation.
"""
from functools import lru_cache
import re
from corpus import catalog, normalized

@lru_cache(maxsize=1)
def _lexicon():
    professions = catalog()
    names = {normalized(p["name"]): pid for pid, p in professions.items()}
    terms = sorted((name for name in names if name), key=len, reverse=True)
    pattern = re.compile(r"(?<!\w)(?:" + "|".join(re.escape(t) for t in terms) + r")(?!\w)")
    return professions, names, pattern

def features(row):
    professions, names, pattern = _lexicon()
    name = normalized(row["profession_name"])
    pid = row.get("profession_id") or names.get(name)
    current = professions.get(pid, {})
    question = normalized(row["question"])
    history = normalized(" ".join(t["content"] for t in row["dialogue_history"][-6:]))
    mentioned = {names[m.group()] for m in pattern.finditer(question)}
    history_mentions = {names[m.group()] for m in pattern.finditer(history)}
    others = mentioned - {pid}
    same_industry = any(professions[x]["industry_id"] == current.get("industry_id") for x in others)
    skill_names = [normalized(s.get("name", "")) for s in current.get("skills", []) if isinstance(s, dict)]
    skill_hit = any(s and len(s) >= 4 and re.search(r"(?<!\w)" + re.escape(s) + r"(?!\w)", question) for s in skill_names)
    return {
        "selected_title": pid in mentioned,
        "other_title": bool(others),
        "other_same_industry": same_industry,
        "selected_in_history": pid in history_mentions,
        "other_in_history": bool(history_mentions - {pid}),
        "history_present": bool(history),
        "short_question": len(question.split()) <= 4,
        "skill_match": skill_hit,
        "comparison_cue": bool(re.search(r"\b(?:сравн\w*|отлич\w*|общ\w*|смеж\w*|похож\w*)\b", question)),
        "reference_cue": bool(re.search(r"\b(?:это|этот|эта|там|тогда|они|такой|этого)\b", question)),
        "personal_errand": bool(re.search(r"\b(?:куп\w*|достав\w*|подар\w*|вечерин\w*|домашк\w*|рецепт\w*|анекдот\w*)\b", question)),
    }

def enrich(row, base):
    signals = features(row)
    # Include positive and negative indicators; no label, split, source or sample ID.
    return base + " Контекстные признаки: " + " ".join(
        "ctx_" + key + ("_yes" if val else "_no") for key, val in sorted(signals.items())
    )
