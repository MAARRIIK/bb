# Redesign a screen around its job

Start with a small content inventory. For a cluster installer the operator needs
the target environment, node names, roles and addresses, network settings, and a
way to review the plan. Track the empty state, changed input and error recovery.
Keep real defaults, actions, and user-entered values throughout the proposal.
Treat grouping, navigation, visual language and the number of panels as design
decisions. Clearly identify any inferred product behavior in the handoff.

Try a different organizing principle before reusing the old dashboard shell.
For example, one direction can make the *relationship* between node groups
directly editable. A second can put the *sequence* of installation decisions
first and disclose networking at the appropriate step. Describe why each suits
a particular operator. Varying the accent or corner radius alone leaves the
workflow identical. A single chosen component can serve both workflows.

Use the same plausible input and viewport for the comparison. Render the
actual screen, inspect its reading order at normal size and complete the same
task in each proposal. Inspect the first empty state, a filled state, keyboard
focus and a narrow viewport. Verify animation in the browser. Label a concept
or a simulated operation accordingly. A successful interaction check says
nothing about whether the user likes the composition.

## Calibrate taste with small, specific decisions

Invite a choice between concrete properties. A useful note reads “On setup
screens I prefer editing nodes directly on the map. Keep that, but borrow the
master's type size.” Store the chosen property, the reason and its scope
after actual user feedback. Keep proposals marked unreviewed until then.
Reapply the observation on the next comparable screen and check whether it
still helps. A few comparisons across realistic screens establish more about
one user's priorities than a large list of unlabeled links.

## Sources to open when a particular decision calls for them

These are pointers to the supplied resources, with suggestions for using each
in product UI work. No installations or background services are required.

| Decision | Source | Useful application |
|---|---|---|
| How to evaluate the composition | [Impeccable](https://github.com/pbakaus/impeccable) | Critique hierarchy, decide what can be removed, then audit legibility and keyboard use. |
| How to break a default layout | [Taste Skill](https://github.com/leonxlnx/taste-skill) | Plan the visual direction and inspect a rendered screen at different sizes. Its company-site conventions need adaptation for operator tools. |
| How to compare whole-screen directions | [TypeUI Design Skills](https://www.typeui.sh/design-skills) | Browse visual systems and layout variations to name a specific direction worth testing. |
| How to turn an appealing reference into evidence | [MengTo Skills](https://github.com/mengto/skills) | Look for a relevant reference workflow or demo. Capture the composition and the particular interaction that motivated the choice. |
| How a form behaves during editing | [UI Skills](https://github.com/ibelick/ui-skills) and its [playbook](https://www.ui-skills.com/playbook) | Review field labels, inline errors and focus visibility. |
| How to keep screen states consistent | [Elaya AI Design Skills](https://github.com/elayadesign/ai-design-skills) | The Figma workflow documents component states and spacing variables that can also inform a coded prototype. |
| How to select and check a system for a product type | [UI UX Pro Max](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill) | Consult its patterns and UX guidance for hierarchy, density and recovery from errors. |
| How to orchestrate a complex transition | [GSAP Skills](https://github.com/greensock/gsap-skills) | Consult a relevant timeline or integration guide if the interaction requires coordinated motion. |
| Where to observe a real workspace | [AionUi](https://github.com/iOfficeAI/AionUi) | Inspect when the application reveals a preview, tabs or context. Check whether each panel helps the task at hand. |

Open only the relevant source. Verify the public preview and the upstream
license when importing a component. Keep the rest of the catalog on disk.
