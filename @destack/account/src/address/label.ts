import { UNPREFIXED_LABEL } from "@destack/object";
import type { FieldCondition } from "@destack/db";
import { schema } from "@destack/schema";

/** The characters of a label, as a character class: lowercase letters, digits and hyphens. */
const CHARACTERS = "a-z0-9-";

/** A name that composes into one DNS label: lowercase letters, digits and lone inside hyphens. */
export const Label = {
    /** Validate a label of at most a length. */
    schema(length: number) {
        return schema
            .string()
            .max(length)
            .regex(
                /^[a-z0-9]+(?:-[a-z0-9]+)*$/u,
                "labels are lowercase letters, digits and single inner hyphens",
            )
            .regex(UNPREFIXED_LABEL, "labels other than xn, which starts punycode");
    },

    /** Make a name, such as a title, a label of at most a length, empty without its characters. */
    slug(name: string, length: number): string {
        return name
            .toLowerCase()
            .replace(/[^a-z0-9]+/gu, "-")
            .replace(/^-+/u, "")
            .slice(0, length)
            .replace(/-+$/u, "");
    },

    /** Read a label, or its first numbered variant that is free, cut so that both fit. */
    free(label: string, taken: ReadonlySet<string>, length: number): string {
        // number it past the taken ones
        let free = label;
        for (let number = 2; taken.has(free); number += 1) {
            const suffix = `-${number}`;
            free = `${Label.slug(label, length - suffix.length)}${suffix}`;
        }

        return free;
    },

    /** Check a label of at most a length, as a column's condition. */
    condition(length: number): FieldCondition {
        return {
            length: { gte: 1, lte: length },
            ne: "xn",
            characters: CHARACTERS,
            NOT: { OR: [{ startsWith: "-" }, { endsWith: "-" }, { like: "%--%" }] },
        };
    },
};
