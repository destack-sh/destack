import { expect, test } from "@destack/test";
import { ALIASES } from "../core/catalog/alias.ts";
import { ICON_NAMES } from "../core/catalog/name.ts";
import { IconDrawing } from "../icon/icon.ts";
import { PackageVersion } from "@destack/package";
import { toJsonSchema } from "@destack/schema";
import { IconLibrary } from "../library/library.ts";
import { CatalogIconName, FlagName, IconName } from "./name.ts";

/** A package declaring its own icons. */
const TASKS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-00000000000c",
    name: "@destack/tasks",
    version: "2026.9.0",
});

test("validate names and locate their symbols", () => {
    // validate names of each kind, and locate the bell and its filled version
    const core = IconDrawing.locate("bell");
    const filled = IconDrawing.locate("fill/bell");

    expect({
        accepted: ["book-open", "fill/bell", "app/tasks", "logo/github", "flag/gb-eng"].map(
            (name) => IconName.safeParse(name).success,
        ),
        declared: IconName.safeParse({ package: TASKS, name: "priority-high" }).success,
        refused: ["Bell", "fill/", "brand/bell", "bell--ring", "fill/logo/github", "flag/CH"].map(
            (name) => IconName.safeParse(name).success,
        ),
        first: ICON_NAMES[0],
        located: [core, filled],
    }).toEqual({
        accepted: [true, true, true, true, true],
        declared: true,
        refused: [false, false, false, false, false, false],
        first: "a-arrow-down",
        located: [
            { sheet: "core", id: "bell" },
            { sheet: "fill", id: "bell" },
        ],
    });
});

test("describe names by their shape, apart from the catalog", () => {
    // describe a name as a well-formed string or a package's own, the same however many icons exist
    expect(toJsonSchema(IconName)).toEqual({
        $schema: "https://json-schema.org/draft/2020-12/schema",
        $ref: "#/$defs/icon.name",
        $defs: {
            "icon.name": {
                anyOf: [
                    {
                        type: "string",
                        pattern: "^(?:fill\\/)?(?:app\\/)?[a-z0-9]+(?:-[a-z0-9]+)*$",
                    },
                    {
                        type: "object",
                        properties: {
                            package: {
                                type: "object",
                                properties: {
                                    id: {
                                        type: "string",
                                        pattern:
                                            "^package-[0-9a-f]{8}-[0-9a-f]{4}-[78][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$",
                                    },
                                    name: {
                                        type: "string",
                                        maxLength: 214,
                                        pattern: "^@[a-z0-9][a-z0-9._-]*\\/[a-z0-9][a-z0-9._-]*$",
                                    },
                                    version: {
                                        type: "string",
                                        pattern:
                                            "^(\\d{4})\\.([1-9]|1[0-2])\\.(0|[1-9]\\d*)(-dev)?$",
                                    },
                                },
                                required: ["id", "name", "version"],
                                additionalProperties: false,
                            },
                            name: {
                                type: "string",
                                pattern:
                                    "^(?:[a-z][a-z0-9]*(?:-[a-z0-9]+)*|[a-z][a-zA-Z0-9]*(?:\\.[a-z][a-zA-Z0-9]*)*)$",
                            },
                        },
                        required: ["name", "package"],
                        additionalProperties: false,
                    },
                    { type: "string", pattern: "^logo\\/[a-z0-9]+(?:-[a-z0-9]+)*$" },
                    { type: "string", pattern: "^flag\\/[a-z]{2}(?:-[a-z]{3})?$" },
                ],
                title: "Icon",
            },
        },
    });
});

test("find the filled version of catalog icons", () => {
    // a core icon with a fill, an icon without one, a filled name, a brand, its logo, a flag, a package's own
    const names: readonly IconName[] = [
        "bell",
        "code",
        "fill/bell",
        "brand-github",
        "logo/github",
        "flag/ch",
        { package: TASKS, name: "priority-high" },
    ];

    expect(names.map((name) => IconName.filled(name))).toEqual([
        "fill/bell",
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
    ]);
});

test("mirror icons named by meaning", () => {
    // a meaning, its fill, another name, a name of a side, a list of checks, a check, and a package's own
    const names: readonly IconName[] = [
        "reply",
        "fill/send",
        "outdent",
        "align-left",
        "chevron-left",
        "list-checks",
        "check",
        { package: TASKS, name: "reply" },
    ];

    expect(names.map((name) => IconName.isMirrored(name))).toEqual([
        true,
        true,
        true,
        false,
        false,
        true,
        false,
        false,
    ]);
});

test("write catalog names as words", () => {
    // a core icon, a filled one, a logo, a flag, and a nation's
    const names = [
        "alarm-clock",
        "fill/bell-ring",
        "logo/github",
        "flag/ch",
        "flag/gb-wls",
    ] as const;
    expect(names.map((name) => CatalogIconName.words(name))).toEqual([
        "alarm clock",
        "bell ring",
        "github",
        "Switzerland",
        "Wales",
    ]);

    // refuse a package's own icon
    const own = CatalogIconName.safeParse({ package: TASKS, name: "priority-high" });
    expect(own.success).toBe(false);
});

test("find the flag of a code", () => {
    // a country, a union, a territory with another's flag, a nation, and a region without one
    expect(["CH", "eu", "RE", "GB-SCT", "ap"].map((code) => FlagName.of(code))).toEqual([
        "flag/ch",
        "flag/eu",
        "flag/re",
        "flag/gb-sct",
        "globe",
    ]);
});

test("draw an icon by its other names", async () => {
    // read the bodies a plain name, a filled one and an older one draw
    const library = new IconLibrary([]);
    const body = async (icon: CatalogIconName) => {
        await library.load(icon);

        // drop the symbol's name and its masks' ids, which start with it
        return library.symbol(icon).replaceAll(/(?<=id="|url\(#)[^")]*/gu, "");
    };

    expect({
        home: await body("home"),
        filled: await body("fill/home"),
        trash: await body("trash-2"),
        fill: IconName.filled("home"),
    }).toEqual({
        home: await body("house"),
        filled: await body("fill/house"),
        trash: await body("trash"),
        fill: "fill/home",
    });
});

test("load the common icons together", async () => {
    // load one common icon, and find another one loaded and a rare one not
    const library = new IconLibrary([]);
    await library.load("plus");

    expect(
        (["search", "x", "chevron-down", "axolotl"] as const).map((icon) => library.isLoaded(icon)),
    ).toEqual([true, true, true, false]);
});

test("give no icon's own name to another icon", () => {
    const names = new Set<string>(ICON_NAMES);

    expect(Object.keys(ALIASES).filter((alias) => names.has(alias))).toEqual([]);
});
