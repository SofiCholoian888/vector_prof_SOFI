# Реестр переменных развёртывания

**Актуальный публичный адрес Railway (с 14.12.2026):** https://vector-app.up.railway.app/ Публичный origin Frontend; не подставлять его вместо приватного `BACKEND_INTERNAL_URL` или `DATABASE_URL`.

FE — Frontend, BE — Backend, W — Worker, DB — PostgreSQL. Код читает переменные ниже. В графе Railway секреты и параметры провайдера поступают из утверждённого окружения. Пустое значение в примере означает отсутствие настройки.

## Сеть, база и версии

| Name | Service | Required | Secret | Назначение | Default / validation | Source | Environment / migration |
|---|---|---|---|---|---|---|---|
| `BACKEND_INTERNAL_URL` | FE | Да | Нет | Серверный rewrite `/api` | HTTP(S)-origin. Совпадает со сборкой | Private DNS | Пересоздать по DNS цели и пересобрать FE |
| `NEXT_PUBLIC_API_BASE_URL` | FE | Нет | Нет | Публичный префикс API | Пусто, API на том же origin | Сборка | Сохранить пустым для cookie и CSRF при переносе |
| `DATABASE_URL` | BE, W, миграции | Да | Да | Подключение PostgreSQL | URI `postgresql://` и отдельная роль. TLS для согласованного внешнего маршрута | Хранилище, приватная сеть | Новый URL и grants после restore |
| `DATABASE_POOL_MAX` | BE, W | Нет | Нет | Максимальный пул процесса | 30, целое 1–80 | Конфигурация | Сверить суммарно с max_connections |
| `DATABASE_CONNECT_TIMEOUT_MS` | BE, W | Нет | Нет | Таймаут соединения | 5000 мс, 1000–30000 | Конфигурация | Перенести или измерить |
| `PGSSL` | BE, W | По маршруту | Нет | TLS в драйвере | true при обязательном TLS | Конфигурация БД | Согласовать с URI и сертификатом цели |
| `PGSSL_REJECT_UNAUTHORIZED` | BE, W | При TLS | Нет | Проверка сертификата | true. Preflight отклоняет false | Конфигурация БД | Перенести |
| `PORT` | FE, BE, OOD | Да | Нет | Порт процесса | 3001 / 3000 / 8090 в архетипе | IaC, Compose | Пересоздать согласованно с ingress |
| `NODE_ENV` | FE, BE, W | Да | Нет | Runtime и security defaults | production для контейнеров | Node и контейнер | Пересоздать |
| `APP_ENV` | BE, W | Нет | Нет | Дополнительное определение production для AI guards | production активирует проверки | Оператор | Перенести при использовании |
| `APP_REVISION` | BE | Для provenance | Нет | Версия выпуска при запуске вне Railway | 40 hex из `VECTOR_BUILD_REVISION` | Сборка | Сгенерировать из checkout |
| `RAILWAY_GIT_COMMIT_SHA` | BE | Для provenance | Нет | Фактический commit GitHub-источника | 40 hex, передаёт Railway | Railway | Автоматически в новой цели |
| `RAILWAY_ENVIRONMENT_ID` | BE | Авто в Railway | Нет | Идентификация площадки, отключение implicit embedded Worker | ID окружения от Railway | Railway | Вне Railway фиксировать `GENERATION_EMBEDDED_WORKER_ENABLED=false` |
| `RAILWAY_PRIVATE_DOMAIN` | FE, BE, DB | Авто в Railway | Нет | Ссылки внутренних сервисов | Через Railway reference | Railway | Пересоздать по именам сервисов цели |
| `VERCEL_ENV`, `NEXT_RUNTIME`, `NEXT_DIST_DIR` | BE | Авто / dev | Нет | Метка legacy/provider, среда Next, путь сборки | В production контейнере `.next` | Next и платформа | Не копировать legacy значения |
| `POSTGRES_USER`, `POSTGRES_DB`, `PGDATA` | DB | При инициализации | Нет | Пользователь, база, путь cluster data | На Compose `vector`, `VECTOR_POSTGRES_DB`, образ PG18 | Профиль или образ БД | Создать цель и постоянный том |
| `POSTGRES_PASSWORD` | DB | Да | Да | Начальный пароль | Для Compose URI-безопасный, случайный. Для Railway из генератора/хранилища | Владелец секрета | Выдать новый |
| `PGHOST`, `PGPORT`, `PGUSER`, `PGDATABASE`, `SSL_CERT_DAYS` | DB | Авто | Нет | Шаблон PostgreSQL Railway | Действующие настройки шаблона | Railway | Получить из нового шаблона |
| `PGPASSWORD` | DB | Авто | Да | Учётные данные шаблона | В операторских утилитах применяется passfile | Railway | Новый секрет |
| `RAILPACK_NODE_VERSION`, `RAILPACK_PYTHON_VERSION`, `RAILPACK_INSTALL_CMD` | Сборка Railway | Legacy | Нет | Версии и команда старого builder | Новые сборки используют Dockerfile | Действующий Railway | Сохранить в инвентаризации, исключить из нового Docker builder |

## Авторизация и доставка

| Name | Service | Required | Secret | Назначение | Default / validation | Source | Environment / migration |
|---|---|---|---|---|---|---|---|
| `SESSION_PROOF_SECRET` | BE | Да | Да | Подпись proof-cookie владельца | ≥32 UTF-8 байт | Исходное хранилище | Перенести под тот же origin. Ротация потребует решения по сессиям |
| `SESSION_PROOF_ENFORCED` | BE | Нет | Нет | Включение proof в тестовом окружении | Production всегда проверяет proof | Конфигурация | Сохранить защищённое поведение |
| `SESSION_SECRET` | BE | Legacy | Да | Есть в Railway, код ownership его не читает | Критичен `SESSION_PROOF_SECRET` | Исходное окружение | Уточнить внешнего потребителя перед ротацией |
| `AUTH_REGISTRATION_ENABLED` | BE | По политике | Нет | Открытие регистрации | Закрыта до настройки разрешённой доставки | Владелец | Перенести состояние и проверить письма |
| `AUTH_ACCOUNT_DELETION_ENABLED` | BE | По политике | Нет | Запрос удаления аккаунта | Требуется явное true и миграция 016 | Владелец | Перенести по действующему решению |
| `AUTH_CHALLENGE_SECRET` | BE | При регистрации в portable | Да | HMAC кодов подтверждения | Отдельный устойчивый секрет, код legacy допускает proof-key fallback | Хранилище | Сохранить для действующих кодов или согласовать их повторную выдачу |
| `AUTH_EMAIL_TRANSPORT` | BE | Для доставки | Нет | HTTP или SMTP | `http`/ `smtp` в production | Оператор | Проверить разрешения тарифа |
| `AUTH_DELIVERY_URL` | BE | Для HTTP | Нет | Адрес сервиса доставки | HTTPS, доверенный endpoint | Провайдер | Согласовать адрес и доступ |
| `AUTH_DELIVERY_TOKEN` | BE | По HTTP контракту | Да | Доступ к сервису доставки | Токен отдельного scope | Провайдер | Перенести или перевыпустить |
| `AUTH_EMAIL_FILE_DIR` | BE | Dev | Нет | Локальный dev-outbox | Только разработка | Dev-среда | Не переносить dev-письма |
| `SMTP_HOST`, `SMTP_PORT` | BE | Для SMTP | Нет | Сервер и порт | Имя хоста, порт 1–65535. 465 для implicit TLS | SMTP провайдер | Проверить выход из целевой сети |
| `SMTP_FROM`, `SMTP_USER` | BE | Для SMTP | Защищённые | Отправитель и логин | Подтверждённый отправитель и разрешённая учётная запись | SMTP провайдер | Перенести совместно с авторизацией |
| `SMTP_PASSWORD` | BE | Для SMTP | Да | SMTP AUTH | Пароль приложения или эквивалентный разрешённый секрет | SMTP провайдер | Перенести или перевыпустить |
| `SMTP_SECURE` | BE | Для SMTP | Нет | Implicit TLS | true в проверенном production режиме | Оператор | Проверить для порта провайдера |

Origin, cookie и CSRF используют штатные правила Backend и относительные API FE. `NEXT_PUBLIC_API_BASE_URL` читается браузером. В него допускается только публичная конфигурация.

## Шлюз и поиск

Для корпоративного LiteLLM базовый URL — `https://litellmru.ds-hub-cf.ru` **без `/v1`** и без суффикса endpoint. Backend и Worker используют этот же адрес. Клиент `gatewayEndpoint` добавляет `/chat/completions` для GigaChat-3-Lightning или `/embeddings` для EmbeddingsGigaR; итоговые URL не содержат `/v1`. `LLM_BASE_URL`, если задан, имеет приоритет над `AI_API_BASE_URL`: не оставляйте там старый адрес. Ключ передаётся только через серверный секрет.

```dotenv
AI_API_BASE_URL=https://litellmru.ds-hub-cf.ru
AI_MODEL=GigaChat-3-Lightning
LLM_EMBEDDINGS_MODEL=EmbeddingsGigaR
# AI_API_KEY задаётся отдельно из защищённого хранилища.
```

Защита совместимости: для этого конкретного корпоративного HTTPS-хоста клиент удаляет устаревший суффикс `/v1`, если он остался в окружении. Для других провайдеров их собственные пути сохраняются. Исследовательский benchmark и диагностический proxy также используют корневой адрес. Фактические запросы: `POST https://litellmru.ds-hub-cf.ru/chat/completions` и `POST https://litellmru.ds-hub-cf.ru/embeddings`. Проверять оба маршрута авторизованным синтетическим запросом из целевой сети; наличие переменных или HTTP 200 без валидного результата не является приёмкой.

| Name | Service | Required | Secret | Назначение | Default / validation | Source | Environment / migration |
|---|---|---|---|---|---|---|---|
| `AI_API_BASE_URL`, `LLM_BASE_URL` | BE, W | Один URL | Нет | OpenAI-совместимый шлюз | `https://litellmru.ds-hub-cf.ru` (без `/v1`), LLM-имя имеет приоритет | Корпоративный шлюз | Проверить TLS, сетевой маршрут и доступ |
| `AI_API_KEY`, `LLM_API_KEY` | BE, W | Один ключ | Да | Авторизация шлюза | LLM-имя имеет приоритет | Хранилище | Требуется разрешение выдавшего ключа |
| `AI_MODEL`, `LLM_MODEL` | BE, W | Для живого AI | Нет | Chat model | GigaChat-3-Lightning в текущем контракте, LLM-имя имеет приоритет | Gateway | Перенести точное имя |
| `LLM_EMBEDDINGS_MODEL` | BE, W | Для semantic | Нет | Модель эмбеддингов | EmbeddingsGigaR, размерность 2560 | Gateway и индекс | Перенести имя и проверенный индекс |
| `EMBEDDING_QUERY_MODE` | BE, W | Нет | Нет | Префикс запроса эмбеддингов | plain на стенде. Enum в `embedding-query.ts` | Pipeline | Сверить с индексом |
| `REQUIRE_FREEZE_CATALOG` | BE, W | В portable | Нет | Обязательный канонический каталог | true | Политика данных | Перенести |
| `USE_MOCK_EMBEDDINGS` | BE, W | Dev | Нет | Тестовые эмбеддинги | В production запрещены | Тесты | Не переносить |
| `VECTOR_REQUIRE_LIVE_AI` | BE, W | В целевом IaC | Нет | Preflight живого Gateway | true в цели, false для изолированного drill | IaC и Compose | Явно установить |
| `AI_TIMEOUT_MS` | Конфигурация сборки | Legacy | Нет | Историческая настройка | Runtime таймауты определяются текущим AI pipeline, одна env-переменная не доказывает их значение | Старые примеры и контуры | Снять фактические latency и contract перед переносом |

## Очередь, лимиты, примерочная

| Name | Service | Required | Secret | Назначение | Default / validation | Source | Environment / migration |
|---|---|---|---|---|---|---|---|
| `GENERATION_WORKER_ENABLED` | BE | Да для очереди | Нет | Запись в очередь | true в переносимом окружении | IaC и Compose | Перенести |
| `GENERATION_EMBEDDED_WORKER_ENABLED` | BE | Да | Нет | Дополнительный локальный worker | false при отдельном Worker | IaC и Compose | Проверить отсутствие второго Worker |
| `GENERATION_CONCURRENCY` | BE, W | Для ёмкости | Нет | Active | 20, выше только после верификации квоты | Параметры шлюза | Согласовать под нагрузкой |
| `GENERATION_QUEUE_LIMIT` | BE | Для ёмкости | Нет | Ожидающие задачи | 180, диапазон 0–500 | Релизный контракт | Перенести |
| `GENERATION_GLOBAL_PER_MINUTE`, `GENERATION_SESSION_PER_MINUTE` | BE | Нет | Нет | Бюджет на минуту | 120 (1–1000), 5 (1–20) | Политика нагрузки | Сверить |
| `GENERATION_DAILY_BUDGET` | BE, W | Нет | Нет | Бюджет в сутки | 500 без отдельного подтверждения | Gateway quota | Согласовать |
| `GENERATION_ESTIMATE_SECONDS` | BE | Нет | Нет | Оценка ожидания | 25, диапазон 5–120 | Стендовые замеры | Уточнить после нагрузки |
| `GENERATION_GATEWAY_CAPACITY_VERIFIED`, `GENERATION_GATEWAY_BUDGET_VERIFIED` | BE, W | По релизу | Нет | Разрешение увеличенных лимитов | false до приёмки | Владелец Gateway | Сохранить gates |
| `RATE_LIMIT_GENERATION`, `RATE_LIMIT_READS`, `RATE_LIMIT_WRITES`, `RATE_LIMIT_TRACK_IP` | BE | Нет | Нет | Прикладные лимиты | Положительные значения, defaults в `abuse-guard.ts` | Политика безопасности | Сверить |
| `RATE_LIMIT_DISABLED` | BE | Dev | Нет | Тестовое отключение ограничений | В целевой сборке запрещено | Тесты | Не переносить |
| `VECTOR_INGRESS_TOKEN` | BE и reverse proxy | Для доверенного ingress | Да | Проверяет происхождение IP, выставленного на входе | 64 строчных hex-символа. Прокси перезаписывает `X-Vector-Proxy-Token` и `X-Vector-Client-IP` | Хранилище | Не передавать браузеру и не записывать в журналы |
| `VECTOR_PILOT_NAT_IPS` | BE | Для школьного пилота | Нет | Утверждённые внешние адреса школ | Индивидуальные IPv4/IPv6 через запятую | Сетевой администратор школы | Проверить фактический NAT |
| `VECTOR_PILOT_TRACK_LIMIT` | BE | Нет | Нет | Запросы начала диагностики с утверждённого NAT за минуту | 50–60, по умолчанию 60. Остальные получают 30. Общий предел 120 сохранён | Контракт пилота | Проверить 50 холодных сессий на целевом входе |
| `PERF_METRICS_TOKEN`, `ASSISTANT_MONITOR_TOKEN` | BE | Для внутреннего мониторинга | Да | Read-only мониторинг | Отдельные токены | Оператор | Перенести через хранилище |
| `ASSISTANT_ENABLED` | BE | По релизу | Нет | Допуск примерочной | true только по условиям выпуска | Владелец продукта | Перенести разрешённый режим |
| `ASSISTANT_DAILY_LIMIT` | BE | Нет | Нет | Квота на аккаунт в сутки | 60, допустимо 1–60 | Политика | Перенести |
| `ASSISTANT_MAX_CONCURRENT` | BE | Нет | Нет | Конкурентные запросы | 5, допустимо 1–20 | Политика нагрузки | Перенести |
| `ASSISTANT_RETENTION_DAYS` | BE | При выдаче | Нет | Срок хранения сообщений | Назначается в политике хранения, валидируется 1–365 | Владелец данных | Сохранить утверждённый срок |
| `ASSISTANT_OOD_MODE` | BE | По релизу | Нет | Режим классификации | rules по умолчанию, следующие режимы по gate | Владелец ML | Не менять релизное решение |
| `ASSISTANT_OOD_URL` | BE | Для обращения к OOD | Нет | URL сервиса | Origin приватного сервиса | IaC и Compose | Пересоздать DNS |
| `ASSISTANT_OOD_TOKEN` | BE, OOD | Для OOD | Да | Общий bearer | ≥24 UTF-8 байт, обе стороны согласованы | Хранилище | Перенести или совместно выдать новый |
| `ASSISTANT_OOD_ACCEPTED_VERSION`, `ASSISTANT_OOD_RELEASE_APPROVED_VERSION` | BE | Только при выпуске | Нет | Одобренная версия классификатора | Пусто до принятия | Контракт OOD | Оставить текущее решение |
| `ASSISTANT_OOD_CANARY_BPS`, `ASSISTANT_OOD_CANARY_SEED` | BE | Только в canary | Seed защищён | Доля и стабильное распределение rollout | По release gates, без новых значений при переносе | Владелец ML | Перенести только активный подтверждённый rollout |
| `ASSISTANT_EXTERNAL_SEARCH`, `ASSISTANT_SEARCH_DOMAINS` | BE | По релизу | Нет | Внешний поиск и allowlist | Выключен до приёмки | Владелец данных | Сохранить |
| `ASSISTANT_SEARCH_URL`, `ASSISTANT_SEARCH_TOKEN` | BE | Для включённого поиска | Token — да | Доступ к разрешённому провайдеру | HTTPS и утверждённый allowlist | Провайдер | Перенести или перевыпустить |

## Операции и тесты

| Name | Service | Required | Secret | Назначение | Default / validation | Source | Environment / migration |
|---|---|---|---|---|---|---|---|
| `VECTOR_TARGET_PROJECT_ID`, `VECTOR_TARGET_ENVIRONMENT_ID` | Railway IaC | Да | Нет | Явная цель | Совпадает с CLI context | Оператор | Задать для новой цели |
| `VECTOR_RAILWAY_PHASE`, `VECTOR_RELEASE_SHA` | Railway IaC | Да на release | Нет | Фаза и коммит | prepare, api, release. 40 hex на api/release | main и оператор | Выбрать для каждого выпуска |
| `VECTOR_BUILD_REVISION` | Docker build | Для provenance | Нет | Встраиваемый source SHA | 40 hex | checkout | Пересоздать |
| `VECTOR_POSTGRES_DB`, `VECTOR_FRONTEND_PORT` | Compose | Нет | Нет | Локальная цель и loopback-порт | vector_prof, 3001 | Compose | Перенести выбранную цель |
| `VECTOR_BACKEND_ENV_FILE` | Compose | Для своего BE env | Путь защищён | Профиль Backend | По умолчанию `backend/.env.local` | Оператор | Пересоздать локальный путь |
| `VECTOR_PRODUCTION_URL`, `VECTOR_NAVIGATION_URL`, `VECTOR_TARGET_SHA` | GitHub Actions | Для live smoke | Нет | Целевой origin и его SHA | HTTPS, целевой SHA равен проверяемой версии | Администратор GitHub | Указать после разрешённого деплоя |
| `PGSERVICE`, `PGSERVICEFILE`, `PGPASSFILE`, `PGSSLMODE`, `PGSSLROOTCERT` | Backup и restore | Для production | Файлы защищены | Приватные libpq профили, auth, проверка TLS | verify-full, доверенный сертификат | Оператор | Новые профили для source и target |
| `VECTOR_BACKUP_SCOPE`, `VECTOR_BACKUP_RETENTION_DAYS` | Backup и restore | Да | Нет | Явная область и срок хранения | production/synthetic, положительный срок по утверждённой политике | Владелец данных | Перенести срок политики |
| `GENERATION_STAND`, `GENERATION_STAND_DATABASE_URL`, `DR_CONFIRM_SYNTHETIC`, `DR_PG_CONTAINER` | Изолированный PostgreSQL | Для drill | Тестовые | Запуск локальной приёмки | Локальные имена и изолированная сеть | Workflow | Использовать только синтетику |
| `CONFIRM_CATALOG_SYNC`, `CONFIRM_FREEZE_SYNC`, `CONFIRM_FREEZE_SYNC_DATABASE`, `CATALOG_AUDIT_ALLOW_DB`, `SESSION_CLEANUP_APPLY` | Операторские скрипты | По операции | Нет | Подтверждения и гейты | Сверяются с активным Data Freeze и разрешённой целью | Оператор | Задаются только для выбранного действия |
| `E2E_BASE_URL`, `E2E_CLARIFICATIONS_FILE`, `E2E_CONFIRM_REMOTE_WRITES`, `PERF_TEST_TARGET`, `PERF_CONFIRM_ISOLATED`, `PROBE_CONCURRENCY`, `PROBE_REQUESTS_PER_CLIENT`, `PROXY_MODE`, `PROXY_TARGET` | Тесты и probes | По сценарию | Нет | Изолированный тест, измерение или тестовый адаптер | Только разрешённые цели и fixture | Workflow/QA | Настроить в тестовом окружении |


### Workshop release scope and retention
- `ASSISTANT_RETENTION_DAYS=30` on Backend and Worker (reference variable recommended). Worker runs cleanup on startup and hourly, including 30-day aggregate metrics. Never enable without verifying runtime cleanup.
- Production requires explicit `ASSISTANT_ACCESS_SCOPE`. For restricted demonstrations: `demo`, `ASSISTANT_DEMO_ACCOUNT_IDS` (comma-separated verified account UUIDs), `ASSISTANT_OOD_MODE=rules`, `ASSISTANT_EXTERNAL_SEARCH=false`, and `ASSISTANT_GUARD_APPROVED=true` only after documented approval of the extra verifier call. No anonymous access in demo scope. Public scope requires explicit operator release and guard approval; do not treat demo approval as school-pilot approval. Keep `ASSISTANT_ENABLED=false` until gates are met. Never log the account allowlist or credentials.
