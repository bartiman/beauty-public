# «Не забыл» — системная архитектура

Статус: дизайн до реализации. Документ — блокер для всех задач разработки.
Основан на финализированном техническом задании и существующем каркасе.

Документ описывает целевую архитектуру v1 и заделы под v2. Каркас БД и бэкенда уже частично реализован (миграции `core`/`logs`, заготовки слоёв) — здесь он дополняется до полной модели и фиксируются контракты, по которым ведётся разработка.

---

## 1. Назначение и границы системы

Веб-сервис напоминает клиентам бьюти-мастеров о визитах по настраиваемому каскаду каналов (Telegram → Email → fallback мастеру; SMS — задел v2). Мастер ведёт календарь записей, реестр услуг и карточки клиентов в личном кабинете. Сервис фиксирует исход визита (пришёл/не пришёл) и даёт простую аналитику.

Границы v1:
- одна роль — мастер-одиночка (саморегистрация);
- монетизации и платежей нет;
- два домена ведут на одно приложение;
- один общий Telegram-бот сервиса на всех мастеров;
- хостинг прод — в РФ (152-ФЗ).

Вне границ v1 (заделы, не реализуются): мультимастер/салон, SMS-канал, предложение альтернативных окон при отказе, публичный календарь мастера.

---

## 2. Принципы и ограничения

- **Стек фиксирован ТЗ:** Node.js (Express, ESM) + PostgreSQL, Vue 3 + Vite, Docker локально. Драйвер `pg`, миграции `node-pg-migrate`.
- **Без лишней инфраструктуры.** Очереди и крон строятся на PostgreSQL (`pg-boss`), без Redis/RabbitMQ — один stateful-компонент (БД), проще эксплуатация и соответствие требованию «всё в РФ».
- **Все секреты — из ENV.** Ничего не хардкодим. Провайдеры каналов и токены — через конфиг.
- **Абстракция провайдеров.** Каналы доставки и email-провайдер скрыты за интерфейсом — замена провайдера не трогает движок каскада.
- **Идемпотентность и защита от гонок** — на уровне БД (constraints, атомарные переходы статусов) плюс очередь, а не только в коде приложения. БД — последняя линия обороны.
- **Подробное логирование каждого шага** каскада — в отдельной схеме `logs` (отдельное хранилище по ТЗ).
- **152-ФЗ by design:** учёт согласий, минимизация ПД, право на удаление, хранение в РФ.
- **v2-ready, но не v2.** Заделы выражены в схеме (nullable-поля, enum-значения, точки расширения) без рабочей логики.

---

## 3. Технологический стек и обоснование ключевых решений

| Область | Выбор | Обоснование |
|---|---|---|
| Backend | Node.js 22, Express, ESM | по ТЗ; каркас уже на этом |
| БД | PostgreSQL 16, драйвер `pg` | по ТЗ; одна БД `ne_zabyl`, схемы `core`/`logs` |
| Миграции | `node-pg-migrate` | уже в каркасе |
| Очередь задач + планировщик | **`pg-boss`** | очередь и крон на самой PostgreSQL: не нужен Redis; транзакционная семантика, `singletonKey` для идемпотентности, `schedule(name, cron, …)` для крона, dead-letter и retry из коробки |
| Анти-double-booking | PG `EXCLUSION` constraint (`btree_gist`) + транзакция + сериализация через очередь | гарантия на уровне БД, не зависящая от кода |
| Telegram | **`grammY`** | актуальная типизированная библиотека; deep-link payload через `/start` (`ctx.match`), `InlineKeyboard`+`callbackQuery` для кнопок Подтвердить/Отменить, webhook и long-polling |
| Email | **`nodemailer`** (SMTP) за абстракцией канала | стандарт для SMTP в Node; провайдер задаётся через ENV |
| Frontend | Vue 3 + Vite, vue-i18n (ru) | по ТЗ; каркас готов |
| Аутентификация | сессионные httpOnly-cookie ИЛИ JWT (см. §6.1) | open self-registration, восстановление пароля по email |

Версии и API сверены с актуальной документацией (Context7): `pg-boss` — `send/work/schedule/createQueue` с `singletonKey`, `retryLimit/retryDelay`, dead-letter; `grammY` — deep-link через `ctx.match` в обработчике `start`, `InlineKeyboard().text(label, data)` + `bot.callbackQuery(data, …)`. Перед реализацией каждый дев повторно сверяется с Context7 по своей библиотеке.

---

## 4. Карта модулей и зависимости

Монолит с чёткими внутренними границами (модульный монолит). Один деплой-артефакт backend, внутри — изолированные модули с явными контрактами. Это упрощает v1 и не мешает вынести модуль в сервис позже.

```
                         ┌─────────────────────────────┐
                         │      Frontend (Vue SPA)      │
                         └──────────────┬──────────────┘
                                        │ REST/JSON (cookie|JWT)
            ┌───────────────────────────┴───────────────────────────┐
            │                    Backend (Express)                    │
            │                                                         │
            │  ┌─────────┐  ┌──────────┐  ┌───────────┐  ┌────────┐  │
            │  │  Auth   │  │ Cabinet  │  │ Calendar/ │  │Registry│  │
            │  │ (master)│  │ (master, │  │  Slots    │  │ услуг  │  │
            │  │         │  │ clients) │  │(booking)  │  │        │  │
            │  └────┬────┘  └────┬─────┘  └─────┬─────┘  └───┬────┘  │
            │       │            │              │            │       │
            │  ┌────┴────────────┴──────────────┴────────────┴────┐ │
            │  │             Domain core (PostgreSQL core.*)        │ │
            │  └───────────────────────┬──────────────────────────┘ │
            │                          │                              │
            │  ┌───────────────────────┴──────────────────────────┐ │
            │  │        Cascade Engine (движок каскада)            │ │
            │  │   планировщик ступеней + воркеры (pg-boss)        │ │
            │  └───────┬───────────────────────────────┬──────────┘ │
            │          │ через Channel Abstraction      │             │
            │  ┌───────┴────────┐  ┌──────────────┐  ┌──┴─────────┐  │
            │  │ Telegram канал │  │ Email канал  │  │ SMS (v2)   │  │
            │  │   (grammY)     │  │ (nodemailer) │  │  stub      │  │
            │  └───────┬────────┘  └──────┬───────┘  └────────────┘  │
            │          │                  │                           │
            │  ┌───────┴──────────────────┴───────────────────────┐ │
            │  │   Telegram Bot (1 общий) ── deep-link binding     │ │
            │  └───────────────────────────────────────────────────┘ │
            │                                                         │
            │  ┌────────────┐   ┌──────────────────────────────────┐ │
            │  │ Analytics  │   │ Logging (logs.message_log)        │ │
            │  └────────────┘   └──────────────────────────────────┘ │
            │  ┌─────────────────────────────────────────────────┐  │
            │  │ Compliance (consent, политика, право на удаление) │  │
            │  └─────────────────────────────────────────────────┘  │
            └─────────────────────────────────────────────────────────┘
                          │ pg-boss (очереди + cron) на той же PostgreSQL
```

**Правила зависимостей:**
- Модули общаются через сервисные контракты (функции/интерфейсы), не лезут в чужие таблицы напрямую.
- Доменные модули (Cabinet, Calendar, Registry) **не знают** о каналах — только ставят/отменяют записи и порождают доменные события для движка каскада.
- Cascade Engine **не знает** деталей каналов — работает через `Channel` интерфейс.
- Channel-реализации **не знают** о движке — только умеют отправить сообщение и вернуть результат.
- Telegram Bot — отдельная точка входа (webhook/polling), пишет в домен через те же сервисы (привязка клиента, обработка callback Подтвердить/Отменить).

---

## 5. Модель данных

Существующий каркас (`ao9`) уже создал в схеме `core`: `master`, `client`, `procedure`, `slot`, `notification`; в схеме `logs`: `message_log`; enum-типы `channel`, `slot_status`, `notification_status`, `message_status`; составные FK для изоляции данных между мастерами; CHECK-ограничения; триггеры `updated_at`. Ниже — **дополнения** до полной модели v1 и заделы v2. Реализуются отдельными миграциями (не ломая существующие).

### 5.1 Аутентификация и аккаунт мастера (дополнение `core.master` + новые таблицы)

`core.master` — добавить:
- `email text NOT NULL` + `UNIQUE (lower(email))` (через `CREATE UNIQUE INDEX ... ON core.master (lower(email))`) — логин по email, открытая саморегистрация;
- `password_hash text NOT NULL` — Argon2id (предпочтительно) или bcrypt;
- `email_verified_at timestamptz NULL` — подтверждение email при регистрации;
- `status text NOT NULL DEFAULT 'active'` — `active|blocked` (модерация/блокировка);
- `salon_id uuid NULL` — задел v2 (см. §13.3): остаётся nullable-заглушкой, в v2 станет FK на `core.salon`.

**Корректировка существующей миграции (решение по M1):** каркас (`init.js:78`) создал `core.master.is_owner boolean NOT NULL DEFAULT true`. Эта колонка **удаляется** корректирующей миграцией. Обоснование: в v2 владение/роль выводятся из `core.master_role.role='owner'` (§13.3) — это единственный источник правды; колонка `is_owner` в v1 всегда `true` (мёртвая денорм), а в v2 стала бы вторым, расходящимся с `master_role`, источником. Заодно убирается противоречие критерию «v2-задел должен быть nullable, не `NOT NULL DEFAULT`». Миграция: `ALTER TABLE core.master DROP COLUMN is_owner;` (БД на стадии v1 пустая — потери данных нет). Если по продуктовым причинам флаг владельца понадобится денормализованным в v1, допустима альтернатива `ALTER COLUMN is_owner DROP NOT NULL, DROP DEFAULT` (nullable, незаполненный) — но дефолт решения: DROP.

Замечание по миграции email: текущая схема создаёт `master.email` как nullable без уникальности. Миграция аутентификации делает email обязательным/уникальным и добавляет поля паролей. На пустой БД — простой `ALTER`; для существующих строк предусмотреть backfill/ручную чистку (на стадии v1 БД пустая).

`core.password_reset_token`:
```
id            uuid pk default gen_random_uuid()
master_id     uuid not null references core.master(id) on delete cascade
token_hash    text not null            -- хранить только хэш токена (sha-256), не сам токен
expires_at    timestamptz not null
used_at       timestamptz null
created_at    timestamptz not null default now()
index (master_id), index (token_hash)
```

`core.email_verification_token` — аналогично (подтверждение email при регистрации). Можно объединить с `password_reset_token` через поле `purpose text` (`reset|verify`) — предпочесть одну таблицу `core.auth_token(purpose, token_hash, …)`.

Сессии:
- **Вариант A (рекомендуется):** серверные сессии в таблице `core.session(id, master_id, expires_at, created_at, user_agent, ip)` + httpOnly/SameSite cookie. Плюс: мгновенный отзыв, простой logout-all, аудит. Минус: запрос в БД на проверку (кэшируемо).
- Вариант B: stateless JWT (access короткоживущий + refresh). Плюс: без запроса в БД. Минус: сложнее отзыв, нужен blacklist для compliance (право «выйти со всех устройств»).

Решение: **серверные сессии (A)** — для compliance/152-ФЗ важна возможность отзыва доступа; нагрузка на старте мала. Cookie: `HttpOnly`, `Secure`, `SameSite=Lax`.

### 5.2 Конфигурация каскада на уровне мастера (новые таблицы — ядро движка)

ТЗ: порядок каналов drag-and-drop, каждый канал вкл/откл, тайминги настраиваются на уровне мастера. Текущий каркас этого не покрывает (`notification.offset_label` — лишь ярлык). Вводим:

`core.cascade_settings` (1 строка на мастера):
```
master_id               uuid pk references core.master(id) on delete cascade
fallback_enabled        boolean not null default true       -- финальный fallback мастеру
fallback_offset_minutes int not null default 120            -- за сколько до визита (дефолт 2ч)
fallback_channel        core.channel not null default 'email'     -- канал уведомления мастера (email — безопасный дефолт: привязка TG мастера не предусмотрена в v1)
created_at, updated_at
```
`fallback_channel` определяет, через какой канал уведомить мастера: `telegram` — если у мастера есть `telegram_chat_id`; иначе `email`. При планировании каскада воркер материализует отдельную строку `core.notification` с `offset_label='fallback_master'` (без колонки `recipient` — в схеме `core.notification` её нет). В момент отправки воркер dispatch резолвит получателя из записи `master` по `offset_label='fallback_master'`: берёт `master.telegram_chat_id` (при `fallback_channel=telegram`) или `master.email`, отправляет через `Channel`-интерфейс, пишет фактический получатель в `logs.message_log.recipient`. Ступень мастера не имеет кнопок Подтвердить/Отменить, только информационное сообщение «Клиент <имя> не подтвердил визит в <время>».

`core.cascade_step` (ступени каскада клиентских напоминаний, упорядочены):
```
id               uuid pk default gen_random_uuid()
master_id        uuid not null references core.master(id) on delete cascade
channel          core.channel not null                 -- telegram|email|(sms v2)
position         int not null                          -- порядок (drag-and-drop)
enabled          boolean not null default true
offset_minutes   int not null                          -- за сколько до визита слать (1-я ступень: 1440=24ч)
gap_minutes      int null                              -- через сколько эскалировать на следующий канал при «нет ответа» (дефолт 240=4ч)
created_at, updated_at
unique (master_id, position)
unique (master_id, channel)                            -- один канал = одна ступень в v1
check (offset_minutes >= 0)
index (master_id)
```

Семантика дефолтов (C1 из ТЗ), создаются при регистрации мастера:
- step1: telegram, position=1, offset=1440 (за 24ч), gap=240 (нет ответа → следующий канал через 4ч);
- step2: email, position=2, `offset_minutes=1200` (дефолт: за 20ч до визита; фактический момент отправки — по формуле §8.2: `max(starts_at−1200, sent_TG+gap_TG)`), `gap_minutes=240`;
- fallback мастеру: `cascade_settings.fallback_offset_minutes=120` (за 2ч), если клиент не подтвердил.

Тайминги полностью переопределяются мастером. SMS-ступень в v1 не создаётся (enum-значение есть, ступень — задел v2).

### 5.3 Слот: подтверждение клиентом и исход (дополнение `core.slot`)

`core.slot` — добавить:
- `client_response text NOT NULL DEFAULT 'none'` — `none|confirmed|cancelled` (ответ клиента кнопкой/ссылкой);
- `client_responded_at timestamptz NULL`;
- `responded_via core.channel NULL` — каким каналом ответил.

Связь со `slot_status` (enum уже есть: `scheduled|confirmed|completed|cancelled|no_show`):
- `client_response='confirmed'` → переводит `status` `scheduled→confirmed` (авто, C3);
- `client_response='cancelled'` → `status→cancelled`, останавливает каскад;
- исход «пришёл/не пришёл» (`completed`/`no_show`) ставит мастер вручную ИЛИ авто-вывод из подтверждения (C3) — правило вывода фиксируется в §10.

`core.slot` уже защищён составными FK (client/procedure того же мастера) и CHECK `ends_at > starts_at`.

### 5.4 Анти-double-booking (дополнение `core.slot` — критично)

Добавить ограничение-исключение, чтобы два активных слота одного мастера не пересекались по времени:
```
-- расширение
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- генерируемый диапазон + exclusion только для активных статусов
ALTER TABLE core.slot ADD CONSTRAINT slot_no_overlap
  EXCLUDE USING gist (
    master_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status IN ('scheduled','confirmed'));
```
Отменённые/завершённые слоты (`cancelled|completed|no_show`) исключаются из проверки — освобождают время. Это гарантия БД: даже при гонке двух запросов второй упадёт на constraint. Подробнее о слоях защиты — §7.

### 5.5 Привязка Telegram (новая таблица)

Один общий бот; клиент привязывается к мастеру персональным deep-link/кодом (D2). `core.client.telegram_chat_id` уже есть, но привязка — двухфазный процесс (выдан код → клиент нажал Start → связали chat_id). Нужна таблица токенов привязки:

`core.telegram_link_token`:
```
id            uuid pk default gen_random_uuid()
client_id     uuid not null references core.client(id) on delete cascade
master_id     uuid not null references core.master(id) on delete cascade
code          text not null unique          -- payload для t.me/<bot>?start=<code>; короткий, URL-safe
status        text not null default 'pending'  -- pending|linked|expired
linked_chat_id text null
expires_at    timestamptz null
created_at, updated_at
index (client_id), index (code)
```
По нажатию Start с payload `code`: бот находит токен → пишет `telegram_chat_id` в `core.client`, ставит `status='linked'`. Идемпотентность: повторный Start с тем же кодом не плодит привязок.

### 5.6 Подтверждение по email (ссылка)

Email-кнопки Подтвердить/Отменить — это ссылки с одноразовым подписанным токеном. Хранить как:

`core.slot_action_token`:
```
id          uuid pk default gen_random_uuid()
slot_id     uuid not null references core.slot(id) on delete cascade
action      text not null                  -- confirm|cancel
token_hash  text not null                  -- sha-256 от токена в ссылке
expires_at  timestamptz not null           -- до момента визита
used_at     timestamptz null
created_at  timestamptz not null default now()
index (slot_id), index (token_hash)
```
Ссылка вида `https://<домен>/r/<token>` → GET **только показывает страницу подтверждения**, не мутирует слот. Клиент нажимает кнопку на странице → браузер шлёт `POST /r/<token>/apply` (с CSRF-токеном в форме) → бэкенд применяет действие к слоту, редирект на страницу результата. Причина: антивирусы, корп-proxy и клиенты почты ходят по ссылкам GET-ом и иначе авто-сработают отмену; одноразовость токена делает это невосстановимым. Токен одноразовый (`used_at`), с TTL.

Альтернатива без таблицы — HMAC-подписанный stateless токен (`slot_id|action|exp`, подпись секретом из ENV). Решение: **таблица токенов** — даёт одноразовость и аудит (для 152-ФЗ важнее), TTL и явный отзыв.

### 5.7 Реестр услуг — отраслевой набор

`core.procedure` уже есть (per-master). Дополнительно — справочник-шаблон отраслевых услуг для префилла при регистрации:

`core.procedure_template` (глобальный справочник, не per-master):
```
id               uuid pk default gen_random_uuid()
name             text not null
duration_minutes int not null default 60
category         text null
is_active        boolean not null default true
```
Наполняется сидом (типовой бьюти-набор: стрижка, окрашивание, маникюр, педикюр, брови, ресницы, укладка и т.д. — состав согласует владелец сервиса). При регистрации мастера его `core.procedure` префиллится из активных шаблонов (мастер далее редактирует тайминги/цены/состав). Шаблон — источник дефолтов, не связь: правки мастера не зависят от справочника.

### 5.8 Согласия на обработку ПД (152-ФЗ, новая таблица)

`core.consent`:
```
id             uuid pk default gen_random_uuid()
master_id      uuid null references core.master(id) on delete cascade
client_id      uuid null references core.client(id) on delete cascade
purpose        text not null          -- pd_processing|privacy_policy|telegram_channel|marketing(v2)
policy_version text not null          -- версия документа, на который дано согласие
granted_at     timestamptz not null default now()
withdrawn_at   timestamptz null
source         text null              -- web|telegram|email
ip             inet null              -- доказательство согласия
created_at     timestamptz not null default now()
check ((master_id is null) != (client_id is null))   -- ровно одно значение не null
index (master_id), index (client_id)
```
Полиморфный `subject_type/subject_id` заменён двумя типизированными FK с CHECK-ограничением: запись не может стать orphan, связь с субъектом проверяется на уровне БД. При CASCADE DELETE на мастере или клиенте записи consent удаляются вместе с субъектом — нет висячих «доказательств» согласия без субъекта.

Мастер даёт согласие при регистрации (`purpose=pd_processing|privacy_policy`). Для Telegram-канала фиксируется дополнительный `purpose=telegram_channel` (см. §12). Для клиента ПД вносит мастер — фиксируется правовое основание (мастер подтверждает, что получил согласие клиента offline) + клиент может отозвать через бот/ссылку. Детали правовой модели — отдельная задача; здесь — место хранения.

### 5.9 Итоговая ER-сводка (v1)

```
master 1──* client
master 1──* procedure
master 1──* slot         (slot.client_id, slot.procedure_id — того же master, composite FK)
master 1──1 cascade_settings
master 1──* cascade_step
master 1──* auth_token / session / password_reset_token
master 1──* consent      (master_id FK; purpose=pd_processing|privacy_policy|telegram_channel)
client 1──* telegram_link_token
client 1──* consent      (client_id FK; purpose=pd_processing|telegram_channel)
slot   1──* notification        (ступени каскада, материализованные по расписанию)
slot   1──* slot_action_token   (email confirm/cancel)
notification 1──* logs.message_log   (детальный лог отправок)
procedure_template  — глобальный справочник (источник дефолтов)
salon (v2) 1──* master           (задел: master.salon_id + core.master_role)
```

---

## 6. Контракты модулей (backend)

Все REST-эндпоинты под `/api`, JSON, аутентифицированы сессией мастера (кроме auth и публичных resolve-токенов). Ответы об ошибках единым форматом `{ error: { code, message, details? } }`.

### 6.1 Auth
- `POST /api/auth/register` `{ name, email, password, timezone?, consent: true }` → создаёт мастера (`password_hash` Argon2id), шлёт письмо верификации, создаёт `cascade_settings`+дефолтные `cascade_step`, префиллит `procedure` из шаблонов, пишет `consent`. → 201 + сессия.
- `POST /api/auth/login` `{ email, password }` → сессия (cookie). Rate-limit по IP/email.
- `POST /api/auth/logout` → гасит сессию.
- `POST /api/auth/password/forgot` `{ email }` → всегда 200 (не раскрывать существование email), при наличии — письмо с reset-токеном.
- `POST /api/auth/password/reset` `{ token, password }` → меняет пароль, гасит прочие сессии.
- `GET  /api/auth/verify?token=…` → подтверждает email.
- `GET  /api/auth/me` → профиль текущего мастера.

### 6.2 Cabinet (профиль, таймзона, клиенты)
- `GET/PATCH /api/profile` — имя, телефон, **таймзона** (IANA, дефолт `Europe/Moscow`).
- `GET/POST /api/clients`, `GET/PATCH/DELETE /api/clients/:id` — карточка: имя, услуга (через слот), email, телефон, telegram-username. DELETE — с учётом 152-ФЗ (см. §12).
- `POST /api/clients/:id/telegram-link` → выдаёт deep-link (`t.me/<bot>?start=<code>`) и/или код для передачи клиенту.

### 6.3 Calendar / Slots (booking)
- `GET /api/slots?from=&to=` — список слотов в диапазоне (для календаря).
- `POST /api/slots` `{ client_id, procedure_id?, starts_at, duration_minutes? }` — создаёт слот; **сервер вычисляет `ends_at`** (по procedure.duration или явной длительности); проверка пересечений (§7); планирует каскад (§8.2). → 201 | 409 `slot_overlap`.
- `PATCH /api/slots/:id` — перенос/изменение: пересчёт `ends_at`, ре-проверка пересечений, **перепланирование каскада** (отмена старых pending-notification, генерация новых).
- `POST /api/slots/:id/cancel` — `status=cancelled`, отмена каскада.
- `POST /api/slots/:id/outcome` `{ outcome: 'completed'|'no_show' }` — ручной исход мастером (C3).

### 6.4 Procedures (реестр услуг)
- `GET /api/procedures`, `POST/PATCH/DELETE /api/procedures/:id` — per-master, редактируемые тайминги/цена.
- `GET /api/procedure-templates` — справочник (для добавления услуг).

### 6.5 Cascade settings
- `GET/PUT /api/cascade` — `cascade_settings` + упорядоченный массив `cascade_step` (drag-and-drop: клиент шлёт новый порядок `position`, вкл/откл, `offset_minutes`, `gap_minutes`). Валидация: (1) ≥1 включённый клиентский канал ИЛИ fallback включён; (2) при `fallback_enabled=true` — `fallback_offset_minutes < min(offset_minutes включённых клиентских ступеней)`: статический offset fallback меньше, чем у любой клиентской ступени; (3) при `fallback_enabled=true` — для каждой включённой клиентской ступени N с `gap_minutes` не-null: `offset_N - gap_N > fallback_offset_minutes` — иначе при максимальном сдвиге (фактический момент ступени N+1 = `max(starts_at−offset_{N+1}, sent_N+gap_N)`) следующая ступень или сам fallback могут прийти в неправильном порядке; дефолты (offset_TG=1440, gap=240, fallback=120 → 1440−240=1200>120 ✓; offset_email=1200, gap=240 → 1200−240=960>120 ✓) соответствуют инварианту.

### 6.6 Analytics
- `GET /api/analytics/summary?from=&to=` → `{ total, completed, no_show, cancelled, confirmed_rate }`.
- `GET /api/analytics/messages?from=&to=&channel=` → выборка из `logs.message_log` (канал, время, статус) с пагинацией.
- `GET /api/analytics/timeseries?from=&to=&granularity=day` → данные для простого графика.

### 6.7 Публичные (без сессии)
- `GET  /r/:token`       — показывает страницу подтверждения/отмены (без мутации слота; §5.6).
- `POST /r/:token/apply` — применяет действие к слоту (CSRF-токен из GET-формы); редирект на страницу результата.
- `POST /api/telegram/webhook` (если webhook-режим) — приём апдейтов бота (защищён secret-token заголовком).

### 6.8 Контракт «доменное событие → движок каскада»
Доменные модули не дёргают каналы. После создания/переноса/отмены слота вызывают сервис движка:
- `cascadeService.scheduleForSlot(slotId)` — материализует/перематериализует ступени `notification` по `cascade_step` мастера.
- `cascadeService.cancelForSlot(slotId)` — отменяет pending-ступени.
Это единственная точка связи домена и каскада.

---

## 7. Календарь и слоты: защита от double-booking

Три слоя, от внешнего к гарантирующему:

1. **Сериализация записи через очередь (pg-boss), ключ = `master_id`.** Запросы на бронирование одного мастера обрабатываются по одному (`singletonKey=master_id` или очередь per-master). Снимает конкуренцию ещё до БД. Полезно для будущего публичного бронирования (v2), где параллельных запросов много. В v1 (мастер сам ведёт календарь) конкуренция низкая — слой опционален, но заложен.
2. **Транзакция с проверкой пересечения.** В одной транзакции: `SELECT` пересекающихся активных слотов (`tstzrange && tstzrange`) → если есть, 409; иначе `INSERT`. При желании — `SELECT ... FOR UPDATE` по строке мастера (advisory lock `pg_advisory_xact_lock(master_id)`), чтобы исключить TOCTOU.
3. **`EXCLUSION` constraint (§5.4) — последняя линия.** Даже если слои 1–2 обойдены (гонка, баг), БД физически не даст вставить пересекающийся активный слот. Приложение ловит ошибку нарушения constraint и возвращает 409 `slot_overlap`.

Гарантия корректности обеспечивается слоем 3; слои 1–2 дают удобный UX (понятная ошибка вместо исключения БД) и масштабируемость на v2.

Перенос слота (`PATCH`) проверяется так же; собственная строка исключается из проверки пересечений.

---

## 8. Движок каскада уведомлений — полный контракт

Ядро системы. Отвечает за: материализацию ступеней по расписанию, своевременную отправку, эскалацию при «нет ответа», fallback мастеру, идемпотентность и устойчивость к гонкам, детальное логирование.

### 8.1 Компоненты
- **Планировщик ступеней** — при создании/переносе слота материализует строки `core.notification` (по одной на включённую `cascade_step`) с вычисленным `scheduled_at`.
- **Cron-тик (pg-boss `schedule`)** — раз в минуту ставит служебную задачу `cascade.tick`.
- **Воркер `cascade.tick`** — выбирает «созревшие» ступени (`status='pending' AND scheduled_at <= now()`), атомарно захватывает и ставит задачи отправки `cascade.dispatch` (одна на ступень).
- **Воркер `cascade.dispatch`** — отправляет конкретную ступень через `Channel`-абстракцию, пишет `logs.message_log`, обновляет статус ступени, при «нет ответа» планирует эскалацию/fallback.

Разделение tick→dispatch: tick дёшев и идемпотентен (только выборка+постановка), dispatch несёт реальную работу с retry/dead-letter.

### 8.2 Жизненный цикл и тайминги
При создании слота на `starts_at` для мастера с шагами `[telegram@offset=1440,gap=240], [email@…]` и `fallback_offset=120`:

- Ступень N планируется на `scheduled_at`. Первая клиентская ступень: `starts_at − offset_minutes` (за 24ч).
- Эскалация «нет ответа → следующий канал через gap»: ступень N+1 активируется не раньше, чем `время_отправки_N + gap_minutes_N`, и только если `client_response='none'`. То есть фактический `scheduled_at` следующей ступени = `max(starts_at − offset_{N+1}, отправлено_N + gap_N)`. На практике для дефолтов: TG за 24ч → нет ответа 4ч → Email; затем за 2ч до визита fallback мастеру.
- **Fallback мастеру** планируется на `starts_at − fallback_offset_minutes` и срабатывает только если `client_response='none'` к этому моменту.
- Любой `client_response IN (confirmed,cancelled)` → все ещё не отправленные ступени слота переводятся в `skipped` (каскад останавливается).

Тайминги берутся из `cascade_step`/`cascade_settings` мастера. Все вычисления времени — в UTC (`timestamptz`), отображение — в таймзоне мастера/клиента.

### 8.3 Статусы ступени (`core.notification.status`)
Enum расширяется по сравнению с каркасом: добавляется `processing`.

Полный состав: `pending|processing|sent|failed|cancelled|skipped`.
- `pending` — запланирована, ждёт `scheduled_at`.
- `processing` — захвачена tick-воркером, задача `cascade.dispatch` поставлена; переходное состояние до завершения отправки. Ступень в этом состоянии пропускается повторными tick-ами и не может быть захвачена дважды.
- `sent` — успешно отправлена в канал (есть подтверждение постановки/доставки провайдером).
- `failed` — исчерпаны ретраи канала (ушла в dead-letter); движок может (по настройке) эскалировать на следующий канал досрочно.
- `cancelled` — слот отменён/перенесён → ступень аннулирована.
- `skipped` — стала неактуальной (клиент уже ответил, или канал клиента недоступен — нет chat_id/email, или ступень мастера-fallback не нужна).

Жизненный цикл: `pending → processing → sent|failed|skipped`. Прямые переходы `pending → cancelled|skipped` возможны при отмене слота/перепланировании.

Миграция: `ALTER TYPE core.notification_status ADD VALUE 'processing' BEFORE 'sent';`

### 8.4 Идемпотентность и защита от гонок
Несколько источников дублей: повторный cron-тик, повторный запуск воркера, ретрай pg-boss, несколько инстансов backend. Меры:

1. **Атомарный захват ступени с переходом в `processing`.** Tick выбирает и захватывает строки одним запросом:
   ```sql
   UPDATE core.notification
      SET status = 'processing', attempts = attempts + 1, updated_at = now()
    WHERE id IN (
      SELECT id FROM core.notification
       WHERE status = 'pending' AND scheduled_at <= now()
       ORDER BY scheduled_at
       FOR UPDATE SKIP LOCKED
       LIMIT :batch
    )
   RETURNING id;
   ```
   `FOR UPDATE SKIP LOCKED` исключает конкурентный захват. После коммита строка в `processing` — следующий tick её не тронет (WHERE `status='pending'`).
2. **`singletonKey` в pg-boss.** Задача `cascade.dispatch` ставится с `singletonKey = notification.id` → дубликат задачи на ту же ступень не создаётся даже при параллельном тике.
3. **Проверка инварианта в dispatch.** Перед отправкой воркер повторно читает ступень и слот в транзакции: если `status != 'processing'`, или `slot.status` неактивен, или `client_response != 'none'` (для клиентских ступеней) — ступень переводится в `skipped`, отправка не выполняется.
4. **Финальный перевод статуса — CAS:** `UPDATE … SET status='sent' WHERE id=:id AND status='processing'`. Если 0 строк — кто-то опередил, выходим без повторной отправки.
5. **Идемпотентность крон-тика.** Повторный тик не найдёт `pending`-созревших (уже в `processing`) — никаких побочных эффектов.
6. **Дедупликация на уровне лога.** `logs.message_log` фиксирует фактические попытки; уникальность отправки гарантируется захватом через `processing`-состояние, а не логом (лог — append-only журнал).

### 8.5 Ретраи и сбои
- Транзиентные ошибки канала (сеть, 5xx провайдера) → pg-boss `retryLimit` + `retryDelay` (экспоненциальный backoff) на очереди `cascade.dispatch`.
- Исчерпание ретраев → задача в **dead-letter queue** (`cascade.dispatch.dlq`); ступень → `failed`; алерт в мониторинг. По политике мастера движок может эскалировать на следующий канал немедленно.
- Перманентные ошибки (нет email/chat_id, невалидный адрес) → не ретраим, ступень `skipped`/`failed` с причиной в `message_log.error`.

### 8.6 Детальное логирование (logs.message_log)
Каждая попытка отправки пишет строку: `notification_id`, `slot_id` (денормализован), `channel`, `recipient`, `status` (`queued→sent→delivered|failed|bounced`), `provider_message_id`, `error`, `payload` (снимок сообщения), `created_at`. Это и журнал каскада, и источник аналитики §6.6/§11. Схема `logs` отделена от `core` по ТЗ (отдельное хранилище логов; в будущем может уехать в отдельную БД/партиционирование по `created_at`).

### 8.7 Часовые пояса
Все `*_at` — `timestamptz` (UTC внутри). `scheduled_at` вычисляется от `starts_at` мастера. Отображение клиенту в его локали невозможно надёжно (нет TZ клиента в v1) — тексты сообщений показывают время в таймзоне мастера с явным указанием зоны. Крон-тик частый (1 мин), поэтому DST-сдвиги не приводят к пропуску/дублю (работаем по абсолютному UTC-моменту).

---

## 9. Абстракция каналов (Channel Provider)

Единый интерфейс, движок не знает реализаций:
```js
/**
 * @typedef {Object} OutboundMessage
 * @property {'telegram'|'email'|'sms'} channel
 * @property {string} recipient            // chat_id | email | phone
 * @property {string} subject?             // email
 * @property {string} body                 // текст
 * @property {Array<{action:'confirm'|'cancel', url?:string, callbackData?:string}>} actions
 * @property {object} meta                 // slotId, notificationId, masterId
 */
/**
 * @typedef {Object} DeliveryResult
 * @property {'sent'|'failed'} status
 * @property {string} providerMessageId?
 * @property {string} error?
 */
export class Channel {
  /** @returns {boolean} доступен ли канал для получателя (есть chat_id/email) */
  canDeliver(recipient) {}
  /** @param {OutboundMessage} msg @returns {Promise<DeliveryResult>} */
  async send(msg) {}
}
```
Реестр каналов по enum `core.channel`:
- `TelegramChannel` (grammY) — `send` шлёт сообщение с `InlineKeyboard` (Подтвердить/Отменить как `callbackData=confirm:<token>` / `cancel:<token>`).
- `EmailChannel` (nodemailer SMTP) — `send` рендерит письмо со ссылками `https://<домен>/r/<token>`.
- `SmsChannel` — **stub v2** (`canDeliver→false`, `send→throw 'not implemented'`); enum-значение `sms` и ENV `SMS_API_KEY` уже зарезервированы.

Конфигурация провайдеров — только из ENV (`config/env.js` уже читает `telegramBotToken`, `smtp.*`, `smsApiKey`). Добавить выбор email-провайдера через ENV при необходимости (sendmail/SMTP-relay) — абстракция позволяет подменить транспорт без изменения движка.

---

## 10. Telegram-бот (один общий)

- **Один бот сервиса** (`TELEGRAM_BOT_TOKEN` из ENV), общий на всех мастеров (D1).
- **Привязка клиента (deep-link, D2):** мастер генерирует `t.me/<bot>?start=<code>` (§5.5). Клиент жмёт Start → бот в обработчике `start` читает `ctx.match` (payload=code) → находит `telegram_link_token` → пишет `client.telegram_chat_id`, помечает `linked`. Идемпотентно.
- **Кнопки Подтвердить/Отменить (C2):** напоминание шлётся с `InlineKeyboard`; нажатие → `bot.callbackQuery(/^(confirm|cancel):/, …)` (RegExp, не строковый glob) → применяет к слоту `client_response`, отвечает `answerCallbackQuery`, останавливает каскад. Callback-данные содержат токен/slotId; проверяется принадлежность chat_id клиенту слота (защита от чужих нажатий).
- **Режим работы:** webhook на проде (`POST /api/telegram/webhook` + secret-token header), long-polling в dev. Выбор через ENV.
- **Авто-вывод исхода (C3):** подтверждение клиента → `slot.status=confirmed`. Финальный исход `completed/no_show` ставит мастер вручную; авто-правило: если визит прошёл (`now > ends_at`) и был `confirmed` без ручного исхода — можно по cron помечать `completed` (настраиваемо; по умолчанию оставляем мастеру, чтобы не искажать аналитику). Решение фиксируется с владельцем сервиса — в v1 безопасный дефолт: только ручной перевод в `completed/no_show`, подтверждение влияет лишь на `confirmed`.

---

## 11. Аналитика

Источники: `core.slot` (исходы) + `logs.message_log` (отправки).
- Сводка пришёл/не пришёл: агрегаты по `slot.status` (`completed` vs `no_show`) за период.
- Лог отправленных сообщений: выборка из `logs.message_log` (канал, время, статус, получатель) с фильтрами/пагинацией.
- Простой график: временной ряд записей/исходов по дням (`GET /api/analytics/timeseries`), рисуется на фронте (легковесная библиотека графиков).
Тяжёлых витрин на старте не нужно — агрегаты считаются запросами с индексами (`slot(master_id, starts_at)`, `message_log(created_at)`). При росте — материализованные представления (задел).

---

## 12. Compliance 152-ФЗ в архитектуре

Архитектурные гарантии (текст правовых документов — отдельная задача):
- **Хранение ПД в РФ.** Прод-хостинг и БД — в РФ. Заложено в требования к деплою; внешние провайдеры (email/SMS) выбираются с серверами в РФ или по договору.
- **Учёт согласий** — таблица `core.consent` (§5.8): типизированные FK на мастера или клиента (не polymorphic), purpose, версия документа, когда, источник, IP. Мастер — при регистрации; клиент — основание вносит мастер + возможность отзыва.
- **Минимизация ПД.** Храним необходимый минимум (имя, контакты для напоминаний). `message_log.payload` — снимок сообщения; не дублировать туда лишние ПД (в payload только service name + время визита, без phone/адреса клиента).
- **Право на удаление/отзыв.** `DELETE /api/clients/:id`: удаление выполняется явным порядком `DELETE` внутри одной транзакции (не смена статуса — это именно стирание ПД). Порядок снизу вверх по FK, т.к. `slot.client_id` имеет `ON DELETE RESTRICT`:
  1. `DELETE FROM core.slot_action_token` по слотам клиента и `DELETE FROM core.notification` по слотам клиента (строки ступеней, привязанные к слоту, — удаляются физически, а не переводятся в `cancelled`: цель erasure — стереть, а не остановить каскад);
  2. `DELETE FROM core.telegram_link_token WHERE client_id=:id`;
  3. `DELETE FROM core.slot WHERE client_id=:id` (теперь RESTRICT-FK не держит — зависимые строки уже удалены);
  4. `DELETE FROM core.consent WHERE client_id=:id`;
  5. `DELETE FROM core.client WHERE id=:id`.

  «Каскадность» здесь означает охват всех данных клиента явными DELETE, а не FK `ON DELETE CASCADE`. `logs.message_log` (схема `logs`, не связана FK с `core`) — обезличивается (зачистка `recipient`/`payload`, сохранение факта отправки для отчётности) либо удаляется по политике хранения. Примечание: остановка ещё не отправленных ступень (`pending→cancelled`) — это отдельный сценарий отмены слота (§6.3 `cancel`/`cascadeService.cancelForSlot`), не erasure. Отзыв согласия → `consent.withdrawn_at` + остановка коммуникаций.
- **Политика хранения логов.** `logs.message_log` — ретенция (напр. N месяцев) с авто-очисткой по cron (партиционирование по `created_at` — задел).
- **Транспорт и хранение.** TLS на периметре; пароли — Argon2id; токены (reset/verify/email-action) — хранятся как хэш; секреты — только ENV.
- **Доступ к ПД** изолирован per-master на уровне БД (составные FK, фильтрация по `master_id` во всех запросах).
- **Telegram как внешний обработчик ПД.** Telegram не hosted в РФ — при использовании Telegram-канала ПД клиента (имя, текст напоминания) передаётся за рубеж. Архитектурные меры: (1) согласие клиента на Telegram-канал фиксируется в `core.consent` с `purpose='telegram_channel'` — отдельно от общего `pd_processing`; (2) payload сообщений минимизирован (только имя мастера + время визита, без телефона/адреса); (3) канал активируется только после успешной привязки (`telegram_link_token.status='linked'`) — не используется «по умолчанию» без явного согласия; (4) при отзыве согласия на Telegram-канал ступень каскада переводится в `skipped`, `client.telegram_chat_id` зануляется. Правовое основание (ч.3 ст.12 ФЗ-152 или согласие) уточняется отдельно.

---

## 13. Точки расширения v2 (заложить, не реализовывать)

### 13.1 SMS-канал
- enum `core.channel` уже содержит `sms`; ENV `SMS_API_KEY` зарезервирован; `SmsChannel` — stub в реестре каналов; `cascade_step` поддерживает `channel='sms'` (в v1 не создаётся). Включение v2 = реализация `SmsChannel.send` + разрешение ступени в UI.

### 13.2 Альтернативные окна при отказе
- При `client_response='cancelled'` v2 предлагает свободные окна. Задел: статусная модель слота уже отделяет `cancelled`; нужен будущий модуль `availability` (свободные интервалы мастера) + публичный календарь. Точка интеграции — обработчик отмены (в боте/по ссылке) вызовет `availabilityService.suggest(masterId, around)`. В v1 — только остановка каскада.

### 13.3 Мультимастер / салон

**Что заложено в v1:** `core.master.salon_id uuid NULL` уже в схеме (задел: в v2 станет FK на `core.salon`). Колонка `is_owner` из каркаса **удаляется** (см. §5.1, решение по M1): владение в v2 — исключительно `core.master_role.role='owner'`, чтобы не было второго источника правды. Все данные v1 жёстко привязаны к `master_id` — это задаёт tenant-boundary. При переходе к мультимастеру нельзя просто «добавить контур salon_id без переписывания» — нужна миграция изоляции. Точный план ниже.

**Схема v2 (placeholder, не реализовывать):**
```
core.salon:
  id           uuid pk default gen_random_uuid()
  name         text not null
  timezone     text not null default 'Europe/Moscow'
  created_at, updated_at

core.master_role:  -- членство мастера в салоне + роль
  master_id    uuid not null references core.master(id) on delete cascade
  salon_id     uuid not null references core.salon(id) on delete cascade
  role         text not null  -- owner|master|admin
  pk (master_id, salon_id)
  index (salon_id)
```

**Путь миграции v1→v2:**
- Добавляем `core.salon` и `core.master_role`; для каждого `master` с `salon_id IS NULL` создаём «салон из одного» (auto-wrap) → `master_role(role=owner)`. Владелец определяется этой строкой `master_role`, а не колонкой `is_owner` (её уже нет — удалена в v1, см. §5.1).
- Там, где нужен общий календарь (мастера одного салона), запросы фильтруются по `salon_id` через JOIN с `master_role` вместо `master_id`.
- `client`, `procedure`, `slot`, `cascade_*` остаются per-`master_id`; общий вид строится на уровне слоя запросов, не физической схемы — переписывания связей нет.
- `master.salon_id` становится внешним ключом на `core.salon(id)` вместо nullable-заглушки.

### 13.4 Прочие заделы
- Публичное онлайн-бронирование (использует слой сериализации §7.1, уже заложенный).
- Партиционирование `logs.message_log` по времени; вынос `logs` в отдельную БД.
- Материализованные витрины аналитики.

---

## 14. Конфигурация и секреты (ENV)

Все секреты — только из окружения, ничего в коде/гите. Существующий `.env.example`/`config/env.js` расширяются:

| Переменная | Назначение | Обяз. v1 |
|---|---|---|
| `DATABASE_URL` | БД `ne_zabyl` | да |
| `PORT`, `HOST` | backend (8000, 0.0.0.0) | да |
| `NODE_ENV` | окружение | да |
| `APP_BASE_URL` | публичный URL для ссылок (email-токены, deep-link, webhook) | да |
| `SESSION_SECRET` | подпись/секрет сессий и токенов (HMAC) | да |
| `CORS_ORIGIN` | разрешённые origin фронта | да |
| `TELEGRAM_BOT_TOKEN` | токен общего бота | для TG-канала |
| `TELEGRAM_WEBHOOK_SECRET` | secret-token заголовка webhook | прод |
| `SMTP_HOST/PORT/USER/PASSWORD/FROM` | email-провайдер | для email-канала |
| `SMS_API_KEY` | SMS-провайдер | нет (v2-задел) |
| `LOG_RETENTION_DAYS` | ретенция `message_log` (152-ФЗ) | рекоменд. |
| `FRONTEND_PORT`, `VITE_API_BASE_URL` | фронт | да |

Конфиг валидируется на старте (как уже сделано в `config/env.js`): отсутствие обязательной переменной → падение с понятной ошибкой. Каналы без конфига деградируют gracefully (канал недоступен → ступень `skipped`, не падение сервиса) — это позволяет запускать сервис до того, как будут выданы токен бота и доступы SMTP.

---

## 15. Операционные аспекты

- **Запуск:** backend применяет миграции (`npm run migrate`) и стартует HTTP + регистрирует pg-boss (очереди, cron-schedule). Telegram в webhook-режиме регистрирует webhook на `APP_BASE_URL`.
- **Graceful shutdown:** дождаться завершения активных задач pg-boss, закрыть пул `pg`, снять бот.
- **Идемпотентность старта:** `pg-boss.schedule` обновляет существующее расписание (не плодит). Создание очередей — `createQueue` idempotent.
- **Мониторинг:** dead-letter очереди + счётчики `failed`-ступеней → алерт. `/health` уже отдаёт статус БД.
- **Бэкапы:** регулярный дамп `ne_zabyl` (включая `logs`); ретенция логов отдельной политикой.
- **Один или несколько инстансов backend** — безопасно: захват ступеней через `FOR UPDATE SKIP LOCKED` + `singletonKey` исключает дубли.

---

## 16. Зафиксированные решения и открытые вопросы

**Решения (приняты в рамках дизайна):**
1. Очередь и крон — `pg-boss` на PostgreSQL (без Redis).
2. Анти-double-booking — `EXCLUSION` constraint (`btree_gist`) как гарантия + транзакция + опц. сериализация очередью.
3. Аутентификация — серверные сессии (httpOnly cookie), Argon2id для паролей.
4. Конфигурация каскада — таблицы `cascade_settings` + `cascade_step` (drag-and-drop порядок, per-master тайминги); `cascade_settings.fallback_channel default='email'` (безопасный дефолт: привязка TG мастера не предусмотрена в v1; дефолт `telegram` бесполезен без этого флоу). Fallback-ступень не хранит получателя в `core.notification`; dispatch резолвит его из `core.master` в момент отправки.
5. Подтверждение: Telegram — `callbackQuery(/^(confirm|cancel):/)` (RegExp); Email — GET `/r/<token>` показывает страницу подтверждения, POST `/r/<token>/apply` применяет действие к слоту (CSRF-токен; мутация только через POST во избежание срабатывания по GET антивирусами).
5a. Колонка `core.master.is_owner` (создана каркасом как `NOT NULL DEFAULT true`) **удаляется** корректирующей миграцией `ALTER TABLE core.master DROP COLUMN is_owner` (§5.1, §13.3): в v2 владение — только `core.master_role.role='owner'`, чтобы не плодить второй расходящийся источник правды; в v1 колонка была мёртвой денорм. `salon_id uuid NULL` остаётся nullable-заделом.
6. Привязка Telegram — `telegram_link_token` (deep-link `?start=<code>`).
7. Логи каскада — отдельная схема `logs`, append-only, с ретенцией.
8. Идемпотентность каскада — добавлен статус `processing` в enum `core.notification_status`; tick атомарно переводит `pending→processing` через `FOR UPDATE SKIP LOCKED`, dispatch CAS-ит `processing→sent|failed|skipped`.
9. Согласия — `core.consent` с типизированными FK (`master_id|client_id`) и CHECK-ограничением вместо polymorphic `subject_type/subject_id`.
10. Telegram 152-ФЗ — отдельное согласие `purpose='telegram_channel'`, минимизация payload, активация только при явной привязке.

**Открытые вопросы владельцу сервиса (не блокируют старт разработки):**
1. Авто-перевод `confirmed → completed` после визита, или только вручную? (дизайн: по умолчанию вручную; §10).
2. Точная ретенция `logs.message_log` (дней) для 152-ФЗ.
3. Выбор email-провайдера с серверами в РФ (для согласования compliance) — пока абстракция SMTP.

---

## 17. Связь с задачами разработки

| Направление | Что берёт из этого документа |
|---|---|
| Кабинет и авторизация | §5.1, §6.1–6.2, §12 |
| Календарь, слоты, реестр услуг | §5.3–5.4, §5.7, §6.3–6.4, §7 |
| Движок каскада напоминаний | §5.2, §8, §9, §15 |
| Telegram-бот | §5.5, §9, §10 |
| Email-канал | §5.6, §9 |
| Аналитика | §8.6, §11 |
| Compliance 152-ФЗ | §5.8, §12 |

---

## 18. Ревью архитектуры

Независимый peer-ревью (architect-reviewer, 2026-06-15, раунд 3): находки раундов 1-2 закрыты корректно — M1 (is_owner удаляется корректирующей миграцией, владение v2 только через master_role), M2 (email confirm/cancel: GET-страница + POST с CSRF), L3 (erasure физическими DELETE в FK-корректном порядке), L4 (grammY callbackQuery через RegExp), L5 (дефолт offset email-ступени и ссылка на §8.2), L6 (fallback-получатель резолвится по offset_label), L7 (fallback_channel дефолт email), L8 (инвариант fallback_offset). Регрессий в ранее принятых решениях (EXCLUSION btree_gist, идемпотентность каскада, двойной FK procedure_id, pg-boss) нет. Документ одобрен, блокер снят — можно передавать дев-задачам эпика и на приёмку.
