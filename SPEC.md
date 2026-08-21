# «Не забыл» — фундамент проекта (skeleton). Спецификация для реализации

Сервис напоминаний для бьюти-мастеров. Это задача-фундамент (каркас инфраструктуры + скелет фронта/бэка). Фичи здесь НЕ реализуем — только рабочий каркас, на котором поедут фичи.

## Жёсткие правила
- Стек: backend Node.js (Express) + PostgreSQL (драйвер `pg`), frontend Vue 3 + Vite. ESM (type: module) везде.
- ВСЕ секреты только из ENV. Ничего не хардкодить. Дать `.env.example` с перечнем.
- Порты: backend `8000`, frontend `8001`, оба bind `0.0.0.0`. (Docker может быть недоступен — сервисы должны стартовать и через npm-скрипты.)
- БД: общий хост `db:5432`, ОТДЕЛЬНАЯ база `ne_zabyl`. Приложение НЕ должно писать в базу `dev`.
- UI-тексты на русском (заложить i18n, ru-локаль по умолчанию).
- Не трогать каталог `design/` (его ведёт дизайнер) — не создавать и не писать в него.

## Структура монорепо (projects/ne-zabyl/)
```
backend/        Express API
frontend/       Vue 3 + Vite SPA
docker-compose.yml   backend + frontend; БД — ВНЕШНИЙ общий db (external network/host)
.env.example    перечень всех переменных
.gitignore
README.md       команды запуска (docker и прямой npm)
SPEC.md         (этот файл)
```

## ENV (.env.example) — перечислить с пояснениями, без реальных значений
- DATABASE_URL=postgres://dev:dev@db:5432/ne_zabyl   # отдельная БД ne_zabyl
- PORT=8000                       # backend
- HOST=0.0.0.0
- NODE_ENV=development
- TELEGRAM_BOT_TOKEN=             # токен Telegram-бота (канал telegram)
- SMTP_HOST=
- SMTP_PORT=
- SMTP_USER=
- SMTP_PASSWORD=
- SMTP_FROM=                      # email-канал
- SMS_API_KEY=                    # SMS-канал (v2, не реализуем — задел)
- FRONTEND_PORT=8001
- VITE_API_BASE_URL=http://localhost:8000   # фронт -> API

## БД: схема и миграции
- Инструмент миграций: `node-pg-migrate` (зависимость backend), скрипты `migrate up`/`migrate down`. Миграции читают DATABASE_URL из ENV.
- Бизнес-сущности — в схеме `core`. Детальный лог сообщений — в ОТДЕЛЬНОЙ схеме `logs` (требование: отдельное хранилище под детальный лог каждого шага каскада).
- Расширение `pgcrypto` для gen_random_uuid().

### ENUM-типы
- core.channel: 'telegram','email','sms'   (sms — задел на v2, не реализуем)
- core.slot_status: 'scheduled','confirmed','completed','cancelled','no_show'
- core.notification_status: 'pending','sent','failed','cancelled','skipped'
- logs.message_status: 'queued','sent','delivered','failed','bounced'

### Таблицы (core)
master:
  id uuid pk default gen_random_uuid()
  salon_id uuid NULL            -- ЗАДЕЛ на мульти-мастер/салон (v2), сейчас не используется
  is_owner boolean NOT NULL default true   -- ЗАДЕЛ v2
  name text NOT NULL
  phone text
  email text
  telegram_chat_id text
  timezone text NOT NULL default 'Europe/Moscow'
  created_at timestamptz NOT NULL default now()
  updated_at timestamptz NOT NULL default now()

client:
  id uuid pk default gen_random_uuid()
  master_id uuid NOT NULL references core.master(id) on delete cascade
  name text NOT NULL
  phone text
  email text
  telegram_chat_id text
  preferred_channel core.channel NULL
  created_at, updated_at timestamptz default now()
  index (master_id)

procedure:        -- услуга/процедура
  id uuid pk
  master_id uuid NOT NULL references core.master(id) on delete cascade
  name text NOT NULL
  duration_minutes int NOT NULL default 60
  price numeric(10,2) NULL
  created_at, updated_at
  index (master_id)

slot:             -- запись клиента
  id uuid pk
  master_id uuid NOT NULL references core.master(id) on delete cascade
  client_id uuid NOT NULL references core.client(id) on delete restrict
  procedure_id uuid NULL references core.procedure(id) on delete set null
  starts_at timestamptz NOT NULL
  ends_at timestamptz NOT NULL
  status core.slot_status NOT NULL default 'scheduled'
  notes text
  created_at, updated_at
  index (master_id, starts_at)

notification:     -- ступень каскада напоминаний, привязана к слоту
  id uuid pk
  slot_id uuid NOT NULL references core.slot(id) on delete cascade
  channel core.channel NOT NULL
  scheduled_at timestamptz NOT NULL     -- когда отправить
  offset_label text                     -- ярлык ступени ('24h','2h','after')
  status core.notification_status NOT NULL default 'pending'
  attempts int NOT NULL default 0
  created_at, updated_at
  index (status, scheduled_at)
  index (slot_id)

### Таблица (logs) — отдельное хранилище детального лога отправок
message_log:
  id bigserial pk
  notification_id uuid NULL references core.notification(id) on delete set null
  slot_id uuid NULL          -- денормализовано для выборок
  channel core.channel NOT NULL
  recipient text NOT NULL    -- кому (phone/email/chat_id)
  status logs.message_status NOT NULL
  provider_message_id text
  error text
  payload jsonb              -- снимок отправленного
  created_at timestamptz NOT NULL default now()
  index (notification_id)
  index (created_at)

Все updated_at — через триггер обновления (функция core.set_updated_at + триггеры), либо обновлять в коде. Предпочесть триггер.

## Backend (Express)
Структура:
```
backend/
  package.json   (type: module; scripts: start, dev (--watch), migrate, migrate:down, lint?)
  .migrations/   или migrations/  (node-pg-migrate)
  src/
    index.js          точка входа: создаёт app, слушает HOST:PORT, graceful shutdown
    app.js            сборка express-приложения, middleware (json, базовый error-handler, request-id опц.)
    config/env.js     читает и валидирует ENV (DATABASE_URL, PORT, HOST...), кидает понятную ошибку если нет
    db/pool.js        pg Pool из DATABASE_URL, экспорт query/pool, проверка соединения
    routes/index.js   корневой роутер, монтирует /health и заготовки
    routes/health.js  GET /health -> 200 {status:'ok', db:'up'|'down'} (пингует БД SELECT 1)
    services/         (пустые заготовки-заглушки с комментариями: notificationService и т.п.)
    models/           (заготовки доступа к данным; можно простые функции на pool)
  .env НЕ коммитим
```
- /health: проверяет соединение с БД (SELECT 1). Если БД недоступна — db:'down', но сам эндпоинт отвечает 200 (или 503 при down — выбрать 200 с полем db, чтобы healthcheck различал). Верни 200 со status ok и полем db.
- Конфиг env.js: если DATABASE_URL отсутствует — падать с явным сообщением на старте.
- Слои присутствуют как заготовки с краткими docblock-комментариями на русском, без бизнес-логики.

## Frontend (Vue 3 + Vite)
```
frontend/
  package.json  (scripts: dev -> vite, build, preview)
  vite.config.js  server: { host: '0.0.0.0', port: 8001 }  (порт можно из env FRONTEND_PORT, дефолт 8001)
  index.html
  src/
    main.js       создаёт app, подключает i18n
    App.vue       базовый layout (шапка «Не забыл», контейнер, подвал)
    i18n.js       vue-i18n, локаль 'ru' по умолчанию, словарь ru с парой ключей
    api/client.js axios или fetch-обёртка, baseURL = import.meta.env.VITE_API_BASE_URL
    components/    (заготовки)
    views/Home.vue  стартовая: показывает статус API (дёргает GET /health и выводит «API: ok / БД: up»)
```
- На старте Home.vue запрашивает /health у backend и показывает результат (доказательство связи фронт-бэк).
- Тексты — на русском через i18n.

## docker-compose.yml
- Сервисы: backend (build ./backend, ports 8000:8000, env_file .env, depends на внешней сети), frontend (build ./frontend, ports 8001:8001, env_file .env).
- БД НЕ поднимаем (внешний общий `db`). Подключиться к внешней docker-сети, где живёт `db`, через `networks: { default: { external: ... } }` ИЛИ закомментировать с пояснением, что db — внешний хост среды. Поскольку среда исполнения может не иметь docker, compose — артефакт для хост/прод-запуска. Дай Dockerfile для backend и frontend (node:22-alpine, multi-stage для фронта не обязателен).
- Секреты только через env_file/environment, не хардкодить.

## README.md (на русском)
Команды запуска двумя путями:
1) Прямой (рекомендуется в этой среде, docker может отсутствовать):
   - backend: cd backend && npm install && npm run migrate && npm run dev  (слушает 0.0.0.0:8000)
   - frontend: cd frontend && npm install && npm run dev  (слушает 0.0.0.0:8001)
   - проверка: curl http://localhost:8000/health ; открыть http://localhost:8001
2) Docker: docker compose up -d  (если docker доступен)
Описать .env (скопировать из .env.example), переменные, что БД — отдельная ne_zabyl в общем db.

## .gitignore
node_modules, .env, dist, build, логи.

## Что НЕ делать
- Не реализовывать бизнес-логику напоминаний/каскада/отправки.
- Не трогать design/.
- Не писать в БД dev.
