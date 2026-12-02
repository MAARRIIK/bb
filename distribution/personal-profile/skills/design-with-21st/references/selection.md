# Bounded selection and evidence

## Search route

Use the installed `scripts/search.mjs` as the offline path. It reads a bundled
snapshot and prints only bounded matches. Start with semantic English keywords
from the site's names; translate the user's intent rather than copying a long
Russian sentence into keyword search. Examples:

- Thread navigation: `chat sidebar`, `navigation`, `tabs` in `components`.
- Message composition: `prompt input`, `chat input`, `composer` in `components`.
- Dense operational data: `audit log`, `logs table`, `data table` in `components`.
- Task feedback: `task progress`, `status`, `timeline` in `components`.
- Whole-screen structure: `chat`, `dashboard`, `editor` in `templates` or `apps`.
- Motion: a specific interaction in `video`, not a generic visual-effects search.
- Icons: `--section icons --collections`; these are family/category links.
  Prefer the icon family already used by the product.

Rank candidates by functional fit, appropriate information density, consistency
with the accepted product direction, useful states and integration cost.
Popularity can help discovery; it does not establish suitability. Search is
keyword matching, not an aesthetic or semantic-embedding model.

Run at most two initial searches, each `--limit 5`; inspect at most three
candidates. Broaden only when those fail for a concrete reason. Do not run a
whole-catalog sync or bulk enrichment just to answer an ordinary design task.
If the repository's `tools/21st-catalog` exists and metadata is insufficient,
its documented targeted enrichment is optional; the installed skill remains
usable without the repository, network access or that sync command.

## Evidence fields

Keep these dimensions separate:

- Discovery: a URL and URL-derived title; this says little about appearance.
- Metadata: a description/title read from the public item page.
- Visual: a real component screenshot or actual render was inspected.
- Interaction: behavior was exercised or a recording inspected. Static imagery
  does not verify keyboard access, animation timing, resize or performance.
- Preference: the user accepted/rejected the item or a particular property.

A share-card image with a logo, title and placeholder is metadata only. It is
not a screenshot of the component. Inspect the selected page for the actual
component image or render; if blocked, state what remains unverified. Keep
signed URLs and credentials out of saved notes, outputs and bundles. Do not
visit forbidden API/preview routes as a crawler or bypass an account gate.

## Snapshot limits

The snapshot comes from public sitemap URLs. Section counts overlap, notably
video/components. Some titles are derived from slugs. Most entries have not
been visually inspected. Icons do not expose an individual URL enumeration.
Legacy links may alias author links. Missing URLs can be retained as stale;
search excludes `retainedFromPrevious` entries by default. Check
`assets/manifest.json` for the actual snapshot date and coverage, not a fixed
claim of current website completeness.

For a local command failure, missing Node, network outage or unavailable
preview, use existing accepted project references and mark the gap. Do not
replace the result with a claim that every reference was studied.
