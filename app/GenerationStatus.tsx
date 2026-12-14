import Image from "next/image";
import type { GenerationQueueUpdate } from "@/lib/demo-backend";
import { imageSize } from "@/lib/image-sizes";

const waiting = "/assets/mascots/snegurochka/snegurochka_wait.webp";
const queued = "/assets/mascots/leshii/leshii_wait.webp";
const recovery = "/assets/mascots/snegurochka/snegurochka_recover.webp";

export default function GenerationStatus({ busy, queue, error, onRetry, onEdit }: {
  busy: boolean;
  queue: GenerationQueueUpdate | null;
  error: string;
  onRetry: () => void;
  onEdit?: () => void;
}) {
  const phase = queue?.jobStatus === "pending" ? "Ожидание в очереди" : queue?.jobStatus === "running" ? "Подбор рекомендаций" : "Подготовка запроса";
  const art = busy ? (queue?.jobStatus === "pending" ? queued : waiting) : recovery;

  return (
    <section className="vector-analysis-screen" aria-labelledby="generation-title">
      <div className="vector-analysis-copy">
        <h1 id="generation-title">{busy ? "Подбираем твой маршрут" : "Подбор маршрута приостановлен"}</h1>
        {busy ? (
          <>
            <div className="progress vector-indeterminate" role="progressbar" aria-label={phase}><span /></div>
            <div role="status" aria-live="polite">
              <p>{phase}</p>
              {queue?.jobStatus === "pending" && (
                <p>
                  {queue.queuePosition !== null && <>Место в очереди {queue.queuePosition}. </>}
                  {queue.estimatedWaitSeconds !== null && <>Примерное ожидание до начала подбора {queue.estimatedWaitSeconds} сек. </>}
                  Можно обновить страницу. Задача сохранена на сервере.
                </p>
              )}
            </div>
          </>
        ) : (
          <>
            <p role="alert" className="error">{error || "Не удалось получить результат"}</p>
            {onEdit && <button type="button" className="pill" onClick={onEdit}>Уточнить ответы</button>}
            <button type="button" className="pill primary" onClick={onRetry}>Повторить анализ</button>
          </>
        )}
      </div>
      <Image className="vector-analysis-art" src={art} alt="" {...imageSize(art)} sizes="(max-width: 700px) 150px, 300px" />
    </section>
  );
}
