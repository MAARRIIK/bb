import {
  createContext,
  useContext,
  createElement,
  type ReactNode,
} from "react";
const Context = createContext<"en" | "ru">("en");
export function UsageLocale({
  language,
  children,
}: {
  language: "en" | "ru";
  children: ReactNode;
}) {
  return createElement(Context.Provider, { value: language }, children);
}
const ru: Record<string, string> = {
  "Usage limits": "Лимиты использования",
  "Your provider subscription usage.": "Использование подписки провайдера.",
  "Refresh quota": "Обновить квоту",
  "Usage source": "Источник лимитов",
  Source: "Источник",
  "Source: ": "Источник: ",
  "Measurement time not reported.": "Время измерения неизвестно.",
  "Last measurement (stale): ": "Последнее измерение (устарело): ",
  "Last measurement: ": "Последнее измерение: ",
  "5 hour": "5 часов",
  "7 day": "7 дней",
  "1 day": "1 день",
  "5H": "5 ч",
  "7D": "7 д",
  "1D": "1 д",
  "Usage limit": "Лимит использования",
  Unknown: "Неизвестно",
  "Remaining unknown": "Остаток неизвестен",
  "Reset time not reported.": "Время восстановления неизвестно.",
  "Account usage limit": "Общий лимит аккаунта",
  "Amount source: ": "Источник значения: ",
  "Measurement time unavailable.": "Время измерения недоступно.",
  "No usage limits observed yet.": "Данные об окнах пока не получены.",
  "Showing last update.": "Показаны последние данные.",
  fresh: "свежие данные",
  stale: "устаревшие данные",
  unknown: "неизвестно",
  unavailable: "недоступно",
  "reset-due": "время наступило, нужна проверка",
  "clock-skew": "расхождение часов",
  "Loading usage…": "Загрузка лимитов…",
  "Usage not provided.": "Данные о лимитах не предоставлены.",
  "No usage limits reported for this plan.":
    "Для этого плана лимиты не сообщаются.",
  "Not installed on this machine.": "Не установлен на этой машине.",
  "Shared by all models in this account": "Общий лимит всех моделей аккаунта",
  "This account is unavailable.": "Аккаунт недоступен.",
  "Refresh this account’s quota.": "Прочитать квоту этого аккаунта.",
  "This source does not support refreshing quota.":
    "Источник не поддерживает обновление квоты.",
  "Quota refresh availability is unknown.":
    "Возможность обновления квоты неизвестна.",
  "Choose an account to refresh quota.":
    "Выберите аккаунт для обновления квоты.",
  "Reloading usage data": "Обновление данных",
  "Choose an account to refresh quota": "Выберите аккаунт для обновления квоты",
  "Reload usage data": "Обновить данные",
  "No usage sources available.": "Нет доступных источников лимитов.",
  "Couldn’t load usage.": "Не удалось загрузить лимиты.",
  "Couldn’t refresh. Showing last update.":
    "Не удалось обновить. Показаны последние данные.",
  "Usage unavailable.": "Лимиты недоступны.",
  "No accounts report usage yet. Configure accounts in the source plugin’s settings.":
    "Нет данных аккаунтов. Настройте аккаунты в плагине источника.",
  "No providers report usage limits on this machine.":
    "Провайдеры не сообщают лимиты на этой машине.",
};
export function useUsageText() {
  const language = useContext(Context);
  return (value: string) =>
    language !== "ru"
      ? value
      : (ru[value] ??
        value
          .replace(/% used$/, "% использовано")
          .replace(/% remaining$/, "% осталось")
          .replace(/^Refresh quota for /, "Обновить квоту: ")
          .replace(/^Model family: /, "Семейство моделей: ")
          .replace(
            / is offline\. Showing last update\.$/,
            " недоступен. Показаны последние данные.",
          )
          .replace(
            / is offline\. Usage will refresh when it reconnects\.$/,
            " недоступен. Лимиты обновятся после подключения.",
          ));
}
