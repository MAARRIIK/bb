import {
  BUNDLED_PERSONAL_PROFILE_COLOR_MODE,
  BUNDLED_PERSONAL_PROFILE_VERSION,
} from "@bb/domain";

export function seedBundledPersonalProfileColorMode(storage: Storage): void {
  try {
    const key = "bb.personalProfile.client";
    const raw = storage.getItem(key);
    const previous: unknown = raw === null ? null : JSON.parse(raw);
    if (
      previous !== null &&
      typeof previous === "object" &&
      "version" in previous &&
      previous.version === BUNDLED_PERSONAL_PROFILE_VERSION
    )
      return;
    const current = storage.getItem("bb.theme");
    const preserved =
      previous !== null &&
      typeof previous === "object" &&
      (("preserved" in previous && previous.preserved === true) ||
        ("colorMode" in previous && current !== previous.colorMode));
    storage.setItem(
      `bb.personalProfile.client.backup.${BUNDLED_PERSONAL_PROFILE_VERSION}`,
      JSON.stringify({ theme: current }),
    );
    if (!preserved)
      storage.setItem("bb.theme", BUNDLED_PERSONAL_PROFILE_COLOR_MODE);
    storage.setItem(
      key,
      JSON.stringify({
        version: BUNDLED_PERSONAL_PROFILE_VERSION,
        colorMode: BUNDLED_PERSONAL_PROFILE_COLOR_MODE,
        preserved,
      }),
    );
  } catch {}
}
