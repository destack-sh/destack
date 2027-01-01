import { styleOf, type Declaration } from "./style.ts";

/** The width in pixels of the screen that a newsletter is written for. */
const WIDTH = 1024;

/**
 * The most steps of matching.
 *
 * A long newsletter of 3,000 elements and 50 rules needs 170,000, so three times that has room.
 */
const MAX_STEPS = 500_000;

/** A comment, and the marks that hide a style block from old browsers. */
const COMMENT = /\/\*.*?(?:\*\/|$)|<!--|-->/gsu;

/** One element of a selector, such as `td.card`. */
const COMPOUND = /^(\*|[a-z][\w-]*)?((?:[.#][\w-]+)*)$/iu;

/** A class or an identifier in a selector. */
const MARK = /[.#][\w-]+/gu;

/** The smallest width of a media query, in pixels. */
const MIN_WIDTH = /^\(\s*min-(?:device-)?width\s*:\s*(\d+)px\s*\)$/u;

/** An element as a selector matches. */
export interface StyledElement {
    /** The name. */
    readonly tag: string;
    /** The classes and the identifier, as written in a selector. */
    readonly marks: ReadonlySet<string>;
}

/** One element of a selector, and the relation to the element before. */
interface Compound extends StyledElement {
    /** Whether the element is directly below the one before. */
    readonly isChild: boolean;
}

/** A rule with one selector. */
interface StyleRule {
    /** The elements from the outermost. */
    readonly selector: readonly Compound[];
    /** How specific the selector is: identifiers, then classes, then names. */
    readonly weight: number;
    /** The place among all rules. */
    readonly order: number;
    /** The declarations. */
    readonly declarations: readonly Declaration[];
}

/** The rules of the style blocks of an HTML text, for a wide and light screen. */
export class StyleSheet {
    /** The rules by the last mark or name of the selector. */
    readonly #rules = new Map<string, StyleRule[]>();
    /** The number of rules. */
    #count = 0;
    /** The steps of matching so far. */
    #steps = 0;

    /** Whether matching the rules takes too long. */
    get isTooLong(): boolean {
        return this.#steps > MAX_STEPS;
    }

    /** Add the rules of a style block. */
    add(source: string): void {
        // read from one brace to the next, without comments
        const text = source.replaceAll(COMMENT, " ");
        let start = 0;
        let head: string | undefined;
        let skipped = 0;
        for (const { 0: brace, index } of text.matchAll(/[{}]/gu)) {
            const before = text.slice(start, index);
            start = index + 1;

            // skip a block inside a rule or a query that does not apply
            if (brace === "{" && (skipped > 0 || head !== undefined)) {
                skipped += 1;
            } else if (brace === "{") {
                const prelude = before.slice(before.lastIndexOf(";") + 1).trim();
                const [, query] = /^@media\b(.*)$/isu.exec(prelude) ?? [];
                const isRule = !prelude.startsWith("@");
                head = isRule ? prelude : undefined;
                skipped = isRule || (query !== undefined && isWide(query)) ? 0 : 1;
            }
            // end a skipped block, or add a rule
            else if (skipped > 0) {
                skipped -= 1;
            } else if (head !== undefined) {
                this.#add(head, styleOf(before));
                head = undefined;
            }
        }
    }

    /** List the declarations for the last of some nested elements, the strongest last. */
    declarations(path: readonly StyledElement[]): readonly Declaration[] {
        // find the rules that can match
        const element = path.at(-1);
        if (element === undefined) {
            return [];
        }
        const keys = [...element.marks, element.tag, "*"];
        const found: StyleRule[] = [];
        for (const rule of keys.flatMap((key) => this.#rules.get(key) ?? [])) {
            if (!this.isTooLong && this.#matches(rule.selector, path)) {
                found.push(rule);
                this.#steps += rule.declarations.length;
            }
        }

        // order the rules from the weakest
        return found
            .toSorted((one, other) => one.weight - other.weight || one.order - other.order)
            .flatMap(({ declarations }) => declarations);
    }

    /** Report whether a selector matches the last of some nested elements. */
    #matches(selector: readonly Compound[], path: readonly StyledElement[]): boolean {
        // compare the last one with the element
        let places = [path.length - 1].filter((place) =>
            this.#isLike(selector.at(-1), path[place]),
        );

        // find the places of each one before, from the innermost
        for (let index = selector.length - 1; index > 0 && places.length > 0; index -= 1) {
            const isChild = selector[index]?.isChild ?? false;
            const above = isChild
                ? places.map((place) => place - 1)
                : Array.from({ length: Math.max(...places) }, (_, place) => place);
            places = above.filter((place) => this.#isLike(selector[index - 1], path[place]));
        }

        return places.length > 0;
    }

    /** Compare one element of a selector with an element, as one step. */
    #isLike(compound: Compound | undefined, element: StyledElement | undefined): boolean {
        this.#steps += 1;

        return (
            compound !== undefined &&
            element !== undefined &&
            (compound.tag === "*" || compound.tag === element.tag) &&
            compound.marks.isSubsetOf(element.marks)
        );
    }

    /** Add a rule for each of the selectors. */
    #add(head: string, declarations: readonly Declaration[]): void {
        for (const written of declarations.length === 0 ? [] : head.split(",")) {
            const selector = selectorOf(written);
            const last = selector?.at(-1);
            if (selector !== undefined && last !== undefined) {
                // find the rule by the last mark, else by the name
                const key = [...last.marks].at(-1) ?? last.tag;
                const rules = this.#rules.get(key) ?? [];
                rules.push({
                    selector,
                    weight: weightOf(selector),
                    order: this.#count,
                    declarations,
                });
                this.#rules.set(key, rules);
                this.#count += 1;
            }
        }
    }
}

/** Read a selector, undefined for one with states, attributes or siblings. */
function selectorOf(written: string): readonly Compound[] | undefined {
    // read one element after the other
    const selector: Compound[] = [];
    let isChild = false;
    for (const word of written.replaceAll(">", " > ").trim().split(/\s+/u)) {
        const [found, tag = "*", marks = ""] = COMPOUND.exec(word) ?? [];
        if (word === ">") {
            isChild = true;
        } else if (found === undefined || found === "") {
            return undefined;
        } else {
            const each = new Set(marks.match(MARK));
            selector.push({ tag: tag.toLowerCase(), marks: each, isChild });
            isChild = false;
        }
    }

    return selector;
}

/** Weigh a selector as a browser does. */
function weightOf(selector: readonly Compound[]): number {
    // count each kind, up to a thousand
    const marks = selector.flatMap(({ marks: each }) => [...each]);
    const ids = marks.filter((mark) => mark.startsWith("#")).length;
    const names = selector.filter(({ tag }) => tag !== "*").length;

    return ids * 1_000_000 + (marks.length - ids) * 1000 + names;
}

/** Report whether a media query applies to a wide and light screen. */
export function isWide(query: string): boolean {
    return query.split(",").some((each) =>
        each
            .trim()
            .toLowerCase()
            .split(/\s+and\s+/u)
            .every((part) => {
                const [, width] = MIN_WIDTH.exec(part) ?? [];

                return width === undefined
                    ? ["", "all", "screen", "only screen"].includes(part)
                    : Number(width) <= WIDTH;
            }),
    );
}
