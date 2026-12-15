import { HUES } from "@destack/style";
import { PackageVersion } from "@destack/package";
import { expect, test } from "@destack/test";
import { describeTheme } from "../inspect/index.ts";
import { Color } from "@destack/style";
import { DEFAULT_DISPLAY, TYPEFACES } from "../theme/index.ts";
import { TOKENS } from "../token/index.ts";
import { defineTheme, destackTheme, THEMES } from "./index.ts";

/** The least OKLab distance between two hues of a theme, as graphics. */
const LEAST_HUE_DISTANCE = 0.03;

/** The package release declaring the fixture's theme. */
const notes = PackageVersion.parse({
    id: "package-019f5530-8000-7000-8000-000000000002",
    name: "@alice/notes",
    version: "2026.9.0",
});

test("write a theme's root as a stylesheet", () => {
    // declare every custom property of the display on the document's root, in order
    const variables = destackTheme.variables(DEFAULT_DISPLAY);
    const declarations = Object.entries(variables).map(([name, value]) => `${name}: ${value};`);
    expect(destackTheme.stylesheet(DEFAULT_DISPLAY)).toEqual(`:root { ${declarations.join(" ")} }`);
});

test("apply a theme's variables to a style in each display", () => {
    // apply Destack's theme in the default display, then in dark
    const dark = { ...DEFAULT_DISPLAY, appearance: "dark" } as const;
    const styled = [DEFAULT_DISPLAY, dark].map((display) => {
        const written = new Map<string, string>();
        destackTheme.apply(
            { setProperty: (name, value) => void written.set(name, value ?? "") },
            display,
        );

        return Object.fromEntries(written);
    });

    expect(styled).toEqual([destackTheme.variables(DEFAULT_DISPLAY), destackTheme.variables(dark)]);
});

test("describe a declared theme", () => {
    const theme = defineTheme(
        { name: "notes", base: "#8d8d86", accent: "orange", radius: "large" },
        { package: notes },
    );

    expect(describeTheme(theme)).toEqual({
        package: notes,
        name: "notes",
        base: "#8d8d86",
        accent: "orange",
        radius: "large",
    });
});

test("declare Destack's themes", () => {
    expect(THEMES.map((theme) => theme.definition.name)).toEqual([
        "destack",
        "enceladus",
        "umbriel",
        "triton",
        "io",
        "iapetus",
        "pandora",
        "miranda",
        "titan",
        "europa",
        "charon",
        "ariel",
    ]);
});

test("read roles at standard contrast", () => {
    const refused = THEMES.flatMap((theme) => {
        try {
            theme.requireContrast([0]);

            return [];
        } catch (error) {
            return [String(error)];
        }
    });

    expect(refused).toEqual([]);
});

test("separate hues", () => {
    // measure each pair of hues as graphics by day and by night, and list the pairs too close
    const close = THEMES.flatMap((theme) =>
        (["light", "dark"] as const).flatMap((scheme) => {
            const marks = HUES.map((hue) => ({
                hue,
                color: Color.parse(theme.resolve(scheme, 0, theme.seed(hue)).color("mark")),
            }));

            return marks.flatMap((left, index) =>
                marks
                    .slice(index + 1)
                    .filter((right) => left.color.distance(right.color) < LEAST_HUE_DISTANCE)
                    .map((right) => `${theme.name} ${scheme} ${left.hue} ${right.hue}`),
            );
        }),
    );

    expect(close).toEqual([]);
});

test("prefer the person's typeface", () => {
    // read the brand's Plex with its tight headings, then Inter as a person chooses it
    const brand = destackTheme.variables(DEFAULT_DISPLAY);
    const chosen = destackTheme.variables({ ...DEFAULT_DISPLAY, typeface: "inter" });
    const font = TOKENS.entry(["font", "text"]).variable;
    const tracking = TOKENS.entry(["text", "3xl"]).member("letterSpacing");
    const adjust = "--destack-font-text-adjust";

    // the chosen face is sized to Plex's lowercase, the theme's face left as it is
    expect([
        brand[font],
        brand[tracking],
        brand[adjust],
        chosen[font],
        chosen[tracking],
        chosen[adjust],
    ]).toEqual([TYPEFACES.plex, "-0.01em", "none", TYPEFACES.inter, "0px", "ex-height 0.516"]);
});

test("choose the brand face", () => {
    // choose Plex on the Destack theme, whose face it is
    const chosen = destackTheme.variables({ ...DEFAULT_DISPLAY, typeface: "plex" });
    const tracking = TOKENS.entry(["text", "3xl"]).member("letterSpacing");

    expect([chosen[tracking], chosen["--destack-font-text-adjust"]]).toEqual(["-0.01em", "none"]);
});
