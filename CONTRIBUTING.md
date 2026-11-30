# Как мы работаем с кодом

## Ветки

| Ветка | Что это | Кто пишет |
|---|---|---|
| `main` | То, что стоит на сервере у клиентов. Только через pull request из `develop` или `hotfix/*`. Каждый выпуск помечается тегом `v…` | никто напрямую |
| `develop` | Рабочая ветка: сюда сливаются готовые задачи. Всегда проходит все тесты | через pull request |
| `feature/<что>` | Одна задача: `feature/spots`, `feature/tablet-sounds` | автор задачи |
| `fix/<что>` | Исправление ошибки, найденной в `develop` | автор |
| `hotfix/<что>` | Срочное исправление на сервере: от `main`, сливается в `main` и `develop` | автор |

Имена веток латиницей, через дефис, по сути задачи.

## Цикл задачи

1. От `develop`: `git switch develop && git pull && git switch -c feature/название`.
2. Коммиты небольшие, сообщение по-английски, первая строка до 70 символов: что сделано и зачем.
3. Тесты: `npm test` (нужен PostgreSQL с базой `kds_test`). Новая функция = новый тест, исправленная ошибка = тест, который её ловит.
4. `git push -u origin feature/название`, pull request в `develop` по шаблону. CI прогоняет тесты сам.
5. Слияние: squash или обычное, после зелёного CI. Ветка удаляется.

## Выпуск на сервер

1. Pull request `develop` → `main` с заголовком «Release 1.0.0-beta.N».
2. После слияния: `scripts/release.sh 1.0.0-beta.N` на своей машине. Скрипт поднимает версию в `package.json` и `CHANGELOG.md`, ставит тег `v1.0.0-beta.N` и пушит его.
3. Тег запускает `deploy.yml`: тесты → обновление сервера → проверка `/health`. Сервер берёт именно тег, а не ветку.
4. Приложения для планшета и ПК собираются отдельно: тег `apps-v1.0.1` или Actions → «apps» → Run workflow с номером версии.

## Срочное исправление на сервере

1. От `main`: `git switch -c hotfix/название main`.
2. Исправление плюс тест, pull request в `main`, тег `v…`, выпуск.
3. Тот же pull request или cherry-pick в `develop`, чтобы исправление не потерялось.

## Что проверяется перед слиянием

- Все тесты зелёные (`.github/workflows/test.yml`).
- Миграции только добавляют (`src/migrations/NNN_*.sql`), не меняют старые файлы.
- Секреты не в репозитории: `.env`, ключи, токены.
- В сообщениях коммитов и описаниях нет паролей и токенов клиентов.
- `CHANGELOG.md` дополнен, если изменение заметно пользователю.

## Защита веток (настроить один раз в GitHub)

Settings → Branches → Add rule:

- `main`: Require a pull request before merging, Require status checks to pass (`test`), Do not allow bypassing. Прямые пуши запрещены.
- `develop`: Require status checks to pass (`test`).

Default branch: `develop` (Settings → General → Default branch), чтобы pull request по умолчанию шли в неё.
