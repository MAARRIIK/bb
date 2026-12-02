# Accepted direction for our IDE

These decisions come from the user's feedback in this project. They are
product-specific; a later explicit request can change them.

## Keep

- Use TailGrids AI Chat as a structural reference:
  https://21st.dev/@tailgrids/templates/tailgrids-ai-chat . The user selected
  it as the foundation. This is a reference choice, not proof that its current
  implementation or every interaction has been verified.
- Use the neutral dark-gray relationships of the user's Codex screenshot:
  distinguish workspace, sidebar, raised surfaces and active state. Preserve
  readable secondary text. Pure black surfaces that merge together were
  rejected; blue-tinted chrome was also rejected.
- Use clear single contours, consistent radii and compact alignment. Inspect
  existing `--canvas`, `--ink`, typography and component tokens before coding.
  The repository's rules for deriving colors and responsive drawers still
  apply. Do not introduce a parallel palette or typography system.
- Prioritize the conversation and composer. Keep technical detail available
  through existing contextual controls or disclosure, sized to its relevance.

## Avoid

The user rejected unnecessary permanent information, agent rosters and labels
explaining which agent is the coordinator. Do not reintroduce these because a
reference includes them. Do not turn every task or message into a large card.
Do not add large empty areas, decorative chrome, duplicate borders or details
that compete with reading and writing.

Earlier interest in a log viewer or task list is not blanket approval to add
new panels. Preserve current scope and check a specific improvement in its
actual screen. Do not revive previously cancelled overlay work as part of an
unrelated design task.

## What counts as evidence

The palette and density preferences above are explicit user feedback. They
are not derived from view counts, a ranking model or a claim that the full
21st library was reviewed. A new component remains a candidate until inspected
and a new style remains a proposal until accepted.
