# Изучение навигации 21st: двадцать восьмая выборка

2 декабря 2026 года: проверены действия в desktop-демо и опубликованные бандлы. Измерение диалога не выявило промежуточного движения; клавиатура и лицензии отдельно не проверены.

## breadcrumb-03

- URL: https://21st.dev/@felipemenezes098/components/breadcrumb-03
- Назначение: Путь к проекту
- Вывод: Текущая страница отличается от ссылок предыдущих уровней.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/felipemenezes098/breadcrumb-03/default/bundle.1784422330007-ce7e7440-2451-434e-ad85-a2bb3a85fc77.html: Projects получает фокус и ведёт на #; Acme Website отмечен disabled. Код скрывает разделители от вспомогательных технологий; анимация не установлена.
- Движение подтверждено измерением: нет

## flexnative-breadcrumb

- URL: https://21st.dev/@felipemenezes098/components/flexnative-breadcrumb
- Назначение: Путь документации
- Вывод: Последний уровень можно обозначать как текущую страницу, не предлагая повторный переход.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/larsen66/flexnative-breadcrumb/default/bundle.1780071770173.html: Documentation получает фокус, Breadcrumb отмечен disabled. Код задаёт aria-current page и aria-disabled; анимация не установлена.
- Движение подтверждено измерением: нет

## heroui-breadcrumbs

- URL: https://21st.dev/@hero_ui/components/heroui-breadcrumbs
- Назначение: Путь в каталоге товаров
- Вывод: Несколько коротких уровней отражают путь к товару.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/reapollo/heroui-breadcrumbs/default/bundle.1780254281824.html: Products получает фокус и ведёт на #. Код задаёт четыре Breadcrumbs.Item; анимация не установлена.
- Движение подтверждено измерением: нет

## breadcrumb-fold

- URL: https://21st.dev/@nikolas-sapa/components/breadcrumb-fold
- Назначение: Сворачиваемый длинный путь
- Вывод: Длинная иерархия может быть уплотнена, если скрытые уровни остаются доступными.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/nikolas-sapa/breadcrumb-fold/default/bundle.1790477658824-e46c24e7-5f6f-4b8f-9d51-fa13344bfcec.html: нажат Breadcrumb Fold, снимок подтверждает фокус, но не изменение пути. Код стрелки transform 420 мс cubic-bezier(.34,1.56,.64,1); живое движение не проверено.
- Движение подтверждено измерением: нет

## liquid-glass-breadcrumb

- URL: https://21st.dev/@obaidqatan/components/liquid-glass-breadcrumb
- Назначение: Путь с прозрачным оформлением
- Вывод: Контрастные подписи сохраняют иерархию при декоративной подложке.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/obaidqatan/liquid-glass-breadcrumb/default/bundle.1790395230101-b27f54dc-cdbf-4976-a680-dd90229b13fe.html: Products получает фокус и ведёт на #. Код ссылки использует transition-colors; длительность и контраст не проверены.
- Движение подтверждено измерением: нет

## motion-breadcrumb

- URL: https://21st.dev/@sidiora-labs/components/motion-breadcrumb
- Назначение: Путь со скрытыми уровнями
- Вывод: Именованная кнопка может раскрыть скрытые уровни в отдельном списке.
- Подтверждение и ограничения: Демо https://cdn.21st.dev/sidiora-labs/motion-breadcrumb/default/bundle.1792636785974-bd2e0a14-0227-4810-94f8-87dd7aca9ec0.html: Show hidden paths expanded и показывает dialog со ссылками Projects, Website, Design system. Измерение dialog: opacity 1 и transform none с 40 мс, промежуточного движения не выявлено. Код содержит состояние открытия; параметры движения не установлены.
- Движение подтверждено измерением: нет
