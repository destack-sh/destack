import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { ICON_NAMES } from "../core/catalog/name.ts";
import { APP_ICON_NAMES } from "../app/catalog/name.ts";

/** The name of a core icon, such as `book-open`. */
export const CoreIconName = schema.enum(ICON_NAMES);
/** The name of a core icon. */
export type CoreIconName = schema.Infer<typeof CoreIconName>;

/** An icon a package declares, by its package and its name there. */
export const IconReference = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name in its package, such as `priority-high`. */
    name: DeclarationName,
});
/** An icon a package declares, by its package and its name there. */
export type IconReference = schema.Infer<typeof IconReference>;

/** An icon: a core icon by its name, such as `book-open`, an app icon, or a package's own. */
export const IconName = schema.union([
    CoreIconName,
    schema.object({
        /** The app icon's name, such as `tasks`. */
        app: schema.enum(APP_ICON_NAMES),
    }),
    IconReference,
]);
/** An icon: a core icon by its name, an app icon, or a package's own. */
export type IconName = schema.Infer<typeof IconName>;
