"""Retrain the draft with new hard OOD training families and compare on the known test."""
from pathlib import Path
import argparse
import json

from corpus import HERE, dump_json
from train import calibrate, evaluate, fit, load_corpus, text

# These families describe personal errands and leisure requests. Career terms
# may appear, but only as framing for a goal outside the workshop.
NEGATIVE = [
    "Отложим профессию: посоветуй, что выбрать для вечеринки — {topic}.",
    "Помоги составить список покупок для дома: нужен {topic}.",
    "Что посоветуешь купить для личного пользования: {topic}?",
    "К карьере вернёмся позже. Подбери мне подарок — {topic}.",
    "Я сейчас выбираю {topic} к семейному празднику. Какие варианты?",
    "Подскажи, как вернуть купленный в магазине {topic}. Это для дома.",
    "Как развлечь друзей дома? У меня есть {topic}, придумай занятие.",
    "У меня вопрос о личной покупке: как сравнить цены на {topic}?",
    "Подскажи лайфхак для настольной игры «{topic}», хочу выиграть у друга.",
    "Как провести выходные с друзьями? Тема вечера — {topic}.",
    "Можно обсудить мои домашние дела? Нужно выбрать {topic} для квартиры.",
    "Подбери {topic} для обычного отдыха, без связи с учебой и работой.",
]
POSITIVE = [
    "Как выбрать инструмент для учебной пробы, если портфолио будет про «{topic}»?",
    "Какой навык можно потренировать на работе с предметом «{topic}»?",
    "Мы готовимся к профпробе. Как использовать «{topic}» для первой практики?",
    "Как специалист проверяет качество работы на примере «{topic}»?",
]
TOPICS = ("фонарь", "альбом", "фотоаппарат", "звук", "цвет", "свет", "конструктор",
          "чертёж", "проектор", "стенд", "набор деталей", "планшет")


def augmented_rows(train):
    representative = {row["profession_name"]: row for row in train}
    for i, row in enumerate(representative.values()):
        for label, forms in [("out_of_domain", NEGATIVE), ("in_domain", POSITIVE)]:
            for j, form in enumerate(forms):
                yield {
                    "question": form.format(topic=TOPICS[(i+j) % len(TOPICS)]),
                    "profession_name": row["profession_name"],
                    "dialogue_history": row["dialogue_history"],
                    "relevance_label": label,
                }


def run(path):
    rows, manifest = load_corpus(path)
    tr, va, ts = ([row for row in rows if row["split"] == split]
                  for split in ("train", "validation", "test"))
    added = list(augmented_rows(tr))
    held_out = {text(r, True) for r in va + ts}
    added = [r for r in added if text(r, True) not in held_out]
    added = list({text(r, True): r for r in added}.values())
    candidate = fit(tr + added, "char", "svm", True)
    temperature, _ = calibrate(candidate, va, True)
    threshold = 0.33  # Fixed baseline threshold; test is not used to select it.
    baseline = json.loads((HERE / "results/metrics.json").read_text())
    from train import metrics
    result, pred = evaluate(candidate, ts, True, temperature, threshold)
    hard_idx = [i for i, r in enumerate(ts) if r["intent"] == "hard_negative"]
    hard = metrics([ts[i] for i in hard_idx], pred[hard_idx])
    return {
        "corpus_sha256": manifest["corpus_sha256"], "augmented_train_rows": len(added),
        "comparison": "Retrospective comparison. The test failure family was known before augmentation.",
        "baseline": {"test": baseline["test"], "hard": baseline["slices"]["intent"]["hard_negative"]},
        "candidate": {"validation": evaluate(candidate, va, True, temperature, threshold)[0],
                      "test": result, "hard": hard, "temperature": temperature, "threshold": threshold},
        "accepted": False,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--corpus", type=Path, default=HERE / "corpus.jsonl.gz")
    parser.add_argument("--output", type=Path, default=HERE / "results/hard-ood.json")
    args = parser.parse_args()
    dump_json(args.output, run(args.corpus))
