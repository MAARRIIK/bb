# Provider connections WEB R1 — preserved handoff, not integrated

This reviewed source patch is retained as a backup of branch `feat/provider-connections`, based on `34ab8944271302264a56c6bed95031ea65ba9e99`.

SHA-256: `8b06579ca47396373fb8d5f3fd64ca1ee26f59650e147ebce1bd5ee76f04c892`.

Scope:64changedfiles, separate WEB group for Claude/Kimi/Qwen/DeepSeek, independent CLI+WEB onboarding, manual native profile-bound sign-in. Auto password fill is disabled; credentials are not sent into shared DOM. Account-bound receipts and caller validation were added during review. It does not create inference while signing in. The original implementation report records review and synthetic checks; account login/access/quota was not verified.

The WEB code is NOT merged into this integration branch. This branch separately contains reviewed OpenRouter/OpenCode R2. Before integrating this patch, reconcile provider setup/picker/profile/inventory and preserve independent CLI+WEB behavior; do not replace the entire personal profile. Additional auth isolation requires a core-private capability. No live install, real account login, purchases or inference is authorized by this handoff.
