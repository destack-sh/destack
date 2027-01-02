import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import type { ALIASES } from "../core/catalog/alias.ts";
import { FLAG_NAMES } from "../flag/catalog/name.ts";
import type { FILL_ICON_NAMES, ICON_NAMES, LOGO_NAMES } from "../core/catalog/name.ts";
import { MIRRORED_NAMES } from "../sheet/mirrored.ts";
import { UNFILLED } from "../sheet/unfilled.ts";

/**
 * The shape of a drawn icon's name: words, filled after a `fill/` prefix.
 *
 * Stored names outlive the catalog, so the shape accepts the names of the `app/` icons it once had.
 */
const NAME_PATTERN = /^(?:fill\/)?(?:app\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The shape of a logo's name. */
const LOGO_PATTERN = /^logo\/[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The shape of a flag's name: a country, a union, or a nation of a country. */
const FLAG_PATTERN = /^flag\/[a-z]{2}(?:-[a-z]{3})?$/u;

/** The prefix of a filled icon's name. */
const FILL_PREFIX = "fill/";

/** The prefix of a flag's name. */
const FLAG_PREFIX = "flag/";

/** The prefixes of a name before its words: filled, of an app, a logo or a flag. */
const PREFIXES = /^(?:fill\/)?(?:app\/|logo\/|flag\/)?/u;

/** The start of the names drawn one way only: filled icons, logos, flags and brands. */
const SINGLE = /^(?:fill\/|logo\/|flag\/|brand-)/u;

/** The name of a core icon, such as `book-open`. */
export type CoreIconName = (typeof ICON_NAMES)[number];

/** The name of a brand's own logo, such as `logo/github`. */
export type LogoName = (typeof LOGO_NAMES)[number];

/** The name of a flag, such as `flag/ch`. */
export type FlagName = (typeof FLAG_NAMES)[number];

/** The names of the flags. */
const FLAGS: ReadonlySet<string> = new Set(FLAG_NAMES);

/** The countries that the platform does not name in English, or shortens, by code. */
const COUNTRIES: ReadonlyMap<string, string> = new Map([
    ["gs", "South Georgia and the South Sandwich Islands"],
    ["gb-eng", "England"],
    ["gb-sct", "Scotland"],
    ["gb-wls", "Wales"],
]);

/** The English names of the other countries by code. */
const REGIONS = new Intl.DisplayNames("en", { type: "region" });

/** The name of a flag, checked by its shape. */
export const FlagName = Object.assign(
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- data may name a newer catalog's flag
    schema.string().regex(FLAG_PATTERN) as schema.Schema<FlagName>,
    {
        /** Find the flag of an ISO 3166 code in any case, `globe` for a code without one. */
        of(code: string): FlagName | "globe" {
            const name = `${FLAG_PREFIX}${code.toLowerCase()}`;

            return isFlag(name) ? name : "globe";
        },

        /** Write the country of a flag in English, such as `Switzerland`. */
        country(name: FlagName): string {
            const code = name.slice(FLAG_PREFIX.length);

            return COUNTRIES.get(code) ?? REGIONS.of(code.toUpperCase()) ?? code;
        },
    },
);

/** Another name of a core icon, such as `home` for `house`. */
export type IconAlias = keyof typeof ALIASES;

/** Another name of a filled core icon, such as `fill/home` for `fill/house`. */
type FillIconAlias = {
    [Alias in IconAlias]: `fill/${(typeof ALIASES)[Alias]}` extends (typeof FILL_ICON_NAMES)[number]
        ? `fill/${Alias}`
        : never;
}[IconAlias];

/** The name of a catalog icon: a core icon, its filled version, a logo or a flag. */
export type CatalogIconName =
    | CoreIconName
    | IconAlias
    | (typeof FILL_ICON_NAMES)[number]
    | FillIconAlias
    | LogoName
    | FlagName;

/** A catalog icon's shape: a well-formed name, a logo or a flag. */
const CATALOG_SHAPE = schema
    .union([
        schema.string().regex(NAME_PATTERN),
        schema.string().regex(LOGO_PATTERN),
        schema.string().regex(FLAG_PATTERN),
    ])
    .meta({ id: "icon.catalog-name", title: "Icon" });

/** The name of a catalog icon, checked by its shape. */
export const CatalogIconName = Object.assign(
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- authors name catalog icons, data may name a newer catalog's
    CATALOG_SHAPE as schema.Schema<CatalogIconName>,
    {
        /** Write a name as words, such as `alarm clock`, or a flag's country. */
        words(name: CatalogIconName): string {
            return isFlag(name)
                ? FlagName.country(name)
                : name.replace(PREFIXES, "").replaceAll("-", " ");
        },
    },
);

/** The structure of a reference to a declared icon. */
const iconReference = schema.object({
    /** The declaring package. */
    package: PackageVersion,
    /** The name in its package, such as `priority-high`. */
    name: DeclarationName,
});

/** An icon a package declares, by its package and its name there. */
export const IconReference = Object.assign(iconReference, {
    /** Write the group of a package's icons: its id and version, as a release may redraw them. */
    group(owner: PackageVersion): string {
        return `${owner.id}@${owner.version}`;
    },
});
/** An icon a package declares, by its package and its name there. */
export type IconReference = schema.Infer<typeof iconReference>;

/** An icon: a catalog icon by its name, such as `fill/bell`, or a package's own. */
export type IconName = CatalogIconName | IconReference;

/**
 * An icon's shape: a well-formed name, a package's own icon, a logo or a flag.
 *
 * Stored icons have this shape, so a new kind of name is an option of its own.
 */
const SHAPE = schema
    .union([
        schema.string().regex(NAME_PATTERN),
        IconReference,
        schema.string().regex(LOGO_PATTERN),
        schema.string().regex(FLAG_PATTERN),
    ])
    .meta({ id: "icon.name", title: "Icon" });

/** The catalog icons without a filled version. */
const OUTLINED: ReadonlySet<string> = new Set(UNFILLED);

/** The catalog icons that mirror where text runs right to left. */
const DIRECTIONAL: ReadonlySet<string> = new Set(MIRRORED_NAMES);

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

        /** Report whether a catalog icon, filled or not, mirrors where text runs right to left. */
        isMirrored(name: IconName): boolean {
            return (
                typeof name === "string" &&
                DIRECTIONAL.has(
                    name.startsWith(FILL_PREFIX) ? name.slice(FILL_PREFIX.length) : name,
                )
            );
        },
    },
);

/** Report whether a name is a flag's in this catalog. */
function isFlag(name: string): name is FlagName {
    return FLAGS.has(name);
}
