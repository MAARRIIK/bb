# OpenRouter

Standalone agent provider `openrouter`, using BB's shared Pi runtime engine.
Its picker, model IDs, icon, settings, session storage and credential binding
belong to OpenRouter. No extra inference adapter or credential hub is created.

See [setup and CLI/SDK usage](skills/openrouter-provider/SKILL.md). The settings
page supports English and Russian. Saving and catalog refresh never send an
inference request. Authentication, quota and paid access remain unverified
until the user explicitly authorizes a real prompt.
