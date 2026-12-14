import Image from "next/image";
import { imageSize } from "@/lib/image-sizes";

const waiting = "/assets/mascots/snegurochka/snegurochka_wait.webp";
const recovery = "/assets/mascots/snegurochka/snegurochka_recover.webp";

export default function GenerationStatus({ busy, error, onRetry, onEdit }: { busy: boolean; error: string | null; onRetry: () => void; onEdit: () => void }) {
  const art = busy ? waiting : recovery;
  return (
    <section className="vector-analysis-screen" aria-labelledby="generation-title">
      <div className="vector-analysis-copy">
        <h1 id="generation-title">{busy ? "Подбираем твой маршрут" : "Не удалось подобрать маршрут"}</h1>
        {busy ? (
          <>
            <p role="status">Формируем рекомендации по твоим ответам…</p>
            <div className="progress vector-indeterminate" role="progressbar" aria-label="Подбор рекомендаций"><span /></div>
          </>
        ) : (
          <>
            <p role="alert">{error ?? "Попробуй ещё раз."}</p>
            <button type="button" className="pill primary" onClick={onRetry}>Повторить анализ</button>
            <button type="button" className="pill outline" onClick={onEdit}>Уточнить ответы</button>
          </>
        )}
      </div>
      <Image className="vector-analysis-art" src={art} alt="" {...imageSize(art)} sizes="(max-width: 700px) 150px, 240px" />
    </section>
  );
}
