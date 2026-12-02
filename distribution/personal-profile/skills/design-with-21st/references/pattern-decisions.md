# Pattern decisions for product interfaces

These are working design heuristics and the user's project constraints, not
claims extracted from every indexed component.

## Hierarchy before decoration

Identify the screen's primary action and reading order. Give that action a
clear place, then group secondary controls by their job. Prefer one strong
hierarchy to several equally loud panels. An empty state should explain the
next action without becoming a marketing poster. Dense tools still need
separation between controls, content and supporting status.

## Geometry and contours

Choose spacing, row heights and radii from existing tokens. Give a shared edge
one owner; avoid a border, inset ring and nested outline tracing the same edge.
Check long text, scrollbars, alignment and the surface beneath a divider.
Fractional transforms and scaled containers can blur thin contours: inspect
at the product's normal zoom before darkening or thickening every border.
Distinguish large surfaces through restrained tonal steps and edges rather
than neon accents or heavy shadows. Verify contrast in the actual theme.

## Navigation

Group items by a real task or relationship (for example pinned versus recent
conversations), not arbitrary decoration. Make active state visible without
turning each row into a card. Put per-row secondary actions where they do not
compete with scanning. Preserve keyboard access, discoverability and a useful
compact state. A screenshot showing an icon does not prove its action works.

## Composer and chat

Keep the reading area stable and the composer easy to reach. Use one dominant
send/stop action. Avoid expanding tool/model/context controls into a permanent
large panel; use existing secondary affordances. Distinguish placeholder,
draft, streaming and error states. Preserve existing attachment and multiline
behavior when polishing the frame.

## Tables, logs and task feedback

Use aligned rows and relevant columns to support comparison. Keep long command
output from dominating the conversation; retain full details behind a clear
existing disclosure or viewer. A compact status summary is often sufficient.
Do not add an agent roster or coordinator explanation to communicate progress.
Do not invent data, completed actions or success states for a prettier mockup.

## Motion

Tie motion to an action or state change. Reuse current timing and easing
values. Prefer simple opacity/transform transitions where they solve the
problem, and preserve reduced-motion support. Check interruption and rapid
open/close behavior. Avoid persistent blur, particle/shader backgrounds,
permanent compositor promotion and looping decorations in an IDE work area.
For gesture or animation reconstruction, load one relevant motion reference
only when the task needs it; measure before reporting measured timing.

## Transfer and validation

Borrow the useful relationship and adapt its density, colors and geometry to
the product. Keep existing component behavior and accessibility. An elegant
marketing hero is not evidence that the same spacing helps a code editor.
Use real content and representative title lengths. Compare the same screen,
viewport and state before and after. For polish, keep the change local. For a
new direction, assess how the whole composition changes the user's first action,
reading order and access to secondary details.
