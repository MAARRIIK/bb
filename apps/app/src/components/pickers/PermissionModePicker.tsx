import { useMemo } from "react";
import { Button } from "@bb/shared-ui/button";
import { useInterfaceTranslation } from "@/lib/interface-language";
import type { PermissionMode } from "@bb/domain";
import { LIST_HOVER_TRANSITION } from "@bb/shared-ui/motion";
import { cn } from "@bb/shared-ui/lib/utils";
import { OptionPicker, type PickerOption } from "./OptionPicker";

type PermissionModeOption = PickerOption<PermissionMode>;

function getPermissionModeCompactLabel(value: PermissionMode): string {
  switch (value) {
    case "full":
      return "Full";
    case "accept-edits":
      return "Edits";
    case "auto":
      return "Auto";
  }
}

function addPermissionModeCompactLabels(
  options: readonly PermissionModeOption[],
): PermissionModeOption[] {
  return options.map((option) => ({
    ...option,
    compactLabel:
      option.compactLabel ?? getPermissionModeCompactLabel(option.value),
  }));
}

export interface PermissionModePickerProps {
  value?: PermissionMode;
  options: readonly PickerOption<PermissionMode>[];
  onChange: (value: PermissionMode) => void;
  supported: boolean;
  className?: string;
  muted?: boolean;
  defaultOpen?: boolean;
  modal?: boolean;
  align?: "start" | "center" | "end";
  displayOverride?: {
    label: string;
    compactLabel?: string;
    description?: string;
    title?: string;
  };
  disabled?: boolean;
  showChevronWhenDisabled?: boolean;
  showWhenSingleOption?: boolean;
  iconOnly?: boolean;
}

export function PermissionModePicker({
  value,
  options,
  onChange,
  supported,
  className,
  muted = true,
  defaultOpen,
  modal,
  align = "end",
  displayOverride,
  disabled,
  showChevronWhenDisabled,
  showWhenSingleOption = false,
  iconOnly = false,
}: PermissionModePickerProps) {
  const { t } = useInterfaceTranslation();
  const compactOptions = useMemo(
    () => addPermissionModeCompactLabels(options),
    [options],
  );
  if (
    !supported ||
    value === undefined ||
    (!showWhenSingleOption && options.length <= 1)
  ) {
    return null;
  }
  const selected = compactOptions.find((option) => option.value === value);
  const selectedLabel = displayOverride?.label ?? selected?.label ?? value;
  const selectedDescription =
    displayOverride?.description ?? selected?.description;
  return (
    <OptionPicker
      label={t("Permission mode")}
      trigger={
        iconOnly ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("Permission mode") + ": " + selectedLabel}
            disabled={disabled || options.length <= 1}
          >
            <span title={selectedDescription}>
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="m12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6z" />
              </svg>
            </span>
          </Button>
        ) : undefined
      }
      value={value}
      options={compactOptions}
      onChange={onChange}
      className={cn(LIST_HOVER_TRANSITION, className)}
      caretClassName="text-subtle-foreground/75"
      contentClassName="max-w-72"
      muted={muted}
      defaultOpen={defaultOpen}
      modal={modal}
      align={align}
      displayOverride={displayOverride}
      disabled={disabled || options.length <= 1}
      showChevronWhenDisabled={showChevronWhenDisabled}
    />
  );
}
