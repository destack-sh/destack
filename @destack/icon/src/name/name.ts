import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { FILL_ICON_NAMES, ICON_NAMES } from "../core/catalog/name.ts";
import { APP_ICON_NAMES, COLOR_ICON_NAMES } from "../app/catalog/name.ts";

/** The shape of a catalog icon's name: a core name, or another sheet's icon after its prefix. */
const NAME_PATTERN = /^(?:(?:fill|app|color)\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The name of a core icon, such as `book-open`. */
export type CoreIconName = (typeof ICON_NAMES)[number];

/** The name of a catalog icon: a core, filled, app or colour icon, such as `fill/bell`. */
export type CatalogIconName =
    | CoreIconName
    | (typeof FILL_ICON_NAMES)[number]
    | (typeof APP_ICON_NAMES)[number]
    | (typeof COLOR_ICON_NAMES)[number];

/** An icon a package declares, by its package and its name there. */
export const IconReference = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name in its package, such as `priority-high`. */
    name: DeclarationName,
});
/** An icon a package declares, by its package and its name there. */
export type IconReference = schema.Infer<typeof IconReference>;

/** An icon: a catalog icon by its name, such as `fill/bell`, or a package's own. */
export type IconName = CatalogIconName | IconReference;

/** An icon's shape: a well-formed catalog name or a package's own icon. */
const SHAPE = schema
    .union([schema.string().regex(NAME_PATTERN), IconReference])
    .meta({ id: "icon.name", title: "Icon" });

/** An icon, checked by its name's shape so its schema stays small as the catalog grows. */
export const IconName = Object.assign(
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- authors name catalog icons, data may name a newer catalog's
    SHAPE as schema.Schema<IconName>,
    {
        /** Report whether two names are of one icon, a package's own by its package and name. */
        isSame(one: IconName, other: IconName): boolean {
            return typeof one === "string" || typeof other === "string"
                ? one === other
                : one.package === other.package && one.name === other.name;
        },
    },
);
