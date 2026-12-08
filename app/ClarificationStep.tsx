import Image from "next/image";
import { clarificationImage } from "@/lib/clarification-images";
import type { ClarificationQuestion } from "@/lib/demo-backend";
import { imageSize } from "@/lib/image-sizes";

const questionGuides: Record<string, string> = {
  agent_q1_likes: "/assets/mascots/snegurochka/snegurochka_curious.webp",
  agent_q2_work_style: "/assets/mascots/leshii/leshii_gesture.png",
  agent_q3_tasks: "/assets/mascots/leshii/leshii_idea.webp",
  agent_q4_experience: "/assets/mascots/leshii/leshii_telescope.webp",
  agent_q5_format: "/assets/mascots/snegurochka/snegurochka_tablet.png",
  agent_q6_constraints: "/assets/mascots/snegurochka/snegurochka_alternative.webp",
};

type ClarificationStepProps = {
  questions: ClarificationQuestion[];
  index: number;
  selected: number[];
  grade: number;
  loadError: string;
  customAnswer?: string;
  onCustomAnswer?: (value: string) => void;
  backLabel: string;
  onChoose: (index: number) => void;
  onNext: () => void;
  onBack: () => void;
  onRetry: () => void;
};

export default function ClarificationStep({
  questions, index, selected, grade, loadError, customAnswer, onCustomAnswer, backLabel, onChoose, onNext, onBack, onRetry,
}: ClarificationStepProps) {
  const question = questions[index];
  const guide = question && grade <= 5 && questionGuides[question.question_id];
  const final = index === questions.length - 1;

  return (
    <section className="demo-quiz-screen" aria-labelledby="clarification-title">
      <header className="clarification-hero">
        <div>
          <h1 id="clarification-title">Узнаём твои интересы</h1>
          <p>{grade <= 4 ? "Выбирай то, что тебе нравится. Любой ответ подходит." : "Шесть вопросов помогут точнее подобрать возможности по твоим интересам."}</p>
        </div>
        {guide && <Image className="clarification-hero-image" src={guide} alt="" {...imageSize(guide)} sizes="150px" />}
      </header>
      {question ? (
        <>
          <ol className="clarification-progress" aria-label={`Вопрос ${index + 1} из ${questions.length}`}>
            {questions.map((item, position) => (
              <li key={item.question_id} className={position === index ? "active" : position < index ? "complete" : undefined} aria-current={position === index ? "step" : undefined}>
                {position + 1}
              </li>
            ))}
          </ol>
          <div className="demo-quiz-heading">
            <h2 id="clarification-question" aria-live="polite">{question.text}</h2>
            {!/\(.*выбрать.*\)/i.test(question.text) && <p className="muted">{question.type === "multi_choice" ? "Можно выбрать несколько вариантов" : "Выбери один вариант"}</p>}
          </div>
          <div className="illustrated-options" role="group" aria-labelledby="clarification-question">
            {question.options.map((option, position) => {
              const art = clarificationImage(question.question_id, option.value);
              const pressed = selected.includes(position);
              return (
                <button key={`${question.question_id}-${option.value}`} type="button" className={`illustrated-option${grade <= 4 ? " primary-illustrated-option" : ""}${pressed ? " selected" : ""}`} aria-pressed={pressed} onClick={() => onChoose(position)}>
                  {art && <Image className="clarification-option-image" src={art} alt="" width={480} height={320} sizes="(max-width: 700px) 140px, 96px" />}
                  <span className="illustrated-option-caption"><span className="selection-circle" aria-hidden="true">{pressed ? "✓" : ""}</span><strong>{option.label}</strong></span>
                </button>
              );
            })}
          </div>
          {customAnswer !== undefined && selected.some(position => question.options[position]?.allow_custom_text) && (
            <label className="field-label">Что именно ты имеешь в виду?
              <textarea className="custom" maxLength={300} value={customAnswer} onChange={event => onCustomAnswer?.(event.target.value)} />
            </label>
          )}
        </>
      ) : loadError ? (
        <div className="clarification-load-error">
          <Image src="/assets/mascots/snegurochka/snegurochka_confused.webp" alt="" width={512} height={512} sizes="76px" />
          <div><p className="error" role="alert">{loadError}</p><button type="button" className="pill outline" onClick={onRetry}>Повторить загрузку</button></div>
        </div>
      ) : <p role="status">Загружаем уточняющие вопросы…</p>}
      <div className="demo-quiz-actions">
        <button type="button" className="pill outline" onClick={onBack}>← {index === 0 ? backLabel : "Назад"}</button>
        <button type="button" className="pill primary" disabled={!question || selected.length === 0} onClick={onNext}>{final ? "Завершить опрос →" : "Далее →"}</button>
      </div>
    </section>
  );
}
