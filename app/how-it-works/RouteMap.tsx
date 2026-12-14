"use client";

import { useState } from "react";
import styles from "./how-it-works.module.css";

import { diagnosticBands } from "./diagnostic-bands";

export default function RouteMap() {
  const [band, setBand] = useState(0);
  const steps = [
    ["Начни с диагностики", band >= 2 ? "Ответь на вопросы или загрузи результаты «Билета в будущее»." : "Расскажи, какие занятия тебя увлекают."],
    ["Получишь рекомендации", "По твоим ответам «Вектор» соберёт профиль интересов."],
    [band >= 2 ? "Открой профессиональные гипотезы" : "Открой подходящие направления", band >= 2 ? "Посмотри, с какими профессиями стоит познакомиться." : "Выбери темы и занятия, которые хочется исследовать."],
    [band >= 2 ? "Исследуй профессии" : "Исследуй направления", band >= 2 ? "Узнай, чем занимаются специалисты и что им пригодится в работе." : "Посмотри, чем можно заняться в каждом направлении."],
    [band >= 2 ? "Выбери профессиональную пробу" : "Попробуй новое занятие", band >= 2 ? "Найди пробу или самостоятельное задание, чтобы проверить интерес на практике." : "Начни с доступных по возрасту занятий и идей для практики."],
    ["Найди возможности для обучения", band === 3 ? "Подбери кружки, курсы и программы в колледжах и вузах." : "Подбери кружки, клубы и курсы по интересам."],
    ["Собери свой маршрут", "Сохрани интересные варианты и выбери, с чего начнёшь."],
  ];
  return (
    <>
      <fieldset className={styles.bandPicker}>
        <legend>Посмотри путь для своего класса</legend>
        {diagnosticBands.map(({ label }, index) => (
          <label key={label}>
            <input type="radio" name="route-band" checked={band === index} onChange={() => setBand(index)} />
            <span>{label}</span>
          </label>
        ))}
      </fieldset>
      <ol className={styles.roadmap}>
        {steps.map(([title, detail], index) => (
          <li key={index}>
            <span className={styles.marker} aria-hidden="true">{index + 1}</span>
            <div><h3>{title}</h3><p>{detail}</p></div>
          </li>
        ))}
      </ol>
    </>
  );
}
