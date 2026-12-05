# Dockyard: two design approaches

Two interactive HTML mockups of a fictional DevOps release dashboard.

- A: `ui-ux-pro-max.html` follows the actual UI UX Pro Max design-system output: dense app shell, Minimalism & Swiss Style, navy surfaces, green accent, Fira Sans and Fira Code.
- B: `design-with-21st.html` follows the user's skill: inspected reference, product-specific composition, neutral surfaces, a current-release-first hierarchy, and an amber action accent.
- `index.html` displays both at the same 1440 × 1280 canvas size and supports switching to either individual mockup.
- `shared.js` provides the same fictional fixtures, search, status filter, service details, release dialog and log dialog for both variants.

Open `index.html` directly or serve this directory with `python3 -m http.server 8897 --bind 127.0.0.1`. Fonts are included locally. No build, package installation, API keys or external requests are required to view the mockups. All operations are demonstrations; no infrastructure is modified.

## Provenance

UI UX Pro Max source revision: `0cc7527f7ab6308c7049d548f4e12e4ab58c09bb`.

Actual generator invocation: `python3 scripts/search.py 'devops deployment dashboard dark' --design-system --density 8 -p Dockyard -f markdown`.

The recorded output is `uiux-design-system.md`.

Design with 21st entrypoint: the user's currently installed `~/.ai-ide/skills/design-with-21st/SKILL.md`.

Observed visual reference: https://21st.dev/@arunjdass/components/dashboard-sidebar . The actual preview was inspected. The component source requires an account; no gated component source was imported or copied. Variant B is original HTML using the reference as visual guidance, rather than a claim of installing that component.

Both implementations were made by the same agent. This compares two instructed approaches; it is not a blinded experiment or proof that a skill will always produce this result.

Fira fonts were downloaded from Google Fonts. License notices are in `assets/Fira-Code-OFL.txt` and `assets/Fira-Sans-OFL.txt`.
