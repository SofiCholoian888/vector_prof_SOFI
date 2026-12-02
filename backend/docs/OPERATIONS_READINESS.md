# Эксплуатационная готовность backend

Проверки ниже для администратора стенда. Этот набор изменений не трогал Railway, переменные окружения сервера и боевую базу. Код ownership в production берётся из main: проверка включена, когда `NODE_ENV=production`, даже без `SESSION_PROOF_ENFORCED`. На сервер это не выкатывалось.

## Инцидент: генерация не сохраняется

Один `GET /api/health`. Снять `revision`, `database`, `sessionOwnership`, `generationWorker`, `aiConfigured`. Генерацию не вызывать.

В логах за час посчитать `generation_result` по `httpStatus` и `errorCode`. Искать строку `recommendation persist failed` и `Session ownership is not configured`. Тела ответов и ответы учеников не читать.

Read-only SQL, без персональных колонок:

`SELECT status, count(*) FROM generation_jobs WHERE updated_at > now() - interval '1 hour' GROUP BY status;`

`SELECT key, used FROM request_budgets WHERE key IN ('generate:global', 'ai:global:day');`

`SELECT filename FROM schema_migrations ORDER BY filename;`

Пока эти три показателя не сняты, публичный `502` не считается подтверждённым.

## Включение ownership

Код включает проверку при `NODE_ENV=production` даже без `SESSION_PROOF_ENFORCED`. Перед выкладкой: секрет длиннее 32 байт, браузер ходит на тот же origin, у текущих сессий есть cookie, старые сессии с пустым `expires_at` не удалять. Флаг отдельно не включать, пока этот список не закрыт.

Первый адрес в `X-Forwarded-For` влияет на отдельный in-memory лимит. Клиент может его подменить. Это не граница доверенного прокси и не признак готовности production.

## Health

`GET /api/health` без сессии. `200` и `database: "connected"` значат, что выполнен `SELECT 1`. `503` значит, что база недоступна. `aiConfigured` смотрит только на наличие `AI_API_BASE_URL`, `AI_API_KEY` и `AI_MODEL`. `embeddingsConfigured` смотрит только на наличие `LLM_EMBEDDINGS_MODEL`. Ни то ни другое не вызывает шлюз.

## Worker

API сам worker не запускает. Для дожима задач после обрыва нужен второй процесс из каталога backend:

`npm run worker:generation`

Ему нужны тот же код, что у API, и `DATABASE_URL`. Пока worker не запущен, запрос с ключом всё равно выполняет генерацию внутри API. Worker нужен, чтобы поднять задачу с истёкшей арендой и не создать вторую рекомендацию. Останавливается он остановкой процесса, без удаления строк.

Откат релиза: остановить worker, вернуть предыдущий артефакт API, не выполнять миграции вниз. Миграции 009, `010_request_budgets` и `011_reflection_journey` только добавляют колонки или таблицу бюджета и не удаляют ответы. Номер 010 из main не переименовывался.

## Секреты и логи

`SESSION_PROOF_SECRET` не короче 32 байт и не включается в репозиторий. Флаг `SESSION_PROOF_ENFORCED` не ставить в `true`, пока существующие сессии не проверены отдельно. Новые события пишутся JSON-строкой и вырезают ответы, комментарии, cookie, токены и proof.

## Каталог и база

Источник graph id — `data/catalog.normalized.json`. Сверка:

`node --experimental-strip-types scripts/catalog-integrity.mjs`

Скрипт не открывает базу. SQL в его выводе только `SELECT`. Запускать эти запросы можно на стенде от роли без права записи. Пустые `graph_*` id не заполнять угаданными UUID.

Очистка сессий по умолчанию только считает строки с непустым и уже наступившим `expires_at`. Старые строки с `NULL` не входят в выборку.

`node --experimental-strip-types scripts/cleanup-expired-sessions.mjs`

Удаление требует одновременно `--apply` и `SESSION_CLEANUP_APPLY=yes`. На рабочей базе его не запускать из этого изменения.

## Удаление аккаунта

`DELETE /api/account` на сервере не включать этим изменением. Пока `AUTH_ACCOUNT_DELETION_ENABLED` не равен `true`, ответ `503 deletion_disabled` и строки не меняются. После включения удаляются личные строки аккаунта, а не отвязываются в анонимную сессию. Каталог и чужие аккаунты не входят в удаление. Миграцию `016_account_deletion.sql` на рабочую базу не применять, пока не снят backup и нет отдельного окна. Файл `015_account_deletion.sql` не используется: тот же переход внешнего ключа уже записан в 016, а номер 015 занят `015_assistant_ownership_usage.sql`.

## Резервная копия

Перед миграцией 009, 010 или 011 на рабочей базе снять дамп. Восстановление плана — в пустую базу, затем `npm run db:migrate`. Рабочую базу этим пакетом не мигрировать и не чистить. Миграции 001–011 применялись только на изолированном стенде `127.0.0.1:55432`.

## Откат

1. Остановить worker.
2. Вернуть предыдущий образ API.
3. Колонки `session_mode`, `expires_at` и `journey_step` можно оставить: старый код их не требует, если не внедрять SQL этого релиза.
4. Не удалять `reflections`, `recommendations` и ответы диагностики.


## Дополнение 01.12.2026: контроль PERF после релиза

Снять status всех сервисов Railway, SHA backend/frontend/worker, статус OOD, версию каталога, `/api/health`, без чтения пользовательских данных. Проверить `GENERATION_WORKER_ENABLED`, `GENERATION_CONCURRENCY`, `GENERATION_QUEUE_LIMIT`, наличие `AI_API_KEY` на Worker (только наличие переменной, не её значение). Read-only: `SELECT status, count(*) FROM generation_jobs GROUP BY status`. Логи `generation_result` собирать по httpStatus и errorCode; отдельно 429 queue_full и 5xx. При деградации вернуться к `20+180`, не включать необследованный высокий gateway concurrency. Критерии и необходимость отдельного live-прогона: [PERF](../../docs/performance-2026-12-01/README.md). Этот блок актуализирует старые сведения, не переписывает результат предыдущих аудитов.
