-- PERF-02/04: индекс позиции FIFO, аддитивно; не трогаем чужие данные.
-- Нумерацию 017/018 резервируем под отдельные интеграционные работы BvB/PDF.
CREATE INDEX IF NOT EXISTS generation_jobs_pending_fifo_idx
  ON generation_jobs (created_at, id)
  WHERE status = 'pending';
