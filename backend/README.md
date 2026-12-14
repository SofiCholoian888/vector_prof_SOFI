# Профессиональный навигатор — backend

**Актуальный публичный адрес Railway (с 14.12.2026):** https://vector-app.up.railway.app/ Публичный адрес используется для доступа к Frontend и проксируемому `/api`; приватный адрес Backend не изменяется.

Пользовательские сценарии, проверки возраста и границы браузерной приёмки описаны в [документации интерфейса](../docs/frontend/README.md). Клиент показывает состояние очереди из полей API и восстанавливает принятые задания по диагностической сессии.

Backend платформы школьной профориентации «Вектор» (Свердловская область). Стек: Next.js 15 Route Handlers, TypeScript, PostgreSQL (локальный Docker — 16), Zod, GigaChat через OpenAI-совместимый API.

**Актуализация: 03.12.2026.** Источник текущего статуса — [корневой README](../README.md); контракты — [инвентарь API](../docs/API_ROUTE_INVENTORY.md).

Целевой сценарий: школьник выбирает трек, проходит диагностику, отвечает на шесть обязательных уточняющих вопросов в соответствующем сценарии, получает гипотезы профессий и три варианта следующего шага (кружок, колледж, онлайн-курс) **только из проверенного каталога**. Числовые RIASEC-баллы школьника не считаются. Runtime использует версионированный каталог Data Freeze 1 и предусмотренные semantic/retrieval fallback; передача урезанного каталога сама по себе не является векторным RAG. Классы 1–5, 6–8 и 9–11 различаются согласно [возрастной политике](config/age_policy.json).

## Что реализовано

- PostgreSQL 16 (Docker Compose), аддитивные миграции, seed каталога из Excel.
- Сессии, диагностика, уточняющие ответы, рекомендации, рефлексия.
- JSON-данные: `data/agent_clarification.json` (6 вопросов), `data/bilet_questions_master.json`, `data/mock_students_data.json` (15 учеников), `data/navigator_full_graph.json` (overlay графа).
- Актуальный список маршрутов: `../docs/API_ROUTE_INVENTORY.md`. Исторический путь ученика (`docs/API.md`):
  - `GET /api/health`
  - `POST /api/track/select`
  - `GET /api/session`
  - `GET /api/diagnostic/questions`
  - `POST /api/diagnostic/submit`
  - `GET /api/diagnostic/latest`
  - `GET /api/clarification/questions`
  - `POST /api/clarification/submit`
  - `POST /api/recommendations/generate`
  - `GET /api/recommendations`
  - `GET /api/trials`
  - `GET /api/professions`, `GET /api/professions/[id]`
  - `POST /api/reflection`, `GET /api/reflection`
- Zod для старых и новых payload. Идентификатор сессии — заголовок `X-Session-ID` (UUID); в production владение подтверждается proof-cookie, аккаунт использует отдельную auth-cookie и CSRF.
- Импорт PDF «Билет в будущее» для 6–11, отдельные диагностики и уточнения, генерация через worker, личный кабинет, одноразовые коды, маршрут с версионированием, PDF и отправка отчёта, самостоятельные шаги.
- Мастерская: без production-mock, квоты 3 анонимно / 15 на аккаунт-профессию / 60 в UTC-сутки, серверный остаток, транзакционная финализация и восстановление lease. Миграции 020–022 добавляют квоты, обезличенные метрики и метаданные восстановления. [Условия выпуска OOD](../docs/ood-release-gates.md).

Статус готовности: `docs/MVP_STATUS.md`. Подготовка хостинга: `docs/DEPLOY.md`.

## Запуск локально

Требования: Docker Desktop, Node.js 22+, npm.

1. Скопировать переменные (фиктивные значения, без реальных секретов в Git):
   ```bash
   cp .env.example .env.local
   ```
2. Запустить PostgreSQL:
   ```bash
   docker compose up -d db
   ```
3. Установить зависимости:
   ```bash
   npm ci
   ```
4. Миграции и каталог:
   ```bash
   npm run db:migrate
   npm run db:seed
   ```
   Опционально 15 тестовых сессий с ответами:
   ```bash
   npm run db:seed:mocks
   ```
   UUID мок-сессии: `11111111-1111-4111-8111-` + `student_id` с паддингом до 12 знаков (ученик 1 → `...000000000001`).
5. Приложение:
   ```bash
   npm run dev
   ```
6. Проверка: `http://localhost:3000/api/health`.

`DATABASE_URL` на хосте использует `localhost:5433`. В app-контейнере — hostname `db`.

## Полный запуск в Docker

```bash
docker compose up --build
docker compose exec app npm run db:migrate
docker compose exec app npm run db:seed
```

## Проверки

```bash
npm run typecheck
npm run lint
npm test
npm run build
npm run e2e:storage
npm run e2e:mocks
```

`e2e:storage` требует запущенный API и PostgreSQL; создаёт новые тестовые сессии и не удаляет данные. Оба live-скрипта хранят proof-cookie отдельно для каждой сессии, передают Idempotency-Key и ждут HTTP 202 до завершения задания. Для удалённого стенда необходимо явно установить `E2E_CONFIRM_REMOTE_WRITES=true`; старые серверы запрещены. `node scripts/run-mock-students.mjs --persist --ai=15` проверяет все 15 демопрофилей с указанием класса и `demoStudentId`. Перед AI требуется `E2E_CLARIFICATIONS_FILE` — JSON-объект с ключами student_id и шестью утверждёнными синтетическими ответами `{questionId, answer}` для каждого профиля. Без фикстуры AI не запускается. Не считать успешный HTTP-ответ доказательством качества гипотез.

Smoke API (нужен запущенный `npm run dev` и миграции):

```powershell
powershell -ExecutionPolicy Bypass -File scripts/check-api.ps1
```

`POST /api/recommendations/generate` в smoke-тесте допускает 201/502/503/504: успех зависит от ключа и сети до AI Gateway. Интеграционные тесты с реальной БД запускайте только против **отдельной** тестовой базы.

## Примеры API

Сессия передаётся заголовком `X-Session-ID`, не полем JSON.

### Трек

```bash
curl -X POST http://localhost:3000/api/track/select \
  -H "Content-Type: application/json" \
  -H "X-Session-ID: 6f9619ff-8b86-4011-a42d-00cf4fc964ff" \
  -d '{"trackType":"explore"}'
```

`trackType`: `explore`, `interests`, `known_direction`.

### Диагностика

```bash
curl -X POST http://localhost:3000/api/diagnostic/submit \
  -H "Content-Type: application/json" \
  -H "X-Session-ID: 6f9619ff-8b86-4011-a42d-00cf4fc964ff" \
  -d '{"answers":[{"questionId":"q1","answer":"technology"},{"questionId":"q2","answer":true}]}'
```

Сначала нужен `/api/track/select`. Опционально в том же теле: `clarificationAnswers` (1–6 вопросов агента).

### Уточнения

```bash
curl http://localhost:3000/api/clarification/questions
curl -X POST http://localhost:3000/api/clarification/submit \
  -H "Content-Type: application/json" \
  -H "X-Session-ID: 6f9619ff-8b86-4011-a42d-00cf4fc964ff" \
  -d '{"answers":[{"questionId":"agent_q2_work_style","answer":"team"}]}'
```

### Рекомендации

Нужны `AI_API_BASE_URL`, `AI_API_KEY`, `AI_MODEL` в `.env.local` и сохранённая диагностика.

Для корпоративного LiteLLM базовый URL — `https://litellmru.ds-hub-cf.ru` **без `/v1`** и без суффикса endpoint. Backend и Worker используют этот же адрес. Клиент `gatewayEndpoint` добавляет `/chat/completions` для GigaChat-3-Lightning или `/embeddings` для EmbeddingsGigaR; итоговые URL не содержат `/v1`. `LLM_BASE_URL`, если задан, имеет приоритет над `AI_API_BASE_URL`: не оставляйте там старый адрес. Ключ передаётся только через серверный секрет.


```bash
curl -X POST http://localhost:3000/api/recommendations/generate \
  -H "Content-Type: application/json" \
  -H "X-Session-ID: 6f9619ff-8b86-d011-b42d-00cf4fc964ff"
```

Успех — **201** для готового результата либо **202** для асинхронного задания; статус проверяется через `GET /api/recommendations/jobs/{requestId}`. Для нового запроса используйте `Idempotency-Key` (UUID); для защищённой сессии требуется proof-cookie, полученная при её создании. В ответе есть прежние поля (`summary`, `hypotheses`, `trials`, `nextStep`) и аддитивное `nextStepOptions` (кружок / колледж / курс). Если в каталоге нет проверенных данных, `available: false` и пояснение, контакты не выдумываются.

`fitScore` — относительный порядок гипотез модели (`scoreKind: "relative_ranking"`), не процент соответствия и не RIASEC школьника.

Для 1–5 классов политика назначает промпт `nav-1-5` и результат с интересами и занятиями. Повторный запрос использует ограничения словаря, длины и допустимых ссылок на ответы из младшего сценария. Валидатор проверяет уникальность направлений и соответствие подтверждающих ответов выбранному направлению. [Возрастная политика](config/age_policy.json) · [API рекомендаций](docs/API.md)

04.12.2026 живой последовательный прогон сохранил и перечитал 15 из 15 результатов. 12 результатов пришли от LLM и три — из каталога в режиме `retrieval_only`. Все 13 профилей 6–11 классов получили пять гипотез. Показатели относятся к запуску 04.12. [Журнал GitHub Actions](https://github.com/SamDerden/vector_prof/actions/runs/47372878691)

## Ограничения

- `X-Session-ID` не является аутентификацией. При `NODE_ENV=production` или `SESSION_PROOF_ENFORCED=true` требуется proof-cookie и `SESSION_PROOF_SECRET` (не менее 32 UTF-8 байт). Не отключать проверку владения в production. Примеры curl выше иллюстрируют payload локального стенда; при включённом proof сохраняйте и передавайте cookie.
- Административный login и RLS не реализованы.
- Перед реальными школьниками нужны 152-ФЗ, согласия и политика хранения.
- `.env.local` и секреты не коммитить.
- Версии и здоровье сервисов проверяются по активным deployment ID Railway. Backend использует `/api/health`. Состояние миграций проверяется отдельно на изолированной копии. [Подготовка релиза](../docs/release-preflight.md)
- Data Freeze содержит 42 самостоятельных шага; AN-05.16 (152) хранится как отдельный кандидат с запретом публикации. Не заменять рабочий Excel/JSON архивным пакетом.
- OOD: rules до независимой приёмки; `accepted=false`. Проверка шлюза и реальный shadow/canary отдельно от зелёного CI.


## Очередь и нагрузка — актуализация 1 декабря 2026

На Railway отдельный `worker:generation` обрабатывает задания; Backend с `GENERATION_WORKER_ENABLED=true` только включает асинхронную очередь. `GENERATION_EMBEDDED_WORKER_ENABLED` по умолчанию выключен в Railway и наследует очередь на локальном стенде. Не включайте встроенный обработчик одновременно с отдельным Worker. Мы предусмотрели `GENERATION_WORKER_ENABLED=true`, `GENERATION_QUEUE_LIMIT=180` и ограниченную параллельность `GENERATION_CONCURRENCY=20`. Без проверки gateway нельзя повышать concurrency свыше 20. `GET /api/recommendations/jobs/{requestId}` возвращает собственные статус, позицию и приблизительное ожидание; 429 означает отказ в постановке при заполнении очереди, **не потерю сохранённой диагностики**. Конфигурация, переменные Railway, план PERF-01—PERF-10 и критерии приёмки находятся в [общей документации](../docs/performance-2026-12-01/README.md). На изолированном совместном стенде проверены 500 созданных сессий, 20 захваченных worker jobs с имитацией AI, 180 pending, отказ 201-й задаче и 50 запросов мастерской. Это не результат live-теста корпоративного шлюза. См. [release gates](../docs/ood-release-gates.md).

## Git и CI

Единственная постоянная ветка — `main`. История старых веток сохранена архивным merge-коммитом `24c5f4a3`; код и каталог не изменялись. На этом SHA успешно завершены Frontend, Backend и E2E. Временные ветки и PR предназначены для новых задач; не переписывать историю и не возвращать устаревшие файлы поверх актуальных. Защита main рекомендована, на момент сверки не включена.


### Диагностика SMTP в Railway

При запуске Node.js в Railway проверка SMTP проходит по TLS до EHLO и AUTH. `/api/health` показывает результат в `readiness.smtpConnectivity`. Проверка доставки требует отдельного тестового письма. Публичную регистрацию можно открыть после подтверждения согласованного почтового транспорта.
