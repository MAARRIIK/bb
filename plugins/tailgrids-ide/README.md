# TailGrids IDE

A BB workspace inspired by the layout of [TailGrids AI Chat](https://21st.dev/@tailgrids/templates/tailgrids-ai-chat), implemented with BB's public plugin SDK.

Projects, New thread and Search share one sidebar. Other navigation destinations remain available under Tools, including hidden items, status badges and Customize navigation. Project links and modified clicks use the host's existing navigation. The built-in thread list keeps its grouping, actions and virtualization.

The new-thread screen centers the existing composer between a welcome message and coding suggestions. Suggestions append editable text and focus the draft. They preserve existing text, mentions and uploaded attachments, and never submit automatically. Labels follow the interface language. The original model picker, file context, skills, queue, steer, stop and permission controls remain host-owned.

## Enable

```sh
bb plugin install /absolute/path/to/plugins/tailgrids-ide
bb theme set plugin:tailgrids-ide:workspace
bb settings ui set sidebar.navigationProvider tailgrids-ide/workspace
```

If another enabled plugin contributes a custom welcome section, disable that section in its settings to avoid duplicate greetings. For Codex Theme, this is `bb plugin config codex-theme set welcome false`.

Both theme and navigation can be selected in Settings → Appearance. Changing either uses the same configuration exposed by the SDK and CLI; the plugin adds no separate storage or server API.

## Validation

```sh
pnpm exec turbo run typecheck lint test build --filter=bb-plugin-tailgrids-ide
```

The theme supports light and dark mode with distinct surfaces and BB's semantic color and typography tokens. It keeps the host's compact home layout and sidebar drawer on phones. No new modal or composer implementation is introduced.

## Attribution

The purple brain mark follows the supplied reference, with the AiBrain01 glyph from Hugeicons (MIT) and stroke color `#8b91ff`. Desktop PNG and ICNS assets use the same mark on a neutral dark tile; regenerate them with `swift apps/desktop/scripts/generate-icons.swift` on macOS.

TailGrids AI Chat is the visual reference. This plugin is an independent implementation and contains no downloaded template source, proprietary assets or TailGrids branding. Its interface uses real BB project, thread and composer data.

Projects use BB’s shared thread list in By project mode. Expand a project to see its conversations, use its + button for a new conversation, and drag existing conversations between project groups. The navigation header does not duplicate the project list. The layout preference is available through `bb thread-list prefs set organizationMode project`.

Tools stays expanded when selecting a destination or opening navigation customization; collapse it explicitly through the Tools header. Project groups use compact folder rows with their existing expand and new-conversation controls.

## 21st component adaptation

The workspace adapts the layout of [Input Bar](https://21st.dev/@serafimcloud/components/input-bar), [Tool Call](https://21st.dev/@aadixc0de/components/tool-call), [Agent Activity](https://21st.dev/@starc007/components/agent-activity), [Command Menu with Global Search](https://21st.dev/@ephraimduncan/components/command-menu-04), [Tree View](https://21st.dev/@my/components/tree-view), and [Diff Viewer](https://21st.dev/@aadixc0de/components/diff-viewer). Input Bar and Tool Call source were inspected through 21st MCP; their standalone implementations and styles are not bundled. The other references were evaluated through catalog descriptions and previews.

The theme styles BB's real composer, attachment trays, command/search palette, expandable activity rows, timeline diffs, and the Files plugin's explorer. It keeps host behavior, keyboard handling, rich mentions, upload handling, permission prompts and diff rendering. It does not add accept/reject actions to historical patches. No 21st scripts, model connections or runtime requests are added. These are independent presentation changes using BB theme tokens, not six replacement data models.

The search entry has its own input-like surface, tool cards expose their disclosure arrow and retain readable text after completion, focus borders use a softer contrast step, and active tree rows use the same selection tone as navigation. Welcome headings and quick actions use flat colors and consistent spacing. The changes apply only while the TailGrids Workspace theme is selected, except for the plugin's own navigation and welcome styling.
