"use client";
import Image from "next/image";

import { useState } from "react";

import "./start.css";

type Entry = {
  id: "questionnaire" | "demo" | "import";
  badge: string;
  title: string;
  lead: string;
  expect: string;
  time: string;
  needs: string;
  next: string[];
  action: string;
};

const entries: Entry[] = [
  {
    id: "questionnaire",
    badge: "Основной путь",
    title: "Пройти анкету",
    lead: "Ответить на вопросы о своих интересах и получить профессиональные гипотезы на основе результатов.",
    expect: "Личный профиль интересов, гипотезы о профессиях, подборка проб и маршрут по региону.",
    time: "10–15 минут",
    needs: "Только класс — регистрация не требуется.",
    next: ["Выбрать класс и способ начала", "Ответить на вопросы анкеты", "Уточнить шесть деталей", "Получить гипотезы и маршрут"],
    action: "Начать анкету →",
  },
  {
    id: "demo",
    badge: "Без своих ответов",
    title: "Посмотреть демо",
    lead: "Пройти весь путь на одном из 15 готовых профилей учеников — чтобы понять, как устроен сервис.",
    expect: "Тот же результат, что и в анкете, но по ответам демо-ученика. Данные помечены как демонстрационные.",
    time: "5 минут",
    needs: "Ничего не нужно — профили уже заполнены.",
    next: ["Выбрать демо-профиль", "Ответить на 6 уточняющих вопросов", "Посмотреть гипотезы", "Скачать маршрут"],
    action: "Открыть 15 профилей →",
  },
  {
    id: "import",
    badge: "Если диагностика уже пройдена",
    title: "Загрузить PDF «Билета в будущее»",
    lead: "Импортировать результаты диагностики с платформы «Билет в будущее» и продолжить без повторной анкеты.",
    expect: "Прочитанные ответы, уточняющие вопросы и дальнейший маршрут — как при обычной анкете.",
    time: "1–2 минуты",
    needs: "PDF до 10 МБ и до 20 страниц, с текстовым слоем.",
    next: ["Указать класс", "Выбрать PDF с результатами", "Дождаться распознавания", "Продолжить к уточнениям"],
    action: "Загрузить PDF →",
  },
];

const ages = [
  { label: "1–5 классы", title: "Пробую и открываю", desc: "Анкета-приключение со Снегурочкой и Лешим", grade: 1, min: 1, max: 5 },
  { label: "6–8 классы", title: "Исследую и выбираю", desc: "Гипотезы, пробы и кружки региона", grade: 7, min: 6, max: 8 },
  { label: "9–11 классы", title: "Строю конкретный маршрут", desc: "Профиль профессии, обучение и план", grade: 10, min: 9, max: 11 },
];

export default function StartChoices({
  grade,
  onGradeChange,
  onStart,
  onDemo,
  onImport,
}: {
  grade: number;
  onGradeChange: (grade: number) => void;
  onStart: () => void;
  onDemo: () => void;
  onImport: () => void;
}) {
  const [focused, setFocused] = useState<Entry["id"] | null>(null);
  const selected = entries.find((entry) => entry.id === focused) ?? null;
  const run = (id: Entry["id"]) => (id === "demo" ? onDemo() : id === "import" ? onImport() : onStart());

  return (
    <section className="start-screen" aria-labelledby="start-title">
      <header className="start-head">
        <div>
          <span className="start-eyebrow">НАЧАЛО · ТРИ ВХОДА</span>
          <h1 id="start-title">Как хочешь начать?</h1>
          <p>
            Все три пути ведут к одному результату: профиль интересов, профессиональные гипотезы и маршрут по Свердловской области.
            Выбери тот, который удобнее сейчас.
          </p>
        </div>
        <Image src="/assets/mascots/snegurochka/snegurochka_greet_left.png" alt="" width={1312} height={1199} sizes="(max-width: 700px) 40vw, 260px" />
      </header>

      <div className="start-entries" role="list">
        {entries.map((entry) => (
          <article key={entry.id} className={`start-entry${focused === entry.id ? " focused" : ""}`} role="listitem">
            <div className="start-entry-top">
              <span className={`start-badge start-badge-${entry.id}`}>{entry.badge}</span>
              <span className="start-time">≈ {entry.time}</span>
            </div>
            <h2>{entry.title}</h2>
            <p className="start-lead">{entry.lead}</p>
            <dl className="start-facts">
              <div>
                <dt>Что получишь</dt>
                <dd>{entry.expect}</dd>
              </div>
              <div>
                <dt>Что нужно</dt>
                <dd>{entry.needs}</dd>
              </div>
            </dl>
            <ol className="start-steps">
              {entry.next.map((step, index) => (
                <li key={step}>
                  <span>{index + 1}</span>
                  {step}
                </li>
              ))}
            </ol>
            <div className="start-entry-actions">
              <button
                type="button"
                className="pill primary small"
                onClick={() => run(entry.id)}
                onFocus={() => setFocused(entry.id)}
                disabled={entry.id === "questionnaire" && !(grade >= 1 && grade <= 11)}
                aria-describedby={`start-next-${entry.id}`}
              >
                {entry.action}
              </button>
              <button
                type="button"
                className="start-detail"
                aria-pressed={focused === entry.id}
                onClick={() => setFocused(focused === entry.id ? null : entry.id)}
              >
                {focused === entry.id ? "Скрыть шаги" : "Что будет дальше"}
              </button>
            </div>
            <small id={`start-next-${entry.id}`} className="start-next">
              Дальше: {entry.next.join(" → ")}
            </small>
          </article>
        ))}
      </div>

      {selected && (
        <div className="start-summary" role="status">
          <b>{selected.title}</b>
          <span>
            Ожидаемый результат: {selected.expect} Шаги: {selected.next.join(" → ")}.
          </span>
        </div>
      )}

      <div className="start-age">
        <div className="start-age-copy">
          <h2>Возрастные группы</h2>
          <p>Интерфейс и рекомендации подстраиваются под класс. Выбери группу — сразу откроется анкета для этого возраста.</p>
        </div>
        <label className="start-grade">
          <span>Твой класс</span>
          <select id="start-grade" value={grade} onChange={(event) => onGradeChange(Number(event.target.value))}>
            {Array.from({ length: 11 }, (_, index) => (
              <option key={index} value={index + 1}>
                {index + 1} класс
              </option>
            ))}
          </select>
        </label>
        <div className="start-age-grid">
          {ages.map((age) => (
            <button
              key={age.label}
              type="button"
              className={`start-age-card${grade >= age.min && grade <= age.max ? " active" : ""}`}
              onClick={() => {
                onGradeChange(age.grade);
                onStart();
              }}
            >
              <b>{age.label}</b>
              <strong>{age.title}</strong>
              <span>{age.desc}</span>
              <i aria-hidden="true">→</i>
            </button>
          ))}
        </div>
        <small className="start-age-note">
          Для 1–5 классов — короткая анкета-приключение; для 6–8 — исследование направлений; для 9–11 — конкретный маршрут с обучением.
        </small>
      </div>

      <p className="start-footnote">
        Результат сохраняется в браузере и на сервере: к нему можно вернуться. В личном кабинете результат привязывается к аккаунту,
        чтобы не потерялся при очистке браузера.
      </p>
    </section>
  );
}
