import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";

export type DiagnosticQuestionData = {
  id: string;
  text: string;
  options: Array<{ value: string; label: string }>;
  maxSelections: number;
};

const support = "/assets/mascots/snegurochka/snegurochka_curious.webp";
const focus = "/assets/mascots/leshii/leshii_focus.webp";

type Props = {
  question: DiagnosticQuestionData;
  index: number;
  count: number;
  grade: number;
  selected: string[];
  onChoose: (value: string) => void;
  onText: (value: string) => void;
  onBack: () => void;
  onNext: () => void;
};

export default function DiagnosticQuestion({ question, index, count, grade, selected, onChoose, onText, onBack, onNext }: Props) {
  const text = question.text.replace(/\s*\([^)]*(?:выбрать|вариант|ответ)[^)]*\)\s*$/i, "").trim();
  const guide = index % 2 === 0 ? support : focus;
  const final = index + 1 === count;
  return (
    <section className="demo-quiz-screen diagnostic-panel" aria-labelledby="diagnostic-question">
      <header className="question-header">
        <div>
          <div className="question-progress">
            <span>Вопрос {index + 1} из {count}</span>
            <progress aria-label="Прогресс анкеты" value={index + 1} max={count} />
          </div>
          <h1 id="diagnostic-question" aria-live="polite">{text}</h1>
          {question.options.length > 0 && <p>{question.maxSelections > 1 ? `Можно выбрать до ${question.maxSelections} вариантов` : "Выбери один вариант"}</p>}
        </div>
        {grade <= 5 && <Image className="question-mascot" src={guide} alt="" {...imageSize(guide)} sizes="(max-width: 700px) 72px, 112px" />}
      </header>
      {question.options.length ? (
        <div className={`option-list diagnostic-options${grade <= 4 ? " diagnostic-options-primary" : ""}`} role="group" aria-labelledby="diagnostic-question">
          {question.options.map(option => {
            const pressed = selected.includes(option.value);
            return (
              <button type="button" className={`option${pressed ? " selected" : ""}`} key={option.value} aria-pressed={pressed} onClick={() => onChoose(option.value)}>
                <span className="selection-circle" aria-hidden="true">{pressed ? "✓" : ""}</span>
                <span>{option.label}</span>
              </button>
            );
          })}
        </div>
      ) : <input aria-label="Твой ответ" placeholder="Введи ответ" value={selected[0] || ""} onChange={event => onText(event.target.value)} />}
      <div className="demo-quiz-actions">
        <button type="button" className="pill outline" onClick={onBack}>← Назад</button>
        <button type="button" className="pill primary" disabled={!selected[0]} onClick={onNext}>{final ? "Перейти к 6 уточнениям →" : "Далее →"}</button>
      </div>
    </section>
  );
}
