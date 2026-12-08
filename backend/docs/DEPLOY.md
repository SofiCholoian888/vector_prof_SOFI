# Развёртывание backend MVP

Инструкция описывает **подготовку** бесплатного или условно-бесплатного хостинга Next.js + PostgreSQL. Она **не подтверждает**, что выбранный тариф останется бесплатным, что GigaChat доступен с облачных IP или что деплой уже выполнен. Деплой в облако без отдельного разрешения не производился.

Рекомендуемая связка для учебной среды: **Vercel** (приложение) + **Supabase** (PostgreSQL 15/16). Локально по-прежнему используется Docker PostgreSQL 16.

## Что нужно заранее

- Аккаунты Vercel и Supabase (или другой хост Postgres).
- Доступ к AI Gateway (совместимый с OpenAI Chat Completions) для GigaChat. Если шлюз доступен только из корпоративной сети, облачный Vercel **не сможет** вызвать модель.
- Актуальный исходный каталог — `data/Навигатор Екб v3.xlsx`. Его необходимо включать в сборку вместе с JSON в `data/` (`outputFileTracingIncludes` и Dockerfile). Файл v1 сохраняется только для исторического сравнения, не как источник импорта. Перед `db:seed` проверяйте схему, ID и связи v3; запуск импорта с `--apply` допускается только после проверки плана изменений и резервной копии PostgreSQL. Обновление Excel само по себе не обновляет `navigator_full_graph.json`, RAG-индекс или записи PostgreSQL.
- Секреты только в панели хостинга, не в Git. Не копируйте значения из `.env.local`.

## Ограничения тарифов (проверить на дату деплоя)

Значения ниже — типичные ограничения публичных тарифов на конец 2026 года; перед деплоем сверьтесь с текущими страницами тарифов.

| Сервис | Что обычно даёт бесплатный/hobby тариф | Риск для этого проекта |
|---|---|---|
| Vercel Hobby | Serverless/Node runtime, лимиты по длительности функции и числу вызовов | Генерация рекомендаций держит HTTP-запрос до `AI_TIMEOUT_MS` (по умолчанию 45 с). Если лимит функции меньше, клиент получит обрыв. |
| Supabase Free | Небольшой Postgres, проект может **засыпать** при простое | После паузы первые запросы к `/api/health` вернут 503, пока база не проснётся. |
| Connection pooling | Порт 6543 (transaction pooler) vs 5432 (прямое соединение) | `pg` с транзакциями (`BEGIN` на диагностике) лучше направлять на **session pooler / direct** (обычно 5432), не на transaction mode, либо использовать pooler с поддержкой подготовленных транзакций. |
| GigaChat / AI Gateway | Сетевой allowlist, квоты, ключ | С IP Vercel шлюз может отвечать 401/403/timeout. Это блокера облачного MVP, не баг кода. |

## 1. База данных (Supabase)

1. Создайте проект. Регион ближе к пользователям (например Frankfurt / Stockholm).
2. В Settings → Database скопируйте URI. В `.env` хостинга используйте **подставные** имена, реальный пароль только в панели:
   - `DATABASE_URL=postgresql://postgres.<project>:PASSWORD@aws-0-REGION.pooler.supabase.com:5432/postgres`
   - `PGSSL=true`
   - `PGSSL_REJECT_UNAUTHORIZED=true` (оставьте true, если сертификат проверяется)
3. Примените миграции **с машины, у которой есть сеть до Supabase**, не из продакшен-кода при каждом запросе:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
   Для seed нужен Excel-каталог. `npm run db:seed:mocks` загружает 15 тестовых учеников как сессии с диагностикой; не запускайте это на базе с реальными школьниками.
4. Не выполняйте `DROP`/`TRUNCATE` и не указывайте production URL в локальных экспериментах.

Миграции аддитивные: `001_initial_schema.sql`, `002_catalog_extension.sql`, `003_clarifications_and_pathways.sql`.

## 2. Приложение (Vercel)

1. Импортируйте репозиторий. Framework preset: Next.js.
2. Environment variables (фиктивные примеры, не секреты):
   ```
   DATABASE_URL=postgresql://postgres.xxxx:replace-with-password@aws-0-eu-central-1.pooler.supabase.com:5432/postgres
   PGSSL=true
   AI_API_BASE_URL=https://litellmru.ds-hub-cf.ru/v1
   AI_API_KEY=replace-with-ai-gateway-key
   AI_MODEL=GigaChat-3-Lightning
   LLM_EMBEDDINGS_MODEL=EmbeddingsGigaR
   EMBEDDING_QUERY_MODE=plain
   AI_TIMEOUT_MS=45000
   ```
   Если в окружении задан `LLM_MODEL`, пайплайн берёт модель из него.
   Для конфигурации, проверенной в AI‑02, задайте `LLM_MODEL=GigaChat-3-Lightning`.
   [Результаты живых прогонов](hypothesis-quality-followup.md)
3. Root directory — корень этого проекта (`package.json` с `next`).
4. Build command: `npm run build`. Install: `npm install`.
5. После деплоя проверьте `GET /api/health`. Ожидается `database: "connected"`. Поле `aiConfigured` равно `true`, только если заданы три AI-переменные; это **не** проверка, что шлюз отвечает.
6. Затем `GET /api/professions` — каталог должен быть непустым после seed.

## 3. Проверка сети до GigaChat

С локальной машины (если шлюз доступен):

```bash
curl -X POST http://localhost:3000/api/recommendations/generate \
  -H "Content-Type: application/json" \
  -H "X-Session-ID: <uuid-сессии-с-диагностикой>" \
  -d "{}"
```

Ожидаемые статусы:

- `201` — модель ответила, результат сохранён.
- `502` — шлюз или JSON модели непригодны.
- `503` — нет конфигурации AI или пустой каталог / устаревшая схема.
- `504` — таймаут.

С Vercel тот же запрос может получить `502`/`504`, если корпоративный шлюз недоступен из интернета. Тогда варианты (согласовать отдельно): туннель/прокси в разрешённой сети, другой endpoint, или ручной прогон рекомендаций только локально.

## 4. Docker (альтернатива облаку)

```bash
docker compose up --build
docker compose exec app npm run db:migrate
docker compose exec app npm run db:seed
```

`DATABASE_URL` внутри app-контейнера указывает на хост `db`, с хоста — на `localhost:5433`.

Секреты (`AI_API_KEY`, пароль Postgres) только в env хоста или Docker secrets, не в образе и не в Git. `.env.local` в `.gitignore`.

После старта контейнера миграции **не** выполняются сами: их нужно вызвать отдельно (`docker compose exec app npm run db:migrate`). Приложение без миграции 003 не сохранит уточнения и `pathways`.

Проверка после выката (делает инфраструктура, не этот репозиторий): `GET /api/health`, `GET /api/professions`, затем один generate на тестовой сессии.

## 5. Чего эта инструкция не делает

- Не деплоит проект.
- Не гарантирует бесплатность тарифов.
- Не настраивает авторизацию, RLS и соответствие 152-ФЗ.
- Не открывает доступ к GigaChat с облачных IP.


## Дополнение 01.12.2026: действующий Railway, очередь и осторожное масштабирование

Исторические указания выше описывают старую учебную конфигурацию, а не текущую установку. Для нового Railway используется проект `hopeful-learning` с раздельными сервисами `vector_prof`, `backend`, `worker`, `Postgres`, `ood`. Прямое обращение к backend — по приватной сети; публичный домен только у frontend. `GENERATION_WORKER_ENABLED=true` требуется именно на Backend, иначе очередь не используется. Worker должен получать `DATABASE_URL` и `AI_API_KEY` через защищённые ссылочные переменные; отправка секретов в Git запрещена. Задать одинаковое `GENERATION_CONCURRENCY=20` на Worker и Backend, `GENERATION_QUEUE_LIMIT=180` на Backend. Не устанавливать `GENERATION_GATEWAY_CAPACITY_VERIFIED=true` до утверждения квоты шлюза и живого нагрузочного прогона. Для 30+170/50+150 сверить pool и max_connections, замерить p95/p99, 429/5xx, стоимость. Для OOD модель ещё не принята, shadow не означает enforce. Деплой считать успешным только после статус SUCCESS и проверки /api/health. [Подробный runbook PERF](../../docs/performance-2026-12-01/README.md).


## Disaster Recovery: проверка 04.12.2026

Production-резервирование отложено решением PM. Не запускать pg_dump production или восстановление без разрешения, утверждённого защищённого хранилища и отдельной цели восстановления. Не использовать GitHub и публичные артефакты для данных пользователей.

Изолированная проверка: workflow `postgres-acceptance.yml`, `backend/scripts/dr-isolated-restore.mjs`. Только локальный синтетический PostgreSQL, `DR_CONFIRM_SYNTHETIC=true`, сверка идентификатора Docker-контейнера, порта и идентификатора БД. Скрипт создаёт новый архив с правами 0600, восстанавливает в новую случайно именованную БД одной транзакцией с `--exit-on-error`, проверяет хеши всех таблиц и определения ограничений, удаляет только свои временные ресурсы. Не предназначен для подключения к production.

Доказательство: Actions 47333118124, job 145041572053: архив 213074 байта, dump 219 мс, restore 376 мс, совпадение всех таблиц, 149 валидированных ограничений. Это лабораторное время, не production RTO. Production RPO/RTO неизвестны, пока не утверждены расписание, retention, шифрование, доступы и не выполнен отдельный drill на разрешённой копии. Для промышленного восстановления: остановить приём записей по согласованному регламенту; выбрать проверенный snapshot/архив; восстановить только в изолированную новую БД; сверить SHA, миграции, UUID, FK, историю и очереди; провести smoke; переключение на восстановленную БД и откат — только после отдельного согласования. До этого статус production DR — DEFERRED BY PM.
