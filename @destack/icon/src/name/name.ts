import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { FILL_ICON_NAMES, ICON_NAMES } from "../core/catalog/name.ts";
import { APP_ICON_NAMES } from "../app/catalog/name.ts";

/** The directory of the icon sheets: the core icons, their filled versions and the app icons. */
const SHEETS = new URL("../sheet/", import.meta.url);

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

/** An icon: a core, filled or app icon by its name, or a package's own. */
export type IconName = schema.Infer<typeof NAME>;

/** An icon: a core, filled or app icon by its name, such as `fill/bell`, or a package's own. */
const NAME = schema.union([
    schema.enum([...ICON_NAMES, ...FILL_ICON_NAMES, ...APP_ICON_NAMES]),
    IconReference,
]);

/** An icon: a core, filled or app icon by its name, such as `fill/bell`, or a package's own. */
export const IconName = Object.assign(NAME, {
    /** Read the URL of a named icon's symbol: its sheet, by its name's prefix, and its id there. */
    url(icon: Exclude<IconName, IconReference>): URL {
        // read the sheet from a filled or app icon's prefix, else the core sheet
        const slash = icon.indexOf("/");
        const sheet = slash < 0 ? "core" : icon.slice(0, slash);
        const id = icon.slice(slash + 1);

        // NOTE #Robustness: Vite drops a directory URL's trailing slash, vitejs/vite#24352
        const directory = SHEETS.href.endsWith("/") ? SHEETS.href : `${SHEETS.href}/`;

        return new URL(`${sheet}.svg#${id}`, directory);
    },
});
