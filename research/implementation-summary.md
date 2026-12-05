# Общий отчёт интеграции — 2026-12-05

Локальная интеграция трёх результатов завершена в `feat/ide-design-and-agent-tooling`.
HEAD и main остались `34ab8944271302264a56c6bed95031ea65ba9e99`.
Коммитов, push, merge, релизов, новых агентов, провайдеров и смены модели не было.
Живой профиль и дизайн в родительском workspace не изменялись.

## Поведение

- `bb skill-portfolio audit <project-id> [--environment <id>] [--max-pairs <0..20000>]`
  и опубликованный RPC `audit` плагина `bb--skill-portfolio-audit` используют существующий
  SDK-каталог. Отчёт содержит пути, хеши метаданных, основания кандидатов и явное покрытие.
  Пределы: 1000 записей, 20000 пар, 200 возвращаемых кандидатов; это эвристика, а не
  доказательство дублирования. Автоматических изменений навыков нет.
- Добавлены `skill-portfolio-auditor`, `design-critic`, `design-feedback-collector`
  и bundled-справочник `skill-portfolio-cli`. Дизайн-навыки дополняют
  `design-with-21st` и используют существующие canvas comments/заметки.
- Codex сохраняет HTTP wham/usage основным источником. При его неавторизационной ошибке
  bounded JSONL reader может вернуть последний известный снимок с исходным observedAt,
  без прогнозирования или переноса истёкших reset. Поиск ограничен sessions/archived_sessions:
  32 файла, 256 KiB хвоста, 4 MiB всего, 4096 записей и 256 каталогов; symlink исключён.
  Аккаунты и quota pools не объединяются.
- Server-to-daemon dispatch атомарно сохраняет uncertain claim до RPC.
  Неопределённая отправка переживает рестарты и автоматически не повторяется.
  Подтверждение сохраняет accepted; доказанный отказ до работы — not-started.
  Explicit Retry создаёт новый request ID и continuation с проверкой предыдущего результата.
  Stop и безопасная stale_turn redelivery сохранены; поздние квитанции ограждены execution ID.

## Регистрации и исправления

Штатно обновлены builtin registry, bundled dependencies/lockfile и bb-official metadata.
Profile version/domain constant/inventory source snapshot синхронно равны `2026-12-05.1`.
В каталоге 263 записи: 205 без Hermes и 58 Hermes; 67 profile assets, 36 bundled skills.
Четыре добавления имеют releaseSha256, observedSha256=null и matchesLive=false.
Старые наблюдения и все существующие значения профиля, включая полный Custom instructions,
сохранены; upgrade-preservation проверена на временном профиле.

При интеграции исправлены непредварённый префиксом ID нового builtin, отсутствие marketplace
регистрации и RPC publication, устаревшие SDK-ссылки и два return-await, обнаруженных
type-aware lint. Межпакетный TS-импорт интеграционного теста заменён локальной boundary-схемой;
тест дополнен синтетическим primary host вместо обращения к живому daemon.

Изменено 70 файлов репозитория. Основные области: `plugins/skill-portfolio-audit/**`,
три новых `distribution/personal-profile/skills/**`, `plugins/provider-codex/src/usage-jsonl/**`,
Codex maintenance/usage-source, server host RPC/retry/restart, DB schema/data/migration 0174,
профильные package/catalog/inventory/version регистрации и регрессионные тесты.
Полный список с абсолютными путями и SHA-256:
[changed-files.json](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/changed-files.json).
Полный diff, включая untracked:
[full.diff](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/full.diff).

## Фактически выполненные проверки

Все shell-команды запускались с workdir
`/Users/kirillmarisov/.ai-ide/plugins/environment-personal-workspace/host-data/workspaces/thr_7ajygdhekk/bb-ide-design`.
Node 22.23.5, pnpm 9.15.0; активация:
[env.sh](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/env.sh).
Точные команды, exit codes и абсолютные пути логов:
[checks.json](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/checks.json).

| Проверка через штатный Turbo | Итог | Лог |
| --- | --- | --- |
| DB dispatch/migration/schema/query | 85/85 | [db-tests-verified.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/db-tests-verified.log) |
| restart/no-duplicate/stop lifecycle | 159/159 | [lifecycle-tests-verified.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/lifecycle-tests-verified.log) |
| Codex usage/JSONL | 64/64 | [codex-tests-final.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/codex-tests-final.log) |
| Portfolio unit/CLI/RPC/catalog/bundle + types/lint | 22/22, 12/12 tasks | [portfolio-verified.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/portfolio-verified.log) |
| Profile/privacy/preservation/marketplace/installed SDK+CLI | 45/45 | [profile-discovery-verified.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/profile-discovery-verified.log) |
| Existing provider retry | 36/36 | [retry-tests.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/retry-tests.log) |
| DB/server/domain/Codex types + type-aware lint | 14/14 tasks | [typecheck-lint-verified.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/typecheck-lint-verified.log) |
| Server types/lint после финальной правки теста | 7/7 tasks | [server-types-verified.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/server-types-verified.log) |
| Server/profile build | 7/7 tasks | [server-profile-build-final.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/server-profile-build-final.log) |
| Bundled plugin packaging | 84/84 tasks, 9 cached | [bundled-plugins-build.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/bundled-plugins-build.log) |
| Drizzle regeneration | No schema changes | [migration-generate-check.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/migration-generate-check.log) |

Итого 411 focused tests прошли. Тестовые задачи выполнялись, а не только запускались;
кэшированные upstream-задачи отмечены в логах.
Frozen install с `--ignore-scripts` завершился exit 0, reused 2348/downloaded 0:
[frozen-install.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/frozen-install.log).
Первоначальный lockfile-only запуск остановился на интерактивном вопросе и не засчитан;
offline попытка не нашла metadata; штатный последующий lockfile-only завершился успешно.
В итоговом lockfile только два importer additions, без обновления существующих пакетов.

`git diff --check` прошёл:
[diff-check.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/diff-check.log).
Формат 41 изменённого TS/JSON файла прошёл; generated Drizzle JSON исключён:
[format-check-final.log](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/format-check-final.log).
36 security_scan вызовов для изменённого кода/патчей не нашли опасных шаблонов:
[security-scans.json](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/security-scans.json).
Сканирование перед записью интеграторских изменений также выполнено.

Аудит упаковки подтвердил побайтное совпадение 1622 файлов профиля, новый plugin runtime
и marketplace entry. Существующие профиль/инвентарь семантически неизменны.
Generated snapshot добавляет только thread_run_dispatches, старые таблицы не изменены:
[final-audit.json](/Users/kirillmarisov/.ai-ide/thread-storage/thr_mb7ct52zfm/integration-evidence/final-audit.json).
MIT/Apache LICENSE, NOTICE и pinned commit provenance сохранены; MIT Codex license blob
совпадает с `67af20803199afa24c833ed75af25d5d9713459b`.
Harnessy не копировался; upstream пакеты целиком не переносились.

## Проверенные границы и ограничения

Полный diff проверен, включая новые файлы; большой generated snapshot сопоставлен со
всеми прежними таблицами структурно. Нового crawler, общего usage monitor, отдельной
feedback DB или параллельного retry engine нет. Dispatch receipt дополняет существующий
журнал намерений, поскольку unanswered requests удаляются при reconciliation.
Проверены bounds/privacy и restart/no-duplicate/stop; неисправленных дефектов в этом scope нет.

- Обычные Codex JSONL не гарантируют account_id. Анонимные записи не подставляются известному
  аккаунту: для таких стандартных логов production fallback сознательно недоступен.
  Переполнение discovery бюджета также возвращает отсутствие снимка. Глобально самый свежий
  файл за пределами бюджета не гарантируется.
- Kimi/Qwen/Antigravity/Gemini quota readers не реализованы этой работой; общий охват всех
  подписочных квот не заявляется. Живые endpoints, credentials и личные JSONL не проверялись.
- Exactly-once внутренних tool effects, provider retries и Account Pooler HTTP attempts
  не обеспечивается. Uncertain требует явного Retry/нового сообщения.
- Полный monorepo suite, Linux runtime, DMG/DEB и установка в живой профиль не проверялись.
  Frozen install выполнен без lifecycle scripts; готовность всех необязательных native
  dependencies/desktop CLI bins не заявляется. Основной SQLite проверен реальными тестами.
- Остались предупреждения о неполной Git history для marketplace dates, будущих Vite config
  правилах, SDK d.ts external child_process, отсутствующих outputs тестовых Turbo задач
  и отсутствующих до сборки desktop/script bins; итоговые проверки завершились exit 0.
- DeepSeek работа `thr_d7babypz8u` продолжается отдельно в `../bb-deepseek-session`;
  её изменения и неподтверждённые результаты в этот итог не включены. После сообщения
  об изменении общего native binary повторно выполнены DB 85/85 и lifecycle 159/159.
