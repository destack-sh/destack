import { expect, test } from "@destack/test";
import { Rule } from "./rule.ts";

/** The bodies the rules below build on. */
const BODIES: Readonly<Record<string, string>> = {
    line: '<path d="M4 12h16"/>',
    high: '<path d="M4 6h16"/>',
    file: '<path d="M5 3h14v18H5Z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    square: '<path d="M4 4h16v16H4Z"/>',
    divide: '<path d="M5 12h14"/><path d="M13 6a1 1 0 1 1 -2 0a1 1 0 1 1 2 0Z" fill="currentColor" stroke="none"/>',
};

/** Report whether a body mirrors: the file does. */
function isMirrored(name: string): boolean {
    return name === "file";
}

/** Read a body by name, failing for one the rules do not build on. */
function body(name: string): string {
    const found = BODIES[name];
    if (found === undefined) {
        throw new TypeError(`body '${name}' not found`);
    }

    return found;
}

test("cross a base out with the slash", () => {
    // clear the band around the slash, then draw it
    expect(new Rule({ kind: "off", base: "line", slash: "falling" }).draw(body, isMirrored)).toBe(
        '<path d="M4 12L8.46 12M15.54 12L20 12"/><path d="M3 3L21 21"/>',
    );
});

test("clear the corner for a solid dot", () => {
    // cut the line short of the dot, then set the dot
    expect(new Rule({ kind: "dot", base: "high" }).draw(body, isMirrored)).toBe(
        '<path d="M4 6L13.25 6"/><path d="M21 6a3 3 0 1 1 -6 0a3 3 0 1 1 6 0Z" fill="currentColor" stroke="none"/>',
    );
});

test("set a mark inside its container", () => {
    // scale the plus into the file's free area
    expect(new Rule({ kind: "inside", base: "file", mark: "plus" }).draw(body, isMirrored)).toBe(
        '<path d="M5 3h14v18H5Z"/><g transform="translate(12 14) scale(0.55) translate(-12 -12)"><path d="M12 5L12 19M5 12L19 12" data-upright="12"/></g>',
    );
});

test("frame a mark, keeping its points at full size", () => {
    // scale the divide's bar, and redraw its dot at the point radius in its new place
    expect(new Rule({ kind: "frame", base: "square", mark: "divide" }).draw(body, isMirrored)).toBe(
        '<path d="M4 4h16v16H4Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path d="M5 12L19 12"/></g><path d="M13.1 8.7a1.1 1.1 0 1 1 -2.2 0a1.1 1.1 0 1 1 2.2 0Z" fill="currentColor" stroke="none"/>',
    );
});

test("mirror an icon with its base or its mark", () => {
    // mirror with the base, with the mark and by the rule itself, but not under a transform
    const rules = [
        new Rule({ kind: "corner", base: "file", mark: "plus" }),
        new Rule({ kind: "frame", base: "square", mark: "file" }),
        new Rule({ kind: "frame", base: "square", mark: "divide" }),
        new Rule({ kind: "turn", base: "file", transform: "rotate(90 12 12)" }),
        new Rule({ kind: "turn", base: "line", transform: "rotate(90 12 12)" }, true),
    ];
    expect(rules.map((rule) => rule.isMirrored(isMirrored))).toEqual([
        true,
        true,
        false,
        false,
        true,
    ]);

    // leave a mark that mirrors itself without an upright axis
    expect(new Rule({ kind: "frame", base: "square", mark: "file" }).draw(body, isMirrored)).toBe(
        '<path d="M4 4h16v16H4Z"/><g transform="translate(12 12) scale(0.55) translate(-12 -12)"><path d="M5 3L19 3L19 21L5 21L5 3Z"/></g>',
    );
});
