# Двадцать первое исследование desktop-карточек

2 декабря 2026 года открыты опубликованные демо и изучен код сборок. Ограничения проверки указаны для каждого примера; лицензии не проверялись.

## server-card · mohammadshehadeh

Состояние и ресурсы серверов. Сопоставляйте статус, конфигурацию и загрузку на одной карточке.

Демо https://cdn.21st.dev/hirael/server-card/default/bundle.1790325129776-112b087b-f1c6-430a-a655-0c1bf12302f2.html. Демо показывает Online, Degraded и Provisioning; у db-replica-03 CPU 94% и Disk 88%. Код задаёт полосам transition 300 мс, входу карточек 500 мс и motion-reduce animate-none; режим не проверен. [Карточка](https://21st.dev/@mohammadshehadeh/components/server-card).

## edge-cluster-status-card · pedro21062014

Состояние кластера. Соединяйте название, назначение, доступность и действие диагностики.

Демо https://cdn.21st.dev/pedro21062014/edge-cluster-status-card/default/bundle.1795393389131-bef3e674-68aa-481c-b6ff-9134cf1101e6.html. Демо показывает Edge API Cluster, Production v2.4.0, uptime 99.98% и Inspect. Код hover задаёт transition 300 мс и сдвиг вверх; клик и reduced motion не проверены. [Карточка](https://21st.dev/@pedro21062014/components/edge-cluster-status-card).

## illos-stats-card · navedux

Количество запросов по дням. Выбор периода должен обновлять ряд и подписи дней.

Демо https://cdn.21st.dev/navedux/illos-stats-card/default/bundle.1793692368667-b363da41-5b5f-4492-9bec-37d3d1156818.html. В демо клик Last 30 days сменил checked и список дней с 7 на 30. Код столбцов задаёт transition 300 мс cubic-bezier(0.23,1,0.32,1), motion-reduce transition-none; сам режим не проверен. [Карточка](https://21st.dev/@navedux/components/illos-stats-card).

## illos-status-card · navedux

Доступность сервисов и история инцидентов. Показывайте процент и точные состояния дней вместе.

Демо https://cdn.21st.dev/navedux/illos-status-card/default/bundle.1793692421801-f3c08301-2401-40da-9ce9-4e643c988344.html. В демо All systems operational, пять сервисов, выбор 30/90 дней и listbox дней с описаниями инцидентов. CSS отключает анимацию иллюстрации при reduced motion; переключение диапазона и режим отдельно не проверены. [Карточка](https://21st.dev/@navedux/components/illos-status-card).

## illos-feature-flag-card · navedux

Настройка feature flag по окружению. Сохраняйте видимыми окружение, состояние, охват и аудиторию.

Демо https://cdn.21st.dev/navedux/illos-feature-flag-card/default/bundle.1793692316283-d3bb4810-6da8-4d0b-9148-82bb0e367210.html. Демо показывает new-checkout в Production, On, rollout 50%, Beta users и Staff, Save disabled. CSS reduced motion отключает анимацию иллюстрации и отдельные переходы; изменение настроек и режим не проверены. [Карточка](https://21st.dev/@navedux/components/illos-feature-flag-card).

## illos-api-key-card · navedux

Обзор ключей API и их прав. Для каждого ключа показывайте маскированный идентификатор, права и время последнего использования.

Демо https://cdn.21st.dev/navedux/illos-api-key-card/default/bundle.1793692151542-4b68e1eb-46e8-4e7e-80ea-5d47ffdc450f.html. Демо содержит Production server и CI pipeline с маскированными ключами и правами, Create key и Revoke. CSS отключает анимацию иллюстрации при reduced motion; действия и режим не проверялись. [Карточка](https://21st.dev/@navedux/components/illos-api-key-card).

