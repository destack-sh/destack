import { testSimulation } from "@destack/test/world";
import { fileURLToPath } from "node:url";
import type { FileSystem } from "@destack/environment";
import { Reference } from "@destack/style";
import { expect, test } from "@destack/test";
import { Source } from "../token/source.ts";
import { TextStyleName, WeightName } from "../theme/theme.ts";
import { TOKENS, TokenTree } from "../token/token.ts";

/** Read a package file through a world's files. */
function read(files: FileSystem, path: string): Promise<string> {
    return files.readTextFile(fileURLToPath(new URL(`../../${path}`, import.meta.url)));
}

/** List the constant keys of a token family. */
function keys(family: string): string[] {
    return TOKENS.family(family).entries.flatMap((entry) =>
        entry.members().map((member) => member.key),
    );
}

test("generate token constants", async () => {
    // read the generated modules in a world
    await using simulation = testSimulation();
    const { files } = simulation.environment("test");

    expect(await read(files, "src/token/tokens.stylex.ts")).toBe(Source.constants(TOKENS));
    expect(await read(files, "src/text/text.ts")).toBe(Source.text(TOKENS));
});

test("declare token families", () => {
    // every family in document order
    expect(TOKENS.families.map((family) => family.name)).toEqual([
        "color",
        "swatch",
        "font",
        "text",
        "weight",
        "space",
        "size",
        "icon",
        "width",
        "radius",
        "stroke",
        "shadow",
        "motion",
    ]);

    // the interface and code font stacks the text styles and code take
    expect(keys("font")).toEqual(["text", "display", "code"]);

    // the text styles a theme names, one custom property per typography member
    const styles = TextStyleName.options;
    const members = [
        "FontFamily",
        "FontSize",
        "FontWeight",
        "LineHeight",
        "LetterSpacing",
        "FontSizeAdjust",
    ];
    expect(keys("text")).toEqual(
        styles.flatMap((style) => members.map((member) => style + member)),
    );

    // the font weights a theme names, and the line widths
    expect(keys("weight")).toEqual(WeightName.options);
    expect(keys("stroke")).toEqual(["border", "ring", "mark"]);

    // the durations and easings
    expect(keys("motion")).toEqual([
        "durationShort",
        "durationMedium",
        "durationLong",
        "easingStandard",
        "easingEmphasised",
        "easingSpring",
    ]);
});

test("refuse mismatched hexes", () => {
    // a white token written with a black hex
    const document = {
        color: {
            $description: "Colors.",
            background: {
                $type: "color",
                $value: { colorSpace: "srgb", components: [1, 1, 1], hex: "#000000" },
                $description: "The background.",
                $extensions: {
                    "app.destack": { dark: { colorSpace: "srgb", components: [0, 0, 0] } },
                },
            },
        },
    };

    expect(() => TokenTree.parse(document)).toThrow(
        new RangeError("token 'color.background' has hex '#000000', but its color is '#ffffff'"),
    );
});

test("alias a dimension", () => {
    // read a row's inset as the spacing it names, and refuse an alias of no token
    const inset = TOKENS.entry(["space", "row", "inset"]).values(1);
    const document = {
        space: {
            $description: "Spacing.",
            inset: { $type: "dimension", $value: "{space.3}", $description: "The inset." },
        },
    };

    expect(inset).toEqual([["--destack-space-row-inset", "var(--destack-space-3)"]]);
    expect(() => TokenTree.parse(document)).toThrow(new RangeError("unknown token: 'space.3'"));
});

test("list tokens by family", () => {
    const families = new Set(TOKENS.filter("dimension").map((family) => family.name));
    const matched = TOKENS.matching("dimension", "16px", spacing).map((entry) =>
        entry.path.join("."),
    );

    expect([families.has("space"), families.has("color"), matched]).toEqual([
        true,
        false,
        ["space.4"],
    ]);
});

/** Draw a spacing token as its step times 4px, and every other token as nothing. */
function spacing(reference: string): string {
    const [family, step] = Reference.path(reference);

    return family === "space" ? `${String(Number(step) * 4)}px` : "";
}
