# Railway backend deployment

The backend service builds from `/backend` and runs `npm run db:migrate` before startup. Health endpoint: `/api/health`.

## Обязательные переменные Backend

Не печатать значения секретов. `SESSION_SECRET` кодом ownership **не читается**.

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

```bash
npm run db:seed
node scripts/sync-hybrid-catalog.mjs
````

Обе команды проверяют источник без записи. После проверенной резервной копии и сверки целевой DATABASE_URL:

```bash
CONFIRM_CATALOG_SYNC=data_freeze_1_json_v1 npm run db:sync
npm run db:audit:freeze
````

Импортирует 16 отраслей, 152 профессии, 193 навыка, 151 организацию, 337 программ, 184 пробы и связи (677/624/252). Самостоятельные задания и история вакансий не импортируются этим скриптом. Прошедшие пробы деактивируются; остальные статусы не являются подтверждением доступности. Старые строки не удаляются. Повторный импорт и сохранение UUID требуют фактической проверки БД. Миграции выполняются отдельно от транзакции импорта. Не запускайте автоматически на production без резервной копии.


## Проверка после стабилизации

Обычный pre-deploy — только `npm run db:migrate`. Не добавлять автоматический импорт каталога. `npm run db:audit:freeze` выполняет read-only сверку идентификаторов и связей, выводит агрегированные результаты и контрольные хэши UUID без пользовательских данных. Сравнение хэшей двух запусков необходимо для подтверждения сохранности UUID. Успешная сборка не является подтверждением живого AI, SMTP, маршрута или нагрузки. Перед изменением данных необходимо проверить резервное копирование и восстановление.
