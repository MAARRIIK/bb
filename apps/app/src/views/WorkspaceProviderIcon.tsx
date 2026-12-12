import { useResolvedSidebarNavigation } from "@/components/sidebar/sidebarNavigationProvider";
import type { ComponentProps } from "react";
import { ProviderIcon } from "@/components/plugin/ProviderIcon";
import antigravity from "@/assets/providers/antigravity-native.png";
import openrouter from "@/assets/providers/openrouter-prototype.svg";
import claude from "@/assets/providers/claude-prototype.svg";
import deepseek from "@/assets/providers/deepseek-prototype.svg";
import codex from "@/assets/providers/codex-native.svg";

export function WorkspaceProviderIcon(
  props: ComponentProps<typeof ProviderIcon>,
) {
  const id = props.provider.id;
  if (id === "codex")
    return (
      <ProviderIcon
        {...props}
        provider={{
          ...props.provider,
          logoUrl: props.provider.logoUrl ?? codex,
        }}
      />
    );
  const referenceIcon =
    id === "claude-code" || id === "claude-web"
      ? claude
      : id === "deepseek-web"
        ? deepseek
        : undefined;
  if (referenceIcon)
    return (
      <img
        src={referenceIcon}
        className={props.className}
        alt={props["aria-label"] ?? ""}
        aria-hidden={props["aria-hidden"] ?? true}
        draggable={false}
      />
    );
  if (
    id === "acp-antigravity-acp" ||
    id.startsWith("acp-agy-isolated-") ||
    id === "openrouter"
  )
    return (
      <img
        src={id === "openrouter" ? openrouter : antigravity}
        className={props.className}
        alt={props["aria-label"] ?? ""}
        aria-hidden={props["aria-hidden"] ?? true}
        draggable={false}
      />
    );
  if (
    id === "acp-qwen-code" ||
    id.startsWith("acp-qwen-isolated-") ||
    id === "qwen-web"
  )
    return (
      <svg
        className={props.className}
        aria-hidden={props["aria-hidden"] ?? true}
        aria-label={props["aria-label"]}
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
      >
        <title>Qwen</title>
        <path
          d="M19.713 2.825h-5.907c0-.251-.066-.503-.196-.728L12.819.728A1.46 1.46 0 0 0 11.559 0h-1.58c-.52 0-1 .275-1.26.728l-2.42 4.19a1.45 1.45 0 0 0 0 1.453l.791 1.37c.26.448.74.727 1.26.727h11.36c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-.79-1.37a1.46 1.46 0 0 0-1.26-.728zM.195 9.905l2.951 5.115a1.46 1.46 0 0 0-.531.531l-.791 1.37a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h4.84c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451L5.086 7.083a1.46 1.46 0 0 0-1.26-.728h-1.58c-.52 0-1 .276-1.26.728l-.79 1.37a1.45 1.45 0 0 0 0 1.452m15.888 13.367 2.951-5.115c.217.125.469.196.728.196h1.582c.52 0 1-.275 1.26-.728l.79-1.37a1.45 1.45 0 0 0 0-1.451l-2.42-4.191a1.46 1.46 0 0 0-1.259-.728h-1.582c-.52 0-1 .276-1.259.728l-5.678 9.838a1.45 1.45 0 0 0 0 1.452l.79 1.37c.26.448.74.727 1.26.727h1.582c.52 0 1-.275 1.26-.728z"
          fill="#082dff"
        ></path>
      </svg>
    );
  if (
    id === "acp-kimi-code" ||
    id.startsWith("acp-kimi-isolated-") ||
    id === "kimi-web"
  )
    return (
      <svg
        className={props.className}
        aria-hidden={props["aria-hidden"] ?? true}
        aria-label={props["aria-label"]}
        viewBox="0 0 24 24"
        xmlns="http://www.w3.org/2000/svg"
      >
        <title>Kimi</title>
        <path
          d="M21.846 0a1.923 1.923 0 110 3.846H20.15a.226.226 0 01-.227-.226V1.923C19.923.861 20.784 0 21.846 0z"
          fill="#1783FF"
        ></path>
        <path
          d="M11.065 11.199l7.257-7.2c.137-.136.06-.41-.116-.41H14.3a.164.164 0 00-.117.051l-7.82 7.756c-.122.12-.302.013-.302-.179V3.82c0-.127-.083-.23-.185-.23H3.186c-.103 0-.186.103-.186.23V19.77c0 .128.083.23.186.23h2.69c.103 0 .186-.102.186-.23v-3.25c0-.069.025-.135.069-.178l2.424-2.406a.158.158 0 01.205-.023l6.484 4.772a7.677 7.677 0 003.453 1.283c.108.012.2-.095.2-.23v-3.06c0-.117-.07-.212-.164-.227a5.028 5.028 0 01-2.027-.807l-5.613-4.064c-.117-.078-.132-.279-.028-.381z"
          fill="currentColor"
        ></path>
      </svg>
    );
  return <ProviderIcon {...props} />;
}

export function WorkspaceAwareProviderIcon(
  props: ComponentProps<typeof ProviderIcon>,
) {
  const navigation = useResolvedSidebarNavigation();
  return navigation.kind === "plugin" &&
    navigation.slot.pluginId === "tailgrids-ide" ? (
    <WorkspaceProviderIcon {...props} />
  ) : (
    <ProviderIcon {...props} />
  );
}
