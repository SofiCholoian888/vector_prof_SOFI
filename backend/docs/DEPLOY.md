# Развёртывание «Вектора»

**Актуальный публичный адрес Railway (с 14.12.2026):** https://vector-app.up.railway.app/ Проверки текущего Railway: `/` и `/api/health` через этот HTTPS-origin.

[Переменные](../../docs/deployment-variables.md) · [Перенос и возврат](../../docs/MIGRATION.md) · [Backup и восстановление](../../docs/DISASTER_RECOVERY.md) · [Расходы](../../docs/COST_OPTIMIZATION.md)

| Компонент | Сборка и запуск | Проверка |
|---|---|---|
| Frontend | `infrastructure/frontend.Dockerfile`, Next.js на Node 22.22.3, порт 3001. `BACKEND_INTERNAL_URL` используется при сборке rewrite и проверяется при запуске. | Главная и `/api/health` через этот frontend. Браузер работает с относительными `/api`. |
| Backend | `backend/Dockerfile`, Node 22.22.3, `sh scripts/start-portable.sh backend`, порт 3000. До старта проверяет критические параметры, на диске читает замороженный каталог и RAG. | `/api/health` проверяет SQL и сообщает версию. Внешний шлюз и доставку проверяют отдельными запросами. |
| Worker | Тот же backend-образ, `sh scripts/start-portable.sh worker`. Отдельный процесс с PostgreSQL и разрешённым AI Gateway. | SQL `generation_jobs`, состояние контейнера, запуск и восстановление разрешённой синтетической задачи. |
| OOD | `ml/ood/Dockerfile`, Python 3.12.14, приватный порт 8090, pinned зависимости inference и содержимое модели в Git. | `/health` сообщает версию и статус принятия. В разрешённом режиме сравнивают классификацию тестовой выборки. |
| PostgreSQL | PG 18.7 в Compose, приватный PostgreSQL 18 в графе Railway. Долговечный том. | `pg_isready`, журнал миграций и сверка UUID/FK, backup/restore. |

## Независимый Docker

Требуется Docker Engine с Compose ≥ 2.24, достаточно диска для сборок и закрытый доступ к хосту. Поместите разрешённые переменные в защищённый env-файл. `POSTGRES_PASSWORD` для Compose задаётся в URI-безопасном формате, например 64 hex. `SESSION_PROOF_SECRET` от 32 байт и `ASSISTANT_OOD_TOKEN` от 24 байт. Укажите доступ к AI Gateway. Для корпоративного LiteLLM базовый URL — `https://litellmru.ds-hub-cf.ru` **без `/v1`** и без суффикса endpoint. Backend и Worker используют этот же адрес. Клиент `gatewayEndpoint` добавляет `/chat/completions` для GigaChat-3-Lightning или `/embeddings` для EmbeddingsGigaR; итоговые URL не содержат `/v1`. `LLM_BASE_URL`, если задан, имеет приоритет над `AI_API_BASE_URL`: не оставляйте там старый адрес. Ключ передаётся только через серверный секрет. Почта и разрешённые флаги Backend могут быть в отдельном защищённом `VECTOR_BACKEND_ENV_FILE`.

```bash
docker compose --env-file "$VECTOR_ENV_FILE" up -d --build
docker compose --env-file "$VECTOR_ENV_FILE" ps
```

Встроенный шаг `migrate` завершается до запуска Backend и Worker. Он применяет только отсутствующие миграции. Для новой лабораторной базы наполнение Freeze запускается отдельно и требует явно выбранной изолированной цели. Для переноса production сначала восстановите и сравните базы. Frontend публикует только loopback-порт, для внешнего доступа нужен согласованный HTTPS ingress. DB, OOD и Worker доступны только внутри сети. Закрытое окружение не должно содержать реальных пользователей до приёмки.

`VECTOR_REQUIRE_LIVE_AI=false` используется для изолированной репетиции. Проверьте, что при запуске на авторизованной площадке он установлен в true. Отдельно подтверждаются LLM, semantic retrieval, SMTP/HTTPS-доставка, очередь, авторизация и переходы по реальному SHA. Инструмент проверки полной синтетической репетиции — [test-compose.sh](../../infrastructure/test-compose.sh).

## Railway

[Действующий контур и переход на IaC](../RAILWAY_DEPLOY.md). Версию выпуска выбирают по проверенному `main`. Производственные миграции и действия на исходном Railway проходят по регламенту восстановления. Исторические конфигурации MVP с Vercel остаются в истории Git и в архивных релизных материалах.
