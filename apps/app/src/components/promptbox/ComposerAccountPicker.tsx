import { Button } from "@bb/shared-ui/button";
import { OptionPicker } from "@/components/pickers/OptionPicker";
import { useResolvedInterfaceLanguage } from "@/lib/interface-language";
import type { useComposerAccountSelection } from "@/hooks/useComposerAccountSelection";

export function ComposerAccountPicker({
  account,
  disabled,
}: {
  account: ReturnType<typeof useComposerAccountSelection>;
  disabled: boolean;
}) {
  const ru = useResolvedInterfaceLanguage() === "ru";
  if (account.contextChanged)
    return (
      <Button
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={account.confirmContext}
      >
        {ru
          ? "Подтвердить новое окружение аккаунта"
          : "Confirm changed account workspace"}
      </Button>
    );
  if (!account.applicable) return null;
  const entries = (account.data?.entries ?? []).filter(
    (e) =>
      account.data?.providerId !== "codex" ||
      e.profileKind !== "registered" ||
      (e.removedAt === null && e.revokedAt === null && !e.requiresSignIn),
  );
  const options = [
    { value: "default", label: ru ? "По умолчанию" : "Default account" },
    {
      value: "current",
      label: ru ? "Текущий аккаунт машины" : "Current machine account",
    },
    ...entries.map((entry) => ({
      value: "binding:" + entry.accountRef,
      label:
        entry.displayName ??
        (ru ? "Аккаунт " : "Account ") + entry.accountRef.slice(-6),
      disabled:
        entry.revokedAt !== null ||
        entry.removedAt !== null ||
        entry.requiresSignIn === true,
      description:
        entry.revokedAt !== null
          ? ru
            ? "Доступ отозван"
            : "Revoked"
          : entry.removedAt !== null
            ? ru
              ? "Скрыт"
              : "Hidden"
            : entry.requiresSignIn
              ? ru
                ? "Требуется вход"
                : "Sign-in required"
              : undefined,
    })),
  ];
  if (!options.some((option) => option.value === account.value))
    options.push({
      value: account.value,
      label: ru ? "Недоступный аккаунт" : "Unavailable account",
    });
  return (
    <OptionPicker
      label={ru ? "Аккаунт" : "Account"}
      value={account.value}
      onChange={account.setValue}
      options={options}
      disabled={disabled || account.isLoading || !account.data}
    />
  );
}
