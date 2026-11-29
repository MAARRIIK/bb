import { insertStoredAppearanceIfMissing, type DbConnection } from "@bb/db";
import { defaultFaviconColor } from "@bb/domain";

export function seedDefaultAppearance(db: DbConnection): void {
  insertStoredAppearanceIfMissing(db, {
    themeId: "plugin:tailgrids-ide:workspace",
    faviconColor: defaultFaviconColor,
    updatedAt: Date.now(),
  });
}
