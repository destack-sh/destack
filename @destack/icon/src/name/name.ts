import { DeclarationName, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { ALIASES } from "../core/catalog/alias.ts";
import { FILL_ICON_NAMES, ICON_NAMES } from "../core/catalog/name.ts";
import { APP_ICON_NAMES, FILL_APP_ICON_NAMES } from "../app/catalog/name.ts";

/** The shape of a catalog icon's name: a core or app name, filled after a `fill/` prefix. */
const NAME_PATTERN = /^(?:fill\/)?(?:app\/)?[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** The prefix of a filled icon's name. */
const FILL_PREFIX = "fill/";

/** The name of a core icon, such as `book-open`. */
export type CoreIconName = (typeof ICON_NAMES)[number];

/** Another name of a core icon, such as `home` for `house`. */
export type IconAlias = keyof typeof ALIASES;

/** Another name of a filled core icon, such as `fill/home` for `fill/house`. */
type FillIconAlias = {
    [Alias in IconAlias]: `fill/${(typeof ALIASES)[Alias]}` extends (typeof FILL_ICON_NAMES)[number]
        ? `fill/${Alias}`
        : never;
}[IconAlias];

/** The name of a catalog icon: a core or app icon, or its filled version, such as `fill/bell`. */
export type CatalogIconName =
    | CoreIconName
    | IconAlias
    | (typeof FILL_ICON_NAMES)[number]
    | FillIconAlias
    | (typeof APP_ICON_NAMES)[number]
    | (typeof FILL_APP_ICON_NAMES)[number];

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

/** The drawn icon's name by each other name, such as `house` by `home`. */
const DRAWN: ReadonlyMap<string, string> = new Map(Object.entries(ALIASES));

/** The catalog's filled icons by name, such as `fill/bell`. */
const FILLED: ReadonlyMap<string, CatalogIconName> = new Map(
    [...FILL_ICON_NAMES, ...FILL_APP_ICON_NAMES].map((name) => [name, name]),
);

/** An icon, checked by its name's shape so its schema stays small as the catalog grows. */
export const IconName = Object.assign(
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- authors name catalog icons, data may name a newer catalog's
    SHAPE as schema.Schema<IconName>,
    {
        /** Report whether two names are of one icon, a package's own by its package and name. */
        isSame(one: IconName, other: IconName): boolean {
            // compare a package's own icons by package and name
            if (typeof one !== "string" && typeof other !== "string") {
                return one.package === other.package && one.name === other.name;
            }

            return (
                typeof one === "string" &&
                typeof other === "string" &&
                IconName.drawn(one) === IconName.drawn(other)
            );
        },

        /** Return the name of the icon a catalog name draws: `house` for `home`. */
        drawn(name: string): string {
            // keep the prefix of a filled icon
            const [prefix, id] = name.startsWith(FILL_PREFIX)
                ? [FILL_PREFIX, name.slice(FILL_PREFIX.length)]
                : ["", name];

            return `${prefix}${DRAWN.get(id) ?? id}`;
        },

        /** Return a catalog icon's filled version, or undefined when the catalog draws none. */
        filled(name: IconName): CatalogIconName | undefined {
            return typeof name === "string"
                ? FILLED.get(`fill/${IconName.drawn(name)}`)
                : undefined;
        },
    },
);
