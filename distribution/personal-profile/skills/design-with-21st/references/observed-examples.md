# Small observed sample, not the whole catalog

The first three public component images below were inspected on 2026-12-01.
Their source and interactions were not tested; they are unrated by the user.
The later Interactive Hover Button entry has separate source, interaction and
preference evidence. Match each component to the current product task.

## Chat sidebar

Page: https://21st.dev/@aadixc0de/components/chat-sidebar

Actual component image:
https://cdn.21st.dev/user_3LlhXiSsBVSfcYPAE8bBARKA2mf/chat-sidebar/default/preview.1794939695320.webp

Observed: top-level create/search actions; pinned and date-based groups; a
soft filled active row rather than a border around every row; a single clear
sidebar/content divider. There is one page title and a stable composer area.
This supports grouping and active-state hierarchy as useful patterns. The
image uses a light theme; it does not override our IDE's accepted dark palette.
Rename, undo, rail collapse and live-status behavior are author claims from
the item description, not verified by the image.

## Prompt input

Page: https://21st.dev/@aadixc0de/components/prompt-input

Actual component image:
https://cdn.21st.dev/user_3LlhXiSsBVSfcYPAE8bBARKA2mf/prompt-input/default/preview.1794574581607.webp

Observed: attachments and their upload state are inside the composer boundary;
the draft has room above a compact bottom control row; the send action has a
clear visual priority; model selection and attachment controls stay secondary.
The sample shows a user message and readable assistant text above the field.
These are composition/priority observations. Pasting, dropping, send-to-stop
transitions, keyboard behavior and upload progress correctness were not tested.
Do not copy the light palette or introduce controls absent from our product.

## Logs table

Page:
https://21st.dev/@moumensoliman/components/interactive-logs-table-shadcnui

Actual component image:
https://cdn.21st.dev/larsen66/interactive-logs-table-shadcnui/demos/default/preview.1773289980850.png

Observed: rows align time, service, message, result and duration; horizontal
separators make scanning possible without a separate card for every entry;
severity has both a word and a color. There is one shared search/filter area.
Chevron affordances appear beside rows; disclosure/filter behavior is untested.
The pattern is useful when comparing operational events, but all its columns
and a standalone log panel would be excessive in a compact chat status.

## A preview-link counterexample

The `https://21st.dev/og/component/...` images inspected for Chat Sidebar and
Proximity Sidebar were share cards: logo, title, descriptive text and a
placeholder. They did not show the actual component. This is why a nonempty
`previewUrl` must not be interpreted as visual verification.

Other shortlist entries (rich prompt input, chat input, audit log table, task
progress card) are discovery candidates only. Their names do not establish
appearance, performance, accessibility or approval. Consult the current
catalog and inspect the chosen item before presenting a visual recommendation.

## Interactive Hover Button — user selected

Page: https://21st.dev/@dillionverma/components/interactive-hover-button

Upstream: https://magicui.design/docs/components/interactive-hover-button

Source inspected: Magic UI revision `1278d872938a718a27fd026da314f3c0f48d85e6`,
`apps/www/registry/magicui/interactive-hover-button.tsx`; MIT license checked.
The component was reused unchanged in a local installer-infra mockup. Its
button accepts labels, aria-label, className and event handlers through props.

Observed live: the small dot expands into the background fill; the initial
label moves and fades out while the label with an arrow enters. Hover reversal
and the reduced-motion override were checked in the local render. This is a
ready-made source component, not a CSS approximation or proof of a preferred
style for every button. The user explicitly selected this component and asked
that future UI work start with suitable ready-made sources. The complete
installer-infra mockup remains unrated. Do not copy its blue Kubernetes accent
into the IDE's accepted neutral theme.
