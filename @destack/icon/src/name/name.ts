import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import type { ALIASES } from "../core/catalog/alias.ts";
import type { FILL_ICON_NAMES, ICON_NAMES, LOGO_NAMES } from "../core/catalog/name.ts";
import type { APP_ICON_NAMES, FILL_APP_ICON_NAMES } from "../app/catalog/name.ts";
import { UNFILLED } from "../sheet/unfilled.ts";

/** The shape of a drawn icon's name: a core or app name, filled after a `fill/` prefix. */
const NAME_PATTERN = /^(?:fill\/)?(?:app\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The shape of a logo's name. */
const LOGO_PATTERN = /^logo\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The prefix of a filled icon's name. */
const FILL_PREFIX = "fill/";

/** The prefixes of a name before its words: filled, of an app, or a logo. */
const PREFIXES = /^(?:fill\/)?(?:app\/|logo\/)?/u;

/** The start of the names drawn one way only: filled icons, logos and brands. */
const SINGLE = /^(?:fill\/|logo\/|brand-)/u;

/** The name of a core icon, such as `book-open`. */
export type CoreIconName = (typeof ICON_NAMES)[number];

/** The name of a brand's own logo, such as `logo/github`. */
export type LogoName = (typeof LOGO_NAMES)[number];

/** Another name of a core icon, such as `home` for `house`. */
export type IconAlias = keyof typeof ALIASES;

/** Another name of a filled core icon, such as `fill/home` for `fill/house`. */
type FillIconAlias = {
    [Alias in IconAlias]: `fill/${(typeof ALIASES)[Alias]}` extends (typeof FILL_ICON_NAMES)[number]
        ? `fill/${Alias}`
        : never;
}[IconAlias];

/** The name of a catalog icon: a core or app icon, its filled version, or a logo. */
export type CatalogIconName =
    | CoreIconName
    | IconAlias
    | (typeof FILL_ICON_NAMES)[number]
    | FillIconAlias
    | LogoName
    | (typeof APP_ICON_NAMES)[number]
    | (typeof FILL_APP_ICON_NAMES)[number];

/** A catalog icon's shape: a well-formed name or a logo. */
const CATALOG_SHAPE = schema
    .union([schema.string().regex(NAME_PATTERN), schema.string().regex(LOGO_PATTERN)])
    .meta({ id: "icon.catalog-name", title: "Icon" });

/** The name of a catalog icon, checked by its shape. */
export const CatalogIconName = Object.assign(
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- authors name catalog icons, data may name a newer catalog's
    CATALOG_SHAPE as schema.Schema<CatalogIconName>,
    {
        /** Write a name as words, such as `alarm clock`. */
        words(name: CatalogIconName): string {
            return name.replace(PREFIXES, "").replaceAll("-", " ");
        },
    },
);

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

/**
 * An icon's shape: a well-formed name, a package's own icon or a logo.
 *
 * Stored icons have this shape, so a new kind of name is an option of its own.
 */
const SHAPE = schema
    .union([
        schema.string().regex(NAME_PATTERN),
        IconReference,
        schema.string().regex(LOGO_PATTERN),
    ])
    .meta({ id: "icon.name", title: "Icon" });

/** The catalog icons without a filled version. */
const OUTLINED: ReadonlySet<string> = new Set(UNFILLED);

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

        /** Return a catalog icon's filled version, or undefined when the catalog draws none. */
        filled(name: IconName): CatalogIconName | undefined {
            // draw none for a package's own icon, or one drawn a single way
            if (typeof name !== "string" || SINGLE.test(name) || OUTLINED.has(name)) {
                return undefined;
            }

            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the generator lists every icon without a fill
            return `${FILL_PREFIX}${name}` as CatalogIconName;
        },
    },
);
