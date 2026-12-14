# Развёртывание в Railway

[Существующий процесс переноса и возврата](../docs/MIGRATION.md) · [Переменные](../docs/deployment-variables.md) · [Резервирование и сверка](../docs/DISASTER_RECOVERY.md)

## Существующий и новый контуры

Действующий контур состоит из Frontend, Backend, Worker, OOD и PostgreSQL. У существующего Backend в Railway выставлен pre-deploy `npm run db:migrate`. Перед изменением исходного деплоя проверьте активный source, историю миграций и отдельный staged diff. Деплой старого source не нужен для подготовки нового окружения.

Production включает проверку владельца сессии (`NODE_ENV=production`), даже без `SESSION_PROOF_ENFORCED`.
Backend и Worker отклоняют запуск с `USE_MOCK_EMBEDDINGS=true` в production. Для почты production доступны HTTP или SMTP. Файловый транспорт предназначен для локальных тестов.

- `SESSION_PROOF_SECRET` — не короче 32 байт UTF-8. Без неё `POST /api/track/select` и генерация отвечают `503 Session ownership is not configured`.
- `DATABASE_URL`
- `NODE_ENV=production`

Регистрация в production закрыта, пока не заданы **все** пункты:

- `AUTH_REGISTRATION_ENABLED=true` только после рабочего SMTP;
- `AUTH_CHALLENGE_SECRET` — отдельный длинный секрет;
- `AUTH_EMAIL_TRANSPORT=smtp`;
- `SMTP_HOST=smtp.mail.ru`;
- `SMTP_PORT=465`;
- `SMTP_SECURE=true`;
- `SMTP_FROM` — адрес отправителя Mail.ru;
- `SMTP_USER` — тот же ящик;
- `SMTP_PASSWORD` — пароль приложения Mail.ru.

Frontend: `BACKEND_INTERNAL_URL` на внутренний URL backend, браузер ходит на тот же origin через rewrite `/api`. Cookie `SameSite=strict; Secure`. Отдельный публичный URL backend без proxy не получит proof-cookie.

После смены переменных нужен redeploy Backend. Значения в Git не класть.

## Синхронизация каталога PostgreSQL

Канонический источник: `backend/data/export/navigator.json`, версия `data_freeze_1_json_v1`. Старый граф не используется для импорта.

Из каталога backend:

У новой цели единый граф [Railway IaC](../.railway/railway.ts). Прежний Railway Config as Code с отдельными TOML устаревает и недоступен для новых сервисов. Граф закрепляет Dockerfile, старт, healthcheck, единственные реплики и PG 18. Миграции выполняются оператором по отдельному шагу. Политика `ignore` сохраняет секреты у владельца. Связи Backend, OOD и Frontend используют приватные домены Railway из целевого окружения.

```bash
npm ci --prefix .railway
node --experimental-strip-types .railway/validate.mjs
railway status --json
railway config plan
```

CLI должен быть связан с утверждённым проектом и окружением. Значения `VECTOR_TARGET_PROJECT_ID`, `VECTOR_TARGET_ENVIRONMENT_ID`, `VECTOR_RAILWAY_PHASE` и `VECTOR_RELEASE_SHA` передаются через операторский env. Фазы `prepare`, `api`, `release` описаны в регламенте переноса. Проверьте план на отсутствие удаления, пересоздания тома, лишних подключений и смены переменных. Для исходного проекта используйте состояние и SHA активных деплоев из Railway, не переносите автоматически staged patch.

После запуска сравните deployment ID, source SHA и статус `SUCCESS`. Публичный workflow **Navigation regression and deployment smoke** принимает HTTPS-origin и SHA текущего запуска. Для периодического read-only smoke переменная GitHub Actions `VECTOR_PRODUCTION_URL` указывает на согласованное публичное окружение. Пока она не задана, CI прогоняет изолированное E2E без привязки к домену старого аккаунта.

## Синхронизация каталога

Канонический Data Freeze — `backend/data/export/navigator.json`, версия `data_freeze_1_json_v1`. Для уже восстановленной БД используется `npm run db:audit:freeze` с разрешённым доступом на чтение. Импорт `npm run db:sync` требует одобренного плана, копии, подтверждения источника и целевой БД. Сверяйте UUID и внешние ключи по агрегатам и хэшам. Прежние каталоги, AN-04 и неопубликованная часть AN-05 сохраняют собственные правила выдачи.
