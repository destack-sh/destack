import { CATEGORIES, type IconCategoryKey } from "./catalog.ts";
import { ALIASES } from "./alias.ts";
import { ICON_NAMES, LOGO_NAMES } from "./name.ts";
import { TAGS } from "./tag.ts";
import { FLAG_NAMES } from "../../flag/catalog/name.ts";
import { FlagName } from "../../name/name.ts";

/** A core icon, a logo or a flag, with its categories and the words that find it. */
export interface IconEntry {
    /** The icon's name. */
    readonly name: (typeof ICON_NAMES)[number] | (typeof LOGO_NAMES)[number] | FlagName;
    /** The keys of the categories it belongs to, most specific first. */
    readonly categories: readonly IconCategoryKey[];
    /** The words that find it besides its name. */
    readonly tags: readonly string[];
}

/** The keys of each icon's categories, in catalog order. */
const CATEGORY_KEYS = new Map<string, IconCategoryKey[]>();
for (const category of CATEGORIES) {
    for (const name of category.icons) {
        CATEGORY_KEYS.set(name, [...(CATEGORY_KEYS.get(name) ?? []), category.key]);
    }
}

/** The other names of each icon, as words. */
const ALIAS_WORDS = new Map<string, string[]>();
for (const [alias, name] of Object.entries(ALIASES)) {
    ALIAS_WORDS.set(name, [...(ALIAS_WORDS.get(name) ?? []), alias.replaceAll("-", " ")]);
}

/** Every core icon in name order, with its categories and the words that find it. */
const CORE: readonly IconEntry[] = ICON_NAMES.map((name) => {
    // refuse an icon in no category
    const categories = CATEGORY_KEYS.get(name);
    if (categories === undefined) {
        throw new TypeError(`icon '${name}' is in no category`);
    }

    // find it by its tags and its other names
    const tags = new Set([...(TAGS[name] ?? []), ...(ALIAS_WORDS.get(name) ?? [])]);

    return { name, categories, tags: [...tags] };
});

/** Every logo in name order, found by its brand's name. */
const LOGOS: readonly IconEntry[] = LOGO_NAMES.map((name) => ({
    name,
    categories: ["brands"],
    tags: [name.slice("logo/".length), "logo"],
}));

/** Every flag in name order, found by its country's English name and its code. */
const FLAGS: readonly IconEntry[] = FLAG_NAMES.map((name) => ({
    name,
    categories: ["flags"],
    tags: [FlagName.country(name).toLowerCase(), name.slice("flag/".length), "flag"],
}));

/** Every core icon, then every logo, then every flag. */
export const ICONS: readonly IconEntry[] = [...CORE, ...LOGOS, ...FLAGS];
