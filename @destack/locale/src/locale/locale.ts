import { schema, TimeZone, type Weekday, type Week } from "@destack/schema";
import {
    FIRST_DAYS,
    MINIMAL_DAYS,
    WEEKENDS,
    WORLD_FIRST_DAY,
    WORLD_MINIMAL_DAYS,
    WORLD_WEEKEND,
} from "../cldr/index.ts";

/** The weekdays by their three-letter CLDR codes. */
const WEEKDAYS: Readonly<Record<string, Weekday>> = {
    mon: 1,
    tue: 2,
    wed: 3,
    thu: 4,
    fri: 5,
    sat: 6,
    sun: 7,
};

/** The fw keyword of BCP 47, the first day of the week, as in en-US-u-fw-mon. */
const FIRST_DAY_KEYWORD = /-u(?:-[a-z0-9]{2,8})*?-fw-([a-z]{3})\b/iu;

/** The rg keyword of BCP 47, the region for conventions, as in en-u-rg-gbzzzz. */
const REGION_KEYWORD = /-u(?:-[a-z0-9]{2,8})*?-rg-([a-z]{2})[a-z0-9]{4}\b/iu;

/** The parents CLDR gives locales whose parent is not their language alone. */
const PARENTS: Readonly<Record<string, string>> = {
    "en-150": "en-001",
    "en-AT": "en-150",
    "en-AU": "en-001",
    "en-CA": "en-001",
    "en-CH": "en-150",
    "en-DE": "en-150",
    "en-GB": "en-001",
    "en-IE": "en-001",
    "en-IN": "en-001",
    "en-NZ": "en-001",
    "es-AR": "es-419",
    "es-CL": "es-419",
    "es-CO": "es-419",
    "es-MX": "es-419",
    "es-US": "es-419",
    "pt-AO": "pt-PT",
    "pt-MZ": "pt-PT",
    "zh-HK": "zh-Hant",
    "zh-MO": "zh-Hant-HK",
    "zh-TW": "zh-Hant",
};

/** The scripts written right to left, after CLDR's character order data. */
const RIGHT_TO_LEFT_SCRIPTS = new Set([
    "Adlm",
    "Arab",
    "Hebr",
    "Mand",
    "Mend",
    "Nkoo",
    "Rohg",
    "Samr",
    "Syrc",
    "Thaa",
    "Yezi",
]);

/** A BCP 47 language tag, such as de-AT, in its canonical casing. */
export const LocaleTag = schema
    .string()
    .regex(
        /^[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?(?:-(?:[a-z\d]{5,8}|\d[a-z\d]{3}))*$/u,
    )
    .meta({ id: "locale.tag", title: "Language" });

/** A BCP 47 language tag. */
export type LocaleTag = schema.Infer<typeof LocaleTag>;

/** A country by its ISO 3166-1 alpha-2 code, such as CH. */
export const Country = schema.string().regex(/^[A-Z]{2}$/u);

/** A country by its ISO 3166-1 alpha-2 code. */
export type Country = schema.Infer<typeof Country>;

/** The direction a script runs in: left to right or right to left. */
export const Direction = schema.enum(["ltr", "rtl"]);

/** The direction a script runs in. */
export type Direction = schema.Infer<typeof Direction>;

/** The language tags people read and packages write in. */
export const Locale = {
    /** Read the week of a locale from CLDR. */
    week(tag: string): Week {
        // read the region from the rg keyword, the tag or the language
        const region =
            REGION_KEYWORD.exec(tag)?.[1]?.toUpperCase() ?? new Intl.Locale(tag).maximize().region;
        const of = <Value>(table: Readonly<Record<string, Value>>): Value | undefined =>
            region === undefined ? undefined : table[region];

        // take the region's week, or the world's
        const named = FIRST_DAY_KEYWORD.exec(tag)?.[1]?.toLowerCase();
        const chosen = named === undefined ? undefined : WEEKDAYS[named];

        return {
            firstDay: chosen ?? of(FIRST_DAYS) ?? WORLD_FIRST_DAY,
            weekend: of(WEEKENDS) ?? WORLD_WEEKEND,
            minimalDays: of(MINIMAL_DAYS) ?? WORLD_MINIMAL_DAYS,
        };
    },

    /** Give a tag without a region the region of a time zone, for its dates and week. */
    regional(tag: LocaleTag, zone: TimeZone): LocaleTag {
        const locale = new Intl.Locale(tag);
        const region = TimeZone.country(zone);

        return locale.region !== undefined || region === undefined
            ? tag
            : new Intl.Locale(tag, { region }).toString();
    },

    /** Read the direction a locale writes in from the script it most likely uses. */
    direction(tag: LocaleTag): Direction {
        const script = new Intl.Locale(tag).maximize().script;

        return script !== undefined && RIGHT_TO_LEFT_SCRIPTS.has(script) ? "rtl" : "ltr";
    },

    /** Read a language tag in its canonical form, refusing one that is no tag. */
    parse(tag: string): LocaleTag {
        const canonical = canonicalize(tag);
        if (canonical === undefined) {
            throw new TypeError(`not a language tag: '${tag}'`);
        }

        return canonical;
    },

    /** List the tags to read a message in, nearest first. */
    fallback(tag: LocaleTag, source: LocaleTag): LocaleTag[] {
        // read the source alone for a tag of its likely region, as en-US of en
        if (likely(tag) === likely(source) && tag !== source) {
            return [source];
        }

        // walk up the parents, CLDR's own first, else dropping the last subtag
        const chain: LocaleTag[] = [];
        for (
            let current: string | undefined = tag;
            current !== undefined;
            current = parentOf(current)
        ) {
            chain.push(current);
        }

        // end in the source language
        return chain.includes(source) ? chain : [...chain, source];
    },

    /** Read the tags an Accept-Language header asks for, most preferred first (RFC 9110 12.5.4). */
    accepted(header: string): LocaleTag[] {
        // read each range's tag and weight, one by default
        const ranges = header.split(",").flatMap((range, index) => {
            // split the tag from its parameters, refusing the wildcard and malformed tags
            const [tag = "", ...parameters] = range.split(";").map((part) => part.trim());
            const weight = parameters.find((parameter) => parameter.startsWith("q="));
            const canonical = tag === "*" ? undefined : canonicalize(tag);
            const quality = weight === undefined ? 1 : Number(weight.slice(2));

            return canonical === undefined || !(quality > 0) ? [] : [{ canonical, quality, index }];
        });

        // order the tags by weight, keeping the header's order among equal weights
        return ranges
            .toSorted((left, right) => right.quality - left.quality || left.index - right.index)
            .map((range) => range.canonical);
    },

    /** Pick the available tag that best serves a person's preferred tags (RFC 4647 lookup). */
    negotiate(
        preferred: readonly LocaleTag[],
        available: readonly LocaleTag[],
    ): LocaleTag | undefined {
        for (const tag of preferred) {
            const match = Locale.fallback(tag, tag).find((candidate) =>
                available.includes(candidate),
            );
            if (match !== undefined) {
                return match;
            }
        }

        return undefined;
    },
};

/** Canonicalize a language tag, absent for a malformed one. */
function canonicalize(tag: string): string | undefined {
    try {
        return Intl.getCanonicalLocales(tag)[0];
    } catch (error) {
        if (!(error instanceof RangeError)) {
            throw error;
        }

        return undefined;
    }
}

/** Write a tag with its likely script and region, without keywords. */
function likely(tag: LocaleTag): string {
    return new Intl.Locale(tag).maximize().baseName;
}

/** Read a tag's parent: the CLDR parent, else the tag without its last subtag. */
function parentOf(tag: string): string | undefined {
    // take the parent CLDR names
    const named = PARENTS[tag];
    if (named !== undefined) {
        return named;
    }

    // drop the last subtag
    const end = tag.lastIndexOf("-");

    return end === -1 ? undefined : tag.slice(0, end);
}
