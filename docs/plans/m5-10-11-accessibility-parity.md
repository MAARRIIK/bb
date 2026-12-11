# M5.10 / M5.11 — accessibility and parity verification

Verified on 2026-12-09 in the M4 integration checkout based on `fb47672cc08ee3b04351ba140434d12d6b5594c9`. Both tasks remain in progress. Evidence is stored in `$BB_THREAD_STORAGE/m5-10-11`.

## Shared UI behavior

Persistent overlays exclude hidden, inert, disabled fieldset, negative-tabindex and CSS-invisible candidates from keyboard traversal. Positive tabindex order is preserved. The existing reduced-motion preference sets drawer and backdrop transitions to zero duration.

The shared desktop Dialog defaults to nonmodal Radix behavior so the application root remains accessible, with Tab containment and return focus provided by the shared overlay stack. Explicit `modal={true}` retains the native modal behavior. Escape is handled once per keyboard event across the stack and Radix, allowing command-palette modes to consume Escape before closing. Existing custom close-autofocus handlers retain ownership.

Project creation from the project selector returns focus to its stable trigger. The lazy local-path dialog remembers its opener before opening and restores it after closing, unless focus has intentionally moved elsewhere.

Regenerate shared component registry items with `node packages/plugin-registry/scripts/build-registry.mjs`. Dialog and responsive-overlay changed. The same generator also synchronized pre-existing expandable-text and prompt-stack-disclosure registry drift against their unchanged shared sources.

## Executed verification

The final selected app regression passed 419 tests in 25 files. Server capability contracts passed 37 tests in three files; the registry test passed and verified all 112 generated items. Turbo typecheck, lint and type-aware lint passed eight tasks. The app build and six bundled plugin preparations passed.

Actual built-app Chromium checks exercised the keyboard-only project-selector → Add project error dialog → Escape flow, six Tab steps contained in the dialog, and focus returned to the project trigger. Compact 390×844 checks showed zero horizontal overflow, an accessible app root, reduced-motion transition 0s, and return focus to the model trigger. Supplemental checks covered viewport widths 320/640/1280, the native accessibility tree and pinch zoom scale 2. Pinch zoom does not establish desktop browser UI zoom or iOS Safari behavior.

The controlled QA app used temporary migrated SQLite data and synthetic provider responders. Browser sessions and the QA server were closed after verification.

## Parity provenance and remaining acceptance

The accepted prototype reference was recovered read-only from git by the four exact hashes in `design/assets/verification/final14/source-manifest.json`. The current prototype's four differing files were preserved. AST inventory of the recovered reference maps 137 named handlers, 166 literal button references and 16 form handlers to all 41 feature records, with no unmapped literal actions. Dynamic action factories are listed separately. UI/backend/SDK/CLI paths and their hashes are evidence of source mapping, not complete runtime conformance.

M5.10 still needs iOS Simulator Safari, desktop browser UI zoom, and full-screen happy/error checks after remaining M5 integration. This machine has Command Line Tools only; `xcrun simctl list devices available --json` returned exit 72.

M5.11 still needs M5.03–M5.09 integration and full scenario acceptance. Public graph execution remains disabled; the observed Agent Graph does not implement the planned executable graph editor. The IDE settings-proposal helper and complete graph activity experience are open. Windows native auth remains unverified because Windows is unavailable. Limits and WEB are explicitly assigned to M6/MW tasks.

No installed IDE update, personal account sign-in/logout, live vendor inference or installer acceptance is claimed. The first installed IDE demonstration remains M5.12.
