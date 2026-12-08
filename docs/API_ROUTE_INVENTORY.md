# Инвентарь backend API

Дата сверки: 28.11.2026. Источник — `origin/main` `68ee74cd79388f7d06b27b5e51627ec852fb6a9c`.

Это список маршрутов, у которых в этом коммите есть handler. Поле или HTTP-метод, которого нет в handler, здесь не указан как существующий. Исторические документы не заменяют этот список: [backend/docs/API.md](../backend/docs/API.md), [backend/docs/FRONTEND_API_ADDITIONS.md](../backend/docs/FRONTEND_API_ADDITIONS.md), [docs/release-2026-11-26/API.md](release-2026-11-26/API.md).

Публичный URL для браузера — тот же путь `/api/...`. Frontend Next.js проксирует его rewrite-правилом `source: /api/:path*` → `${BACKEND_INTERNAL_URL}/api/:path*` (`next.config.ts`, по умолчанию `http://localhost:3000`). Отдельного API-пути rewrite не добавляет. В `backend/next.config.ts` своих rewrite нет. Других `route.ts` / `route.js` вне `backend/app/api` нет.

Проверка списка: `node scripts/check-api-route-inventory.mjs`. Скрипт сверяет экспорты `GET`/`POST`/`PUT`/`PATCH`/`DELETE` в `backend/app/api/**/route.ts` с таблицей раздела «Маршруты main».

## Общие правила сессии

Заголовок `X-Session-ID` — UUID. Тело `sessionId` у маршрутов, которые читают заголовок, не используется как идентификатор сессии.

- Нет заголовка: `401`, `X-Session-ID header is required`.
- Не UUID: `400`, `X-Session-ID must be a valid UUID`.
- Сессии нет: `404`, `Session not found`. У `POST /api/track/select` неизвестный UUID создаёт сессию.
- Истёк срок (`expires_at`): `410`, `Session expired. Start a new session.`
- Cookie proof включается при `NODE_ENV=production` или `SESSION_PROOF_ENFORCED=true`. Имя cookie: `vector_session_proof_<uuid без дефисов>`, HttpOnly. Чужой или пустой proof: `403`, `Session ownership verification required`. Секрет `SESSION_PROOF_SECRET` короче 32 байт при включённом proof: `503`, `Session ownership is not configured`. Вне этих флагов proof не требуется.
- JSON-ошибка: `{ "error": "...", "details": ... }`. `details` есть не у всех ошибок.
- Zod: `422`, `Validation failed`. Не-JSON тело у JSON-маршрутов: `400`.
- Лимит чтения/записи на сессию: `429`, `Too many requests. Retry later.`, `details.code = rate_limited`, `details.retryAfterMs`.
- Необработанное исключение: `500`, `Internal server error`.
- Устаревшая схема PostgreSQL на маршрутах, которые это ловят: `503`, `Database schema is outdated. Run npm run db:migrate`.

Аккаунт — отдельные cookie, не `X-Session-ID`:

- `vector_auth_session` — HttpOnly, `SameSite=strict`, 7 суток.
- `vector_csrf` — не HttpOnly. На изменяющих запросах заголовок `x-csrf-token` должен совпасть и с cookie, и с записью сессии. Иначе `403`, `csrf_token_invalid`.
- Нет или просрочена сессия аккаунта: `401`, `not_authenticated`. `GET /api/auth/me` в этом случае отвечает `200` и `{ "authenticated": false, "user": null }`.

`Content-Type` запросов с телом: `application/json`. Исключение — `GET /api/route/export/pdf`: ответ `application/pdf`.

## Маршруты main

Число пар метод+путь считается по экспортам handlers и проверяется `scripts/check-api-route-inventory.mjs`. Проверка находит 45 пар. Успешный статус — в колонке STATUS. Ошибки — в разделах ниже.

| METHOD | PATH | AUTH | REQUEST | RESPONSE | STATUS | SOURCE FILE | FRONTEND USAGE |
| --- | --- | --- | --- | --- | --- | --- | --- |
| GET | `/api/health` | нет | — | `status`, `database`, `service`, `aiConfigured`, `revision`, `sessionOwnership`, `generationWorker`, `readiness` | 200 | `backend/app/api/health/route.ts` | `scripts/check-backend.mjs`, `e2e/journey.spec.ts` |
| POST | `/api/track/select` | `X-Session-ID`; proof при флаге | JSON: `trackType` обязателен | `sessionId`, `trackType`, `status` | 200 | `backend/app/api/track/select/route.ts` | `lib/demo-backend.ts` |
| GET | `/api/session` | `X-Session-ID`; proof при флаге | — | снимок сессии; `activeJob` только если задача генерации ещё идёт | 200 | `backend/app/api/session/route.ts` | `lib/demo-backend.ts`, `e2e/journey.spec.ts` |
| GET | `/api/diagnostic/questions` | нет | query `grade` необязателен, целое 1–11 | без grade: `{ data, count }`; с grade: `{ grade, questionnaire }` | 200 | `backend/app/api/diagnostic/questions/route.ts` | `app/page.tsx` |
| POST | `/api/diagnostic/submit` | `X-Session-ID`; proof при флаге | JSON: `answers` обязателен | `diagnosticId`, `savedAnswers`, `clarificationId`, `savedClarificationAnswers`, `status: submitted` | 201 | `backend/app/api/diagnostic/submit/route.ts` | `lib/demo-backend.ts` |
| GET | `/api/diagnostic/latest` | `X-Session-ID`; proof при флаге | — | `diagnosticId`, `submittedAt`, `answers`, `clarification` | 200 | `backend/app/api/diagnostic/latest/route.ts` | вызова из `app/` и `lib/` нет; есть `backend/app/page.tsx` и скрипты |
| GET | `/api/clarification/questions` | нет | query `grade` необязателен, целое 1–11 | `{ data, count }` | 200 | `backend/app/api/clarification/questions/route.ts` | `lib/demo-backend.ts` |
| POST | `/api/clarification/submit` | `X-Session-ID`; proof при флаге | JSON: `answers` обязателен, 1–6 | `clarificationId`, `savedAnswers`, `status: submitted` | 201 | `backend/app/api/clarification/submit/route.ts` | `lib/demo-backend.ts` |
| POST | `/api/diagnostics/import` | `X-Session-ID`; proof при флаге | multipart: `file`, `grade` 6–11, необязательный `gradeProvenance` | `importId`, `status`, `extractionStatus`, `profileReadiness`, `profile` | 201 | `backend/app/api/diagnostics/import/route.ts` | `lib/diagnostics-import.ts` |
| GET | `/api/diagnostics/import/:importId` | `X-Session-ID`; proof при флаге | — | тот же объект, что у POST | 200 | `backend/app/api/diagnostics/import/[importId]/route.ts` | `lib/diagnostics-import.ts` |
| DELETE | `/api/diagnostics/import/:importId` | `X-Session-ID`; proof при флаге | — | `importId`, `status: deleted` | 200 | `backend/app/api/diagnostics/import/[importId]/route.ts` | `lib/diagnostics-import.ts` |
| POST | `/api/diagnostics/import/:importId/retry-extraction` и `/retry` | `X-Session-ID`, `Idempotency-Key` (рекомендуется) | пусто или `multipart file` | `{importId,status}` | 201, 404, 409 | `backend/app/api/diagnostics/import/[importId]/retry-extraction/route.ts` | `app/DiagnosticsImport.tsx` |
| POST | `/api/diagnostics/import/:importId/retry-analysis` | `X-Session-ID`, `Idempotency-Key` (рекомендуется) | — | `{importId,status,requestId}` | 201, 404, 409, 422 | `backend/app/api/diagnostics/import/[importId]/retry-analysis/route.ts` | `lib/demo-backend.ts` |
| POST | `/api/diagnostics/import/:importId/clarifications` | `X-Session-ID`; proof при флаге | JSON: ровно шесть `answers` живой анкеты | `importId`, `status`, `extractionStatus`, `profileReadiness`, `clarificationStatus: completed` | 200 | `backend/app/api/diagnostics/import/[importId]/clarifications/route.ts` | нет, контракт BE-08 |
| POST | `/api/recommendations/generate` | `X-Session-ID`; proof при флаге | JSON `{}` или `clarificationAnswers`; заголовок `Idempotency-Key` — UUID, необязателен | сохранённый результат или задача в работе | 201 или 202 | `backend/app/api/recommendations/generate/route.ts` | `lib/demo-backend.ts`, `e2e/journey.spec.ts` |
| POST | `/api/recommendations/generate` | `X-Session-ID`; proof при флаге | JSON `diagnosticId` или `importId` (взаимоисключающие); legacy `{}` или `clarificationAnswers`; заголовок `Idempotency-Key` — UUID, необязателен | сохранённый результат или задача в работе | 201 или 202 | `backend/app/api/recommendations/generate/route.ts` | `lib/demo-backend.ts`, `e2e/journey.spec.ts` |
| GET | `/api/recommendations/jobs/:requestId` | `X-Session-ID`; proof при флаге | path `requestId` — UUID | задача, ошибка пайплайна или сохранённая рекомендация | 200, 202 или 502 | `backend/app/api/recommendations/jobs/[requestId]/route.ts` | `lib/demo-backend.ts` |
| GET | `/api/recommendations` | `X-Session-ID`; proof при флаге | — | последняя рекомендация, `status: saved` | 200 | `backend/app/api/recommendations/route.ts` | вызова из `app/` и `lib/` нет |
| GET | `/api/professions` | нет | — | `{ data, count, source }`; `id` — UUID из PostgreSQL, если строка найдена | 200 | `backend/app/api/professions/route.ts` | вызова из `app/` и `lib/` нет; `e2e/account.spec.ts` |
| GET | `/api/professions/:id` | нет | path: `prof_###` или UUID | `{ data }` | 200 | `backend/app/api/professions/[id]/route.ts` | вызова из `app/` и `lib/` нет |
| GET | `/api/trials` | нет | query `region` (по умолчанию Екатеринбург), `limit` 1–100 (по умолчанию 20) | `{ data, count }`; при недоступной БД — срез freeze и `source` | 200 | `backend/app/api/trials/route.ts` | вызова из `app/` и `lib/` нет |
| GET | `/api/self-guided-steps` | нет | query `professionId` (`prof_###`) и `grade` (`5`–`11`, `5-8` или `9-11`) необязательны | `{ data, count, source: "freeze" }` | 200 | `backend/app/api/self-guided-steps/route.ts` | `lib/self-guided-steps.ts` |
| GET | `/api/self-guided-steps/:stepId` | нет | path `step_###`; те же query | `{ data, source: "freeze" }` | 200 | `backend/app/api/self-guided-steps/[stepId]/route.ts` | `lib/self-guided-steps.ts` |
| GET | `/api/education-route` | `X-Session-ID`; proof при флаге | query `professionKey` обязателен | маршрут | 200 | `backend/app/api/education-route/route.ts` | `lib/education-route.ts`, `lib/route-actions.ts` |
| PUT | `/api/education-route` | `X-Session-ID`; proof при флаге | JSON: `professionKey`, `completed`, `saved`, `version` | маршрут | 201 или 200 | `backend/app/api/education-route/route.ts` | `lib/education-route.ts` |
| GET | `/api/reflection` | `X-Session-ID`; proof при флаге | — | `{ data, count }` | 200 | `backend/app/api/reflection/route.ts` | вызова из `app/` и `lib/` нет |
| POST | `/api/reflection` | `X-Session-ID`; proof при флаге | JSON: `rating` обязателен | `id`, `created_at`, `status: saved`; при шаге ещё `journeyStep`, `stage`, `ageTier` | 201 | `backend/app/api/reflection/route.ts` | `app/PrimaryExperience.tsx` |
| GET | `/api/demo/students` | нет | — | `{ data, count }`, `Cache-Control: no-store` | 200 | `backend/app/api/demo/students/route.ts` | `lib/demo-backend.ts` |
| POST | `/api/auth/register` | нет | JSON: `email`, `password` | `{ status: accepted }` | 202 | `backend/app/api/auth/register/route.ts` | `lib/auth-api.ts` `register` |
| POST | `/api/auth/verify` | нет | JSON: `email`, `code` | `{ status: verified }` | 200 | `backend/app/api/auth/verify/route.ts` | `lib/auth-api.ts` `verify` |
| POST | `/api/auth/verification/resend` | нет | JSON: `email` | `{ status: accepted }` | 202 | `backend/app/api/auth/verification/resend/route.ts` | `lib/auth-api.ts` |
| POST | `/api/auth/login` | нет | JSON: `email`, `password` | `{ user }` и cookie аккаунта | 200 | `backend/app/api/auth/login/route.ts` | `lib/auth-api.ts` `login` |
| POST | `/api/auth/login/code` | нет | JSON: `email` | `{ status: accepted }` | 202 | `backend/app/api/auth/login/code/route.ts` | `lib/auth-api.ts` `requestLoginCode` |
| POST | `/api/auth/login/code/verify` | нет | JSON: `email`, `code` из 6 цифр | `{ user }` и cookie аккаунта | 200 | `backend/app/api/auth/login/code/verify/route.ts` | `lib/auth-api.ts` `confirmLoginCode` |
| POST | `/api/auth/logout` | cookie аккаунта + CSRF | JSON `{}` | `{ status: ok }`, cookie очищаются | 200 | `backend/app/api/auth/logout/route.ts` | `lib/auth-api.ts`, `e2e/account.spec.ts` |
| GET | `/api/auth/me` | cookie аккаунта, если есть | — | `{ authenticated, user }` | 200 | `backend/app/api/auth/me/route.ts` | `lib/auth-api.ts` `fetchMe` |
| POST | `/api/auth/password/forgot` | нет | JSON: `email` | `{ status: accepted }` | 202 | `backend/app/api/auth/password/forgot/route.ts` | `lib/auth-api.ts` |
| POST | `/api/auth/password/reset` | нет | JSON: `email`, `code`, `password` | `{ status: reset }` | 200 | `backend/app/api/auth/password/reset/route.ts` | `lib/auth-api.ts` |
| POST | `/api/auth/link-session` | cookie аккаунта + CSRF + proof анонимной сессии | заголовок `X-Session-ID` | `{ status: linked, session }` | 200 | `backend/app/api/auth/link-session/route.ts` | `lib/auth-api.ts` `linkSession` |
| GET | `/api/account` | cookie аккаунта | — | `user`, `sessions`, `profile`, `limits` | 200 | `backend/app/api/account/route.ts` | `lib/auth-api.ts` `fetchAccount` |
| DELETE | `/api/account` | cookie аккаунта + CSRF | JSON: `password` | `{ status: deleted }` | 200 | `backend/app/api/account/route.ts` | `lib/auth-api.ts` `deleteAccount` |
| POST | `/api/feedback` | `X-Session-ID`; proof при флаге | JSON: четыре оценки, `request_id` | `{ status: saved, replayed }` | 201 или 200 | `backend/app/api/feedback/route.ts` | `app/RouteActions.tsx` |
| GET | `/api/profession-assistant/conversations` | cookie аккаунта либо подтверждённая анонимная сессия | query `conversation_id` или `profession_id` для квоты | `{ data }` или `{ quota }` | 200 | `backend/app/api/profession-assistant/conversations/route.ts` | `app/WorkshopChat.tsx`, `lib/workshop.ts` |
| DELETE | `/api/profession-assistant/conversations` | cookie аккаунта + CSRF | query `conversation_id` обязателен | пустое тело | 204 | `backend/app/api/profession-assistant/conversations/route.ts` | вызова из `app/` и `lib/` нет |
| POST | `/api/profession-assistant/message` | cookie аккаунта + CSRF | JSON: `profession_id`, `session_id`, `request_id`, `question` | `conversation_id`, `status`, `answer`, `sources`, `source_type` | 200 | `backend/app/api/profession-assistant/message/route.ts` | вызова из `app/` и `lib/` нет |
| GET | `/api/route/export/pdf` | cookie аккаунта | query `route_id` обязателен, `version` необязателен | байты PDF | 200 | `backend/app/api/route/export/pdf/route.ts` | `app/RouteActions.tsx` |
| GET | `/api/ops/performance` | `Authorization: Bearer` + `PERF_METRICS_TOKEN` | — | снимок очереди генерации без персональных данных | 200 или 404 | `backend/app/api/ops/performance/route.ts` | внутренний оператор |
| POST | `/api/diagnostics/import` | `X-Session-ID`; proof при флаге | multipart: `file`, `grade` 6–11, необязательный `gradeProvenance` | `importId`, `status`, `extractionStatus`, `profileReadiness`, `profile` | 201 | `backend/app/api/diagnostics/import/route.ts` | `lib/diagnostics-import.ts` |
| GET | `/api/diagnostics/import/:importId` | `X-Session-ID`; proof при флаге | — | тот же объект, что у POST | 200 | `backend/app/api/diagnostics/import/[importId]/route.ts` | `lib/diagnostics-import.ts` |
| DELETE | `/api/diagnostics/import/:importId` | `X-Session-ID`; proof при флаге | — | `importId`, `status: deleted` | 200 | `backend/app/api/diagnostics/import/[importId]/route.ts` | `lib/diagnostics-import.ts` |
| POST | `/api/diagnostics/import/:importId/retry` | `X-Session-ID`; proof при флаге | — | ошибка `source_file_expired`: исходный PDF не хранится | 409 | `backend/app/api/diagnostics/import/[importId]/retry/route.ts` | `lib/diagnostics-import.ts` |
| POST | `/api/diagnostics/import/:importId/clarifications` | `X-Session-ID`; proof при флаге | JSON: ровно шесть `answers` живой анкеты | `importId`, `status`, `extractionStatus`, `profileReadiness`, `clarificationStatus: completed` | 200 | `backend/app/api/diagnostics/import/[importId]/clarifications/route.ts` | `lib/demo-backend.ts` |
| POST | `/api/route/export/pdf` | cookie аккаунта + CSRF | JSON: `route_id`, `request_id`, необязательный `version` | `{ status: sent, replayed }` | 200 | `backend/app/api/route/export/pdf/route.ts` | вызова из `app/` и `lib/` нет |

## Флаги, PostgreSQL и AI

«Proof» — cookie `vector_session_proof_*`, только если включён session proof. «AI» — вызов шлюза в этом handler. Каталог freeze читается с диска и сам по себе шлюз не вызывает.

| PATH | X-Session-ID | Proof | CSRF | PostgreSQL | Feature flag | AI gateway |
| --- | --- | --- | --- | --- | --- | --- |
| `GET /api/health` | нет | нет | нет | да, `SELECT 1` | нет | нет; `aiConfigured` только проверяет переменные |
| `POST /api/track/select` | да | при создании, если флаг | нет | да | session proof; бюджеты сессий | нет |
| `GET /api/session` | да | да, если флаг | нет | да | нет | нет |
| `GET /api/diagnostic/questions` | нет | нет | нет | нет | нет | нет |
| `POST /api/diagnostic/submit` | да | да, если флаг | нет | да | нет | нет |
| `GET /api/diagnostic/latest` | да | да, если флаг | нет | да | нет | нет |
| `GET /api/clarification/questions` | нет | нет | нет | нет | нет | нет |
| `POST /api/clarification/submit` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/diagnostics/import` | да | да, если флаг | нет | да, миграция 017 | нет | нет, PDF не уходит во внешний сервис |
| `GET /api/diagnostics/import/:importId` | да | да, если флаг | нет | да | нет | нет |
| `DELETE /api/diagnostics/import/:importId` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/diagnostics/import/:importId/retry-extraction`, `/retry` и `/retry-analysis` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/diagnostics/import/:importId/clarifications` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/recommendations/generate` | да | да, если флаг | нет | да | `GENERATION_WORKER_ENABLED=true` ставит задачу и отвечает 202 | да, если воркер выключен и пайплайн дошёл до модели |
| `GET /api/recommendations/jobs/:requestId` | да | да, если флаг | нет | да | нет | нет, только чтение |
| `GET /api/recommendations` | да | да, если флаг | нет | да | нет | нет |
| `GET /api/professions` | нет | нет | нет | да, необязательно: ошибка БД не скрывает freeze | нет | нет |
| `GET /api/professions/:id` | нет | нет | нет | да для UUID и для подстановки `id`; карточка freeze живёт и без БД | нет | нет |
| `GET /api/trials` | нет | нет | нет | да; при ошибке — freeze | нет | нет |
| `GET /api/self-guided-steps` | нет | нет | нет | нет, чтение freeze с диска | нет | нет |
| `GET /api/self-guided-steps/:stepId` | нет | нет | нет | нет, чтение freeze с диска | нет | нет |
| `GET /api/education-route` | да | да, если флаг | нет | да | нет | нет |
| `PUT /api/education-route` | да | да, если флаг | нет | да | нет | нет |
| `GET /api/reflection` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/reflection` | да | да, если флаг | нет | да | шаг маршрута требует миграцию 011, иначе 503 | нет |
| `GET /api/demo/students` | нет | нет | нет | нет | нет | нет |
| `POST /api/auth/register` | нет | нет | нет | да | доставка почты; иначе 503 `registration_not_configured` | нет |
| `POST /api/auth/verify` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/verification/resend` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/login` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/login/code` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/login/code/verify` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/logout` | нет | нет | да | да | нет | нет |
| `GET /api/auth/me` | нет | нет | нет | да, если cookie есть | нет | нет |
| `POST /api/auth/password/forgot` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/password/reset` | нет | нет | нет | да | нет | нет |
| `POST /api/auth/link-session` | да | да, владение анонимной сессией | да | да | нет | нет |
| `GET /api/account` | нет | нет | нет | да | нет | нет |
| `DELETE /api/account` | нет | нет | да | да | `AUTH_ACCOUNT_DELETION_ENABLED=true`, иначе 503 `deletion_disabled` | нет |
| `POST /api/feedback` | да | да, если флаг | нет | да | нет | нет |
| `GET /api/profession-assistant/conversations` | нет | нет | нет | да | нет | нет |
| `DELETE /api/profession-assistant/conversations` | нет | нет | да | да | нет | нет |
| `POST /api/profession-assistant/message` | нет; `session_id` в теле должен принадлежать аккаунту | нет | да | да | `ASSISTANT_ENABLED=true`, иначе 503 `assistant_not_enabled`; нужны `ASSISTANT_DAILY_LIMIT` и `ASSISTANT_RETENTION_DAYS` | да, только если вопрос классифицирован как `relevant` и не про актуальные зарплаты/вакансии |
| `GET /api/route/export/pdf` | нет | нет | нет | да; маршрут должен принадлежать аккаунту | нет | нет |

| `GET /api/ops/performance` | нет | нет | нет | да, счётчики `generation_jobs` | `PERF_METRICS_TOKEN` | нет |
| `POST /api/diagnostics/import` | да | да, если флаг | нет | да, миграция 017 | нет | нет, PDF не уходит во внешний сервис |
| `GET /api/diagnostics/import/:importId` | да | да, если флаг | нет | да | нет | нет |
| `DELETE /api/diagnostics/import/:importId` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/diagnostics/import/:importId/retry` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/diagnostics/import/:importId/clarifications` | да | да, если флаг | нет | да | нет | нет |
| `POST /api/route/export/pdf` | нет | нет | да | да, миграция `018_report_email.sql`; письмо уходит только на подтверждённую почту владельца | smtp или локальный file, иначе 503 | нет |

## Импорт «Билет в будущее» (V3.1)

Контракт ответа — V3.1, `schema_version` `0.3.1`, `$id` `urn:vector:bvb:import:v3.1:2026-11-27`. REVIEW V2 сохранён в `backend/data/contracts/bvb-import-review-v2.json`. Подробности: [BVB_IMPORT_REVIEW.md](BVB_IMPORT_REVIEW.md).

Загрузка: `POST /api/diagnostics/import`, заголовок `X-Session-ID`, тело `multipart/form-data`. Поле `file` — PDF до 10 МБ и 20 страниц. Поле `grade` — целое 6–11, его подтверждает пользователь или система (`gradeProvenance`: `confirmed_by_user` или `school_system`). Класс не берётся из имени файла. Исходный PDF не пишется в БД и в логи. Повторный разбор — `409 source_file_expired`.

Успех — `201`: `status: completed`, `extractionStatus` (`parsed`, `partial`, `failed`), `profileReadiness` (`needs_clarification`, пока не отвечены шесть вопросов; затем `ready`, `ready_limited`, `needs_grade` или `insufficient_data`). Один непрочитанный балл при полном блоке интересов не блокирует `ready`. Ошибки файла: `415 unsupported_media_type`, `413 file_too_large`, `422` с `corrupted_pdf`, `password_protected`, `empty_pdf`, `scan_not_supported`, `not_bvb_document`, `grade_required`, `grade_invalid`, `409 grade_conflict`. Чужая сессия получает `404`.

Шесть вопросов — те же `question_id`, что в `backend/data/agent_clarification.json`, включая `no_constraints` у `agent_q6_constraints`. Ответы хранятся отдельно от PDF. `completed` только после шести валидных ответов без дублей. Генерация по явному `importId` (без `diagnosticId`) идёт через существующий pipeline и до `completed` отвечает `409 clarifications_incomplete`. Обычная строка `diagnostics` не перезаписывается.

## Сложные контракты

### Регистрация, подтверждение, пароль, сессия аккаунта

Пароль: строка 10–128 символов. Email приводится к нижнему регистру. Код в JSON ответа не возвращается.

```json
{ "email": "student@example.com", "password": "long-enough-password" }
```

`POST /api/auth/register` → `202` `{ "status": "accepted" }`. Ошибки: `400 validation`, `429 rate_limited` (`details.retryAfterMs` 3600000, 5 запросов в час на email), `503 registration_not_configured`, если почтовый транспорт не готов.

`POST /api/auth/verify`:

```json
{ "email": "student@example.com", "code": "123456" }
```

`200` `{ "status": "verified" }`. Ошибки: `400 invalid_code`, `400 code_expired`, `429 too_many_attempts` (5 попыток).

`POST /api/auth/verification/resend`: `{ "email" }` → `202` `{ "status": "accepted" }` и для неизвестного адреса. Чаще одного раза в 60 секунд: `429`.

`POST /api/auth/login` тем же телом, что регистрация. `200`:

```json
{
  "user": {
    "id": "uuid",
    "email": "student@example.com",
    "phone": null,
    "status": "active",
    "verifiedAt": "2026-11-28T12:00:00.000Z",
    "createdAt": "2026-11-28T12:00:00.000Z"
  }
}
```

Плюс cookie `vector_auth_session` и `vector_csrf`. Неверный пароль, неподтверждённый аккаунт и неизвестный email: `401 invalid_credentials`. Лимит: 5 попыток за 900 секунд, `429`.

`POST /api/auth/login/code`:

```json
{ "email": "student@example.com" }
```

`202` `{ "status": "accepted" }` и для неизвестного, неактивного или уже подтверждённого адреса. Письмо уходит только активному аккаунту. `400 validation` для неверного email. Лимиты: 1 запрос в 60 секунд (`details.retryAfterMs` 60000) и 5 в час (`details.retryAfterMs` 3600000), `429 rate_limited`. Код в JSON не возвращается. CSRF нет.

`POST /api/auth/login/code/verify`:

```json
{ "email": "student@example.com", "code": "123456" }
```

`200` `{ "user": { ... } }` и те же cookie, что у входа по паролю. Неизвестный адрес, неверный, просроченный, уже использованный код и исчерпанные попытки отвечают одинаково: `400 invalid_code`. CSRF нет. Назначение кода — `login`, миграция `014_login_codes.sql`. Подробности: [backend/docs/LOGIN_CODE_API.md](../backend/docs/LOGIN_CODE_API.md).

`POST /api/auth/logout` требует CSRF. `200` `{ "status": "ok" }`.

`GET /api/auth/me`: `200` `{ "authenticated": true, "user": { ... } }` или `{ "authenticated": false, "user": null }`.

`POST /api/auth/password/forgot`: `{ "email" }` → `202` `{ "status": "accepted" }` и если аккаунта нет. `400 validation`, `429` (5 в час).

`POST /api/auth/password/reset`:

```json
{ "email": "student@example.com", "code": "123456", "password": "another-long-password" }
```

`200` `{ "status": "reset" }`. Те же коды ошибок, что у verify, плюс `400 validation` для короткого пароля.

`GET /api/account` → `200`:

```json
{
  "user": { "id": "uuid", "email": "student@example.com", "phone": null, "status": "active", "verifiedAt": null, "createdAt": null },
  "sessions": [],
  "profile": null,
  "limits": { "maxSessions": 50 }
}
```

У элемента `sessions`: `sessionId`, `trackType`, `schoolGrade`, `municipality`, `sessionMode`, `createdAt`, `updatedAt`, `expiresAt`, `hasDiagnostic`, `hasRecommendation`, `hasRoute`.

`DELETE /api/account` требует cookie аккаунта, заголовок `x-csrf-token`, совпадающий с cookie `vector_csrf`, и JSON `{ "password" }`. Пароль подтверждает намерение: без верного пароля строки не меняются. Поле `accountId` в теле игнорируется, удаляется только аккаунт текущей сессии. Нужен `AUTH_ACCOUNT_DELETION_ENABLED=true`.

`200` `{ "status": "deleted" }`. Cookie сессии очищаются. Повторный вызов с прежней cookie отвечает `401 not_authenticated` и не возвращает email или другие персональные поля.

Ошибки: `401 not_authenticated`, `401 invalid_credentials`, `403 csrf_token_invalid`, `503 deletion_disabled`. Неверный пароль, отсутствие CSRF и выключенный флаг не удаляют строки.

Удаление идёт одной транзакцией и снимает личные строки этого аккаунта:

- `accounts`;
- `auth_sessions`;
- `auth_challenges` по `account_id` и по email, включая уже использованные коды `verify`, `reset` и `login`;
- сессии навигатора с `sessions.account_id` этого аккаунта и каскад от них: `profiles`, `diagnostics`, `diagnostic_answers`, `clarifications`, `clarification_answers`, `recommendations`, `reflections`, `education_routes`, `generation_jobs`, `feedback`;
- `audit_events` этих сессий, чтобы metadata не осталась после обнуления `session_id`;
- `assistant_conversations`, `assistant_messages` и `assistant_leases`.

Анонимная сессия (`account_id IS NULL`) и сессии другого аккаунта остаются. Каталог — `professions`, образовательные программы, пробы и их связи — не удаляется. `request_budgets` хранит общие счётчики, а не профиль, и этим запросом не чистится. PDF маршрута в базе не хранится: после удаления маршрута экспорт не из чего собирать.

Миграция `016_account_deletion.sql` меняет внешний ключ `sessions.account_id` с `ON DELETE SET NULL` на `ON DELETE CASCADE`. Миграции 001–015 не переписываются. Прямое удаление аккаунта больше не возвращает личный профиль в анонимную сессию. На production и VDS эта миграция из текущей ветки не применяется.

`POST /api/auth/link-session`: CSRF и `X-Session-ID`. Proof cookie должен доказывать, что анонимная сессия создана в этом браузере. `200` `{ "status": "linked", "session": { ... } }`. `403` с русским текстом, если proof не подходит. `404 validation`, если сессии навигатора нет. `409` с русским текстом, если сессия демо или уже у другого аккаунта.

### Трек, диагностика, уточнения, рефлексия

`POST /api/track/select`:

```json
{ "trackType": "interests", "schoolGrade": 7, "confidenceBefore": "medium" }
```

`trackType`: `explore`, `interests`, `known_direction`. `schoolGrade` — целое 1–11, необязателен. `confidenceBefore`: `low`, `medium`, `high`, необязателен. `demoStudentId` — целое 1–15, необязателен; тогда сессия демо. `200`: `{ "sessionId", "trackType", "status": "selected" }`. Неверный JSON — `400`. Неверная схема — `422`.

`GET /api/diagnostic/questions?grade=7` отдаёт анкету как в `bilet_questions_master.json`. У вопроса поле `id`, не `question_id`. Без `grade` — список `{ questionnaire_name, note, questionCount }`. Плохой `grade`: `400`. Нет анкеты: `404`.

`POST /api/diagnostic/submit`:

```json
{
  "answers": [
    { "questionId": "bilet_q1_subjects", "answer": ["Математика", "Информатика"] }
  ]
}
```

`answers`: 1–100, уникальные `questionId`. `answer` — непустая строка до 1000 символов, конечное число, boolean или массив строк. Необязательный `clarificationAnswers` (1–6) можно передать здесь. Сессии нет: `404` `Session not found. Select a track first.`

`GET /api/clarification/questions?grade=4` для 1–4 класса берёт младший набор. Без `grade` и для 5–11 — основной набор из 6 вопросов. У вопроса `question_id`.

`POST /api/clarification/submit`: `{ "answers": [ { "questionId", "answer" } ] }`. Нет диагностики: `409`. Чужой вопрос или значение: `422`.

`POST /api/reflection`:

```json
{ "rating": "useful", "comment": "Хочу попробовать", "recommendationId": "uuid", "journeyStep": 4 }
```

`rating`: `useful`, `unsure`, `not_useful`. `comment` до 1000 символов. `recommendationId` необязателен и должен принадлежать сессии, иначе `404`. `journeyStep` — целое 1–4. `stage` может быть только `final` (это шаг 4). `stage: final` вместе с шагом меньше 4: `422`. `201`: `{ "id", "created_at", "status": "saved" }`.

### Генерация

Необязательный заголовок `Idempotency-Key` должен быть UUID, иначе `400`. Пустое тело допустимо. Необязательное тело:

```json
{
  "clarificationAnswers": [
    { "questionId": "agent_q5_format", "answer": "offline" }
  ]
}
```

Порядок в коде: сессия существует; есть диагностика, иначе `409`; если уточнения переданы, они проверяются; в профиле есть числовой `schoolGrade`, иначе `409` `School grade is required before Sofi recommendations`.

`202`, пока задача не сохранила результат:

```json
{
  "requestId": "uuid",
  "jobStatus": "pending",
  "status": "in_progress",
  "retryAfterMs": 2000
}
```

`jobStatus` здесь `pending` или `running`. При `GENERATION_WORKER_ENABLED=true` новый запуск остаётся в очереди и тоже отвечает `202`.

`201` — результат сохранён или повторно прочитан. Поля включают `recommendationId`, `sessionId`, `summary`, `hypotheses`, `trials`, `nextStep`, `nextStepOptions`, `model`, `createdAt`, `status: generated`. У новой записи Софи ещё `interestTags`, `warnings`, `disclaimer`, `generation`. Повтор по тому же ключу добавляет `requestId`, `jobStatus: completed`, `replayed: true`.

`GET /api/recommendations/jobs/:requestId`: `202` с тем же видом `in_progress`, если задача ещё идёт; `200` с сохранённой рекомендацией и `jobStatus: completed`; `502` `AI service request failed` и `details.errorCode`, если задача упала. Не UUID и чужая задача: `404` `Generation job not found`.

`GET /api/recommendations`: `200`, `status: saved`. Нет записи: `404`.

Бюджет PostgreSQL на генерацию: 120 запросов в минуту глобально и 5 в минуту на сессию. Повтор уже идущей или сохранённой задачи бюджет не списывает. `429` на этом маршруте ставит заголовок `Retry-After: 60`.

### Каталог и маршрут

`GET /api/professions` читает freeze. Элемент `data`: `profession_id`, `external_id`, `id` (UUID или `null`), `name`, `title`, `description`, `industry_name`, `riasec`, `demand_level_region`, `salary_median_region`, `vacancies_count`, `program_count`, `trial_count`. Плюс `count` и `source`.

`GET /api/professions/prof_001` для id из freeze отдаёт карточку: `skills`, `education_programs`, `trials`, `vacancy_history`. Если id нет ни в freeze, ни в PostgreSQL: `404` `{ "error": "Profession not found" }`. Ошибка чтения UUID-карточки: `500`.

`GET /api/trials?region=Екатеринбург&limit=20`. Пустой или нецелый `limit`: `400`. При ошибке SQL ответ строится из freeze и добавляет `source`; регион в этом запасном ответе не фильтруется.

`GET /api/education-route?professionKey=prof_001`. `professionKey`: `none`, UUID или `prof_` и 3–4 цифры. Нет строки: `404` `Education route not found`.

`PUT /api/education-route`:

```json
{
  "professionKey": "prof_001",
  "completed": [0, 1],
  "saved": ["trial_001"],
  "version": 1
}
```

`completed` — целые 0–4, без повторов, не больше 5. `saved` — до 40 id вида `prog_###`, `trial_###`, `step_###`, UUID или `program:` плюс такой id. `version: null` создаёт маршрут и отвечает `201`. Совпадающая версия обновляет и отвечает `200`, версия в ответе на 1 больше. Чужая версия: `409` `Education route version conflict`, в `details.route` текущая запись. Ответ:

```json
{
  "route_id": "uuid",
  "professionKey": "prof_001",
  "completed": [0, 1],
  "saved": ["trial_001"],
  "version": 2,
  "updatedAt": "2026-11-28T12:00:00.000Z"
}
```

`route_id` есть, когда строка прочитана из PostgreSQL.

`step_###` сохраняется только вместе с `professionKey` той профессии, к которой шаг привязан в `profession_first_steps`. Неизвестный шаг: `422` `unknown_step`. Шаг другой профессии: `422` `step_profession_mismatch`. `professionKey` `none` или UUID: `422` `step_requires_profession`. Повтор того же id в одном массиве: `422` `Validation failed`. В `saved_ids` записывается id шага, не текст задания. Класс выбирается при чтении каталога и сохранённую строку не переписывает. CSRF аккаунта на этом PUT нет: владение проверяется заголовком `X-Session-ID` и proof, если флаг включён. Чужая сессия свою строку не заменяет.

Пример для `prof_005` / `step_001`:

```json
{
  "professionKey": "prof_005",
  "completed": [0],
  "saved": ["trial_011", "step_001"],
  "version": null
}
```

Повторное чтение возвращает тот же `saved`. `trial_011` остаётся каталожной пробой и не превращается в самостоятельный шаг.

### Самостоятельные профпробы

`GET /api/self-guided-steps` и `GET /api/self-guided-steps/:stepId` читают freeze: 42 записи `self_guided_steps`, каждая связана ровно с одной профессией через `profession_first_steps`. Это не 184 каталожные пробы и не ответ `GET /api/trials`. Сессия не нужна. PostgreSQL и AI-шлюз не вызываются.

Без `grade` элемент содержит оба текста, `grade_5_8_task` и `grade_9_11_task`, и не выбирает один. `grade` 5, 6, 7, 8 или `5-8` оставляет поле `task` из `grade_5_8_task` и не отдаёт текст 9–11. `grade` 9, 10, 11 или `9-11` оставляет только `grade_9_11_task`. Класс 1–4: `400` `grade_not_supported`, без текстов заданий. Нечисловой класс: `400` `invalid_grade`. Неизвестный формат профессии: `400` `invalid_profession_id`. Профессии нет в freeze: `404` `profession_not_found`. Профессия есть, шага нет: `200` и `count: 0`. Неизвестный `step_###`: `404` `step_not_found`. Иной id: `400` `invalid_step_id`.

`related_existing_trial_id` — смежная каталожная проба. Её не кладут в `saved` вместо `step_id`. У `step_037` и `step_038` это поле `null`, связь в freeze записана как «нет подходящей связи». `verified_educational_resource_url` тоже бывает `null`: у `step_001` ссылка есть, у `step_002` её нет.

Запрос для 5–8:

`GET /api/self-guided-steps?professionId=prof_005&grade=6`

```json
{
  "data": [
    {
      "step_id": "step_001",
      "title": "Виртуальная электрическая цепь",
      "profession_id": "prof_005",
      "profession_name": "Электромонтер",
      "grade_band": "5-8",
      "task": "Собери в симуляторе батарейку, лампу и выключатель.",
      "result_artifact": "Скриншот схемы и вывод",
      "materials": "Симулятор PhET",
      "safety_rule": "Только виртуальная цепь, не работать с розетками",
      "content_origin": "авторский учебный сценарий; не реальное мероприятие",
      "verified_educational_resource_url": "https://phet.colorado.edu/sims/html/circuit-construction-kit-dc/1.2.0/circuit-construction-kit-dc_ru.html",
      "related_existing_trial_id": "trial_011",
      "existing_trial_connection": "смежная/ознакомительная; не новая связь trial_profession"
    }
  ],
  "count": 1,
  "source": "freeze"
}
```

Для 9–11 тот же шаг вызывается как `GET /api/self-guided-steps/step_001?grade=10`. Тогда `task` равен «Сравни две виртуальные схемы: последовательную и параллельную; объясни отличие.», а текст для 5–8 в ответ не входит.

Клиент: `lib/self-guided-steps.ts`, `selfGuidedStepsPath` и `fetchSelfGuidedSteps`. Сохранение — существующий `persistEducationRoute`: в `saved` добавляется `step_001`, `professionKey` остаётся `prof_005`. Экраны `app/` карточки шага пока не рисуют.

### Отзыв, PDF, мастерская

`POST /api/feedback`:

```json
{
  "request_id": "uuid",
  "route_id": null,
  "clarity": 4,
  "recommendations": 5,
  "navigation": 4,
  "usefulness": 5,
  "comment": ""
}
```

Четыре оценки — целые 1–5. `comment` до 2000 символов, по умолчанию пустая строка. `route_id` должен принадлежать этой сессии, иначе `404 route_not_found`. Первая запись: `201` `{ "status": "saved", "replayed": false }`. Повтор того же `request_id`: `200`, `replayed: true`, новая строка не пишется. Лимит: 10 запросов в час на сессию.

`GET /api/route/export/pdf?route_id=<uuid>&version=2`. Аккаунт должен владеть сессией маршрута. `version` необязателен; если передан, это положительное целое и оно должно совпасть с текущей версией, иначе `409 route_version_conflict`. Нет маршрута или маршрут чужой: `404 route_not_found`. Плохой id: `400 invalid_route_id`. Ответ: `Content-Type: application/pdf`, `Content-Disposition: attachment; filename="vector-route.pdf"`, `Cache-Control: private, no-store`. Лимит скачивания: 5 запросов в минуту на аккаунт.

PDF собирается на сервере из уже сохранённых строк, без нового вызова модели. Внутри: шапка маршрута, диагностика (дата и число ответов, без текста анкеты), последняя рекомендация этой же сессии, если она есть, профессия и до трёх навыков карточки для 6–11 класса, выбранные возможности, профпробы, самостоятельные шаги и пояснения. Для 1–5 класса профессии, профпробы и программы не печатаются. Для 6–8 класса нет программ колледжей и вузов. Нет зарплат, процентов совпадения, RIASEC ученика, почты, ФИО и неутверждённых результатов «Билета в будущее». Если сохранённой диагностики или рекомендации нет, отчёт прямо пишет, что этих данных нет, и не подставляет чужую или выдуманную запись.

`POST /api/route/export/pdf` отправляет тот же PDF на подтверждённую почту владельца аккаунта. Адрес в теле не принимается.

```json
{ "route_id": "uuid", "request_id": "uuid", "version": 2 }
```

Нужны cookie `vector_auth_session` и `vector_csrf`, заголовок `x-csrf-token` совпадает с cookie и сессией. Иначе `403 csrf_token_invalid`. Нет сессии или почта не подтверждена: `401 not_authenticated`. Чужой или неизвестный маршрут: `404 route_not_found`. Повтор того же `request_id` после успешной отправки: `200` `{ "status": "sent", "replayed": true }`, второе письмо не уходит. Тот же `request_id` с другим маршрутом или другой версией: `409 request_id_conflict`. Параллельная отправка того же `request_id`, пока первая ещё выполняется: `409 delivery_in_progress`. Зависшая отправка старше двух минут может быть повторена тем же `request_id`. Ошибка SMTP помечает попытку `failed`; тот же `request_id` можно повторить. Лимит новых попыток: 3 в час на аккаунт, `429`. Транспорт — тот же Mail.ru SMTP (`AUTH_EMAIL_TRANSPORT=smtp`). Локальные тесты пишут PDF в file-транспорт и не открывают внешний SMTP. Если транспорт не smtp и не file: `503 email_not_configured`. Отказ получателя: `502 email_recipient_rejected`. Иная ошибка доставки: `503 email_delivery_failed`. В ответе нет адреса почты и текста SMTP. Удаление аккаунта удаляет и записи отправок. Таблица — `018_report_email.sql`. Номер 017 не занят этим отчётом: он остаётся у `017_bvb_imports.sql`.

`POST /api/profession-assistant/message`. Пока `ASSISTANT_ENABLED` не равен `true`, handler отвечает `503 assistant_not_enabled` и модель не вызывает.

```json
{
  "profession_id": "prof_001",
  "conversation_id": null,
  "session_id": "uuid-сессии-этого-аккаунта",
  "request_id": "uuid",
  "question": "Чему учат на этой профессии?"
}
```

`profession_id` — `prof_` и 3–4 цифры из каталога. Профиль сессии должен иметь класс 1–11, иначе `404 profile_not_found`. Нет профессии: `404 profession_not_found`. Чужой `conversation_id`: `404 conversation_not_found`. Тот же `request_id` и тот же вопрос: `200` и `replayed: true`. Тот же `request_id` и другой вопрос: `409 request_id_conflict`.

`200`:

```json
{
  "conversation_id": "uuid",
  "status": "success",
  "answer": "текст без URL",
  "sources": [{ "id": "prof_001", "title": "Каталог Вектора: …" }],
  "source_type": "internal"
}
```

`status` также бывает `out_of_domain`, `needs_clarification`, `insufficient_data`. Провайдер не ответил: `502 assistant_provider_unavailable`. Нет квот в окружении: `503 assistant_policy_not_configured`. Лимит: `429`.

`GET /api/profession-assistant/conversations` — до 50 диалогов. С `conversation_id` — до 100 сообщений. `DELETE` с этим query и CSRF: `204`. Без id у DELETE: `400 conversation_id_required`.

## Запланированные маршруты, которых в коде нет

Самостоятельные пробы читаются через `GET /api/self-guided-steps` и `GET /api/self-guided-steps/:stepId`. В ответ `GET /api/trials` и `GET /api/professions/:id` они не подставляются.

Других путей, которые frontend `main` вызывает, а handler не экспортирует, нет.

## Frontend: отсутствующие и устаревшие вызовы

Сверены `app/`, `lib/` и `backend/app/page.tsx` коммита `68ee74c`.

Вызовов несуществующего пути на `main` нет. `lib/auth-api.ts` вызывает `POST /api/auth/login/code` и `POST /api/auth/login/code/verify`.

Расхождения клиента и handler, код не менялся:

- `register()` в `lib/auth-api.ts` помечает `password` как необязательный и может отправить тело без него. Handler требует пароль 10–128 символов и отвечает `400 validation`.
- Типы ответов auth-клиента содержат `message`. Handler кладёт код в `error` и статус в `status`. Разбор ошибки в клиенте читает `payload.error`, поэтому тип шире ответа.
- `AccountOverview.progress` в клиенте необязателен. `GET /api/account` поле `progress` не возвращает. Клиент его не требует.
- `README.md` до этой сверки писал `GET / POST` для `/api/education-route`. Handler и `lib/education-route.ts` используют `GET` и `PUT`. `POST` у этого пути нет.

Маршруты `main`, которые продукт в `app/` и `lib/` не вызывает:

- `GET /api/diagnostic/latest`
- `GET /api/recommendations`
- `GET /api/professions` и `GET /api/professions/:id` (профессии приходят внутри рекомендации; список дергает только e2e)
- `GET /api/trials`
- `GET /api/reflection`
- `GET` и `DELETE /api/profession-assistant/conversations`
- `POST /api/profession-assistant/message`

`backend/app/page.tsx` — отдельная страница backend, не кабинет Дмитрия. Она вызывает session, track, diagnostic questions/submit, clarification questions/submit, generate и reflection.

## Расхождения документации и реализации

Старые файлы оставлены. Ниже то, что в них больше не совпадает с `68ee74c`.

- [backend/docs/API.md](../backend/docs/API.md) описывает путь ученика и пишет, что личного кабинета нет. На `main` есть `/api/auth/*`, `/api/account`, отзыв, PDF, мастерская и `GET/PUT /api/education-route`.
- Там же у вопроса диагностики указано поле `question_id`. В анкете поле называется `id`. В теле submit по-прежнему `questionId`.
- Там же `GET /api/clarification/questions` описан без query `grade`. Handler его принимает.
- Там же `GET /api/session` не упоминает `activeJob`. Handler добавляет его для `pending` и `running`.
- Там же каталог описан как чтение активных строк PostgreSQL с `500` при ошибке. `GET /api/professions` отдаёт freeze и при ошибке БД. `GET /api/trials` при ошибке SQL тоже отдаёт freeze.
- [backend/docs/FRONTEND_API_ADDITIONS.md](../backend/docs/FRONTEND_API_ADDITIONS.md) датирован 11.11.2026 и веткой `fix/backend-integration-stability`. Блок `readiness`, 410, 429 и proof на `main` есть. Документ не покрывает аккаунт и PM.
- [docs/release-2026-11-26/API.md](release-2026-11-26/API.md) совпадает с мастерской, отзывом и PDF на `main`. Это не полный список API.
- Корневой `README.md` не перечислял auth, feedback, PDF и мастерскую и указывал `POST` для образовательного маршрута. Ссылка на этот инвентарь добавлена, исторический `backend/docs/API.md` сохранён.

## Тесты, которые держат контракт

Не каждый маршрут покрыт отдельным файлом. Основные:

- сессия, диагностика, уточнения, рекомендации, рефлексия: `backend/tests/session-security.test.ts`, `backend/tests/generation-stand.integration.test.ts`;
- каталог: `backend/tests/runtime-catalog.test.ts`;
- генерация и бюджеты: `backend/tests/main-integration-contracts.test.ts`, `tests/generation-resume.test.ts`;
- аккаунт: `backend/tests/account-auth.test.ts`, `tests/account-cabinet.test.mjs`, `e2e/account.spec.ts`;
- маршрут, отзыв, PDF, мастерская: `backend/tests/pm-features.integration.test.ts`, `tests/education-route.test.ts`;
- демо-ученики: `tests/frontend-contract.test.mjs`.

Вход по email-коду покрыт `backend/tests/account-auth.test.ts`, `backend/tests/account-auth-pg.integration.test.ts` и `tests/account-cabinet.test.mjs`.


## Уточнение контракта от 29.11.2026

Пароль 10–128 символов, срок всех одноразовых кодов (подтверждение, вход, восстановление) — 10 минут. Сервер возвращает 400 при неверном пароле; клиент показывает минимум 10.

Шестой вопрос: `no_constraints` исключает любой другой выбор; `free_only` и `can_pay` несовместимы. Backend возвращает 422 при противоречии/повторе; frontend снимает несовместимый выбор в обоих направлениях. Правило применяется и к 1–4 классам.

Примерочная: вопрос 1–500 символов; `profession_id` принимает канонический UUID (сервер разрешает graph_profession_id) или `prof_XXX`. Аноним предъявляет `X-Session-ID` и серверный HttpOnly HMAC-proof, UUID сам по себе не даёт доступ. Аккаунт предъявляет auth + CSRF; для ещё не привязанной сессии также нужен proof. История и удаление диалога защищены тем же владельцем.

Квоты в PostgreSQL: 3 вопроса/профессию/сессию для анонима; 15/профессию/сессию и 60/сутки UTC на аккаунт. OOD списывается; `needs_clarification` и ошибка/таймаут AI возвращают резерв квоты. Идемпотентный повтор сохранённого ответа не расходует квоту. Технический лимит 6 запросов/минуту на владельца сохраняется. Миграция 015 добавочная, существующие диалоги сохранены.

BE-11: режим OOD по умолчанию `rules`; `shadow` вызывает отдельный AI-сервис, но не меняет решение. `enforce` использует метку только при совпадении `ASSISTANT_OOD_ACCEPTED_VERSION` с ответом сервиса. Договор запроса: question, profession_id, grade, history; ответа: label, model_version. Ошибка/таймаут возвращает правила. Экспериментальный пилот не принят и не включён.

Внешний поиск выключен по умолчанию. HTTPS-адаптер поддерживает каталожный запрос `{query, language, domains}` с `ASSISTANT_SEARCH_ALLOWED_HOSTS` и командный запрос `{profession_id, profession_name, topic, allowed_domains}` с `ASSISTANT_SEARCH_DOMAINS`. Свободный вопрос, история, класс и контакты не передаются. Сервер проверяет HTTPS-хосты и возвращает ссылки для самостоятельной проверки. Без URL возможен Brave при наличии `ASSISTANT_SEARCH_API_KEY`.

## Текущее дополнение 01.12.2026: очередь рекомендаций

Этот блок описывает более позднее изменение, **не подменяет дату и SHA исходной инвентаризации 28.11**. `GET /api/recommendations/jobs/[requestId]` проверяет владение сессией и для HTTP 202 дополнительно возвращает `queuePosition: number|null`, `estimatedWaitSeconds: number`, `estimateIsApproximate: true`, `jobStatus`, `retryAfterMs`. `POST /api/recommendations/generate` в Worker-режиме принимает задачи по конфигурации 20+180; переполнение — HTTP 429 + `details.code=queue_full` + `Retry-After`. Конкретные лимиты читаются из `backend/lib/generation-capacity.ts`, а не из старых фиксированных чисел. Сведения о переходе и приёмке — [PERF-01—10](performance-2026-12-01/README.md).

## Единый образовательный маршрут по SA-04

Ключ `professionKey=none` обозначает единый маршрут сессии для GET и PUT `/api/education-route`. Версия маршрута относится к общему составу. Миграция 020 объединяет сохранённые элементы и завершённые этапы по сессии и оставляет старые строки доступными по их прежним идентификаторам. Ответ для единого маршрута включает `items` с названиями и известными ссылками. Кабинет открывает общий маршрут привязанной диагностики. [SA-04 V1.0](system-analysis/SA-04-v1.0.md)

## Уточнение после стабилизации 02.12.2026 (изменения кода, не акт production-приёмки)

- Для привязанных к аккаунту сессий общей проверки `requireExistingSession` и повторного выбора трека используется действующий `vector_auth_session` владельца, проверенный по хэшу токена в PostgreSQL и активному статусу аккаунта. Старый анонимный proof самостоятельно не предоставляет доступ. Срок анонимной сессии не ограничивает доступ владельца аккаунта через этот gate. Для анонимных сессий прежний proof сохраняется.
- Изменяющие запросы навигатора с аккаунтом: same-origin Fetch Metadata или CSRF double-submit для клиентов без Fetch Metadata; другие origins отклоняются. Отдельные account endpoints по-прежнему требуют CSRF double-submit. Привязка сессии проверяет фактического владельца после условного UPDATE; конфликт — 409.
- Лимиты регистрации, входа и повторной отправки кодов используют PostgreSQL request_budgets с хэшированными ключами, вместо сбрасывающихся при создании API in-memory счётчиков. Это фиксированные интервалы; прежние количества и длительности сохранены.
- GET /api/diagnostic/latest выбирает уточнения по идентификатору возвращаемой диагностики. Полная история попыток и единый маршрут требуют отдельной приёмки.
- Промпты nav-5-8 и nav-9-11 версии 1.0.6 допускают пять уникальных профессий одной отрасли. Недостаточная выдача не заполняется случайными профессиями.

### Дополнение OOD (кандидат)
`POST /api/profession-assistant/message` может вернуть `status=safety_support`: только статическое сообщение помощи, conversation_id равен request_id и не является сохранённым диалогом. Не сохраняется и не передаётся LLM; не изменяет карьерную квоту. Не использовать этот ID для следующего сообщения. Для обычной генерации обязательна семантическая проверка; при отказе проверки 502 с прежним контрактом ошибки.
