import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ICONS } from "./icons.ts";
import { LOGO_COLORS } from "./logo.ts";
import { FLAG_NAMES } from "../../flag/catalog/name.ts";
import { IconTier } from "../../icon/tier.ts";

test("list every drawn core icon, logo and flag with its categories", async () => {
    // draw the core icons and logos in name order, then the flags
    const { outlines, logos } = await IconTier.read("core", testHost().files);
    const generated = [
        ...outlines.keys(),
        ...[...logos.keys()].map((name) => `logo/${name}`),
        ...FLAG_NAMES,
    ];

    // list exactly those icons, each in at least one category
    expect(ICONS.map((icon) => icon.name)).toEqual(generated);
    expect(ICONS.filter((icon) => icon.categories.length === 0)).toEqual([]);
});

test("give every logo one opaque hex color", async () => {
    // color exactly the logos, each as six uppercase hex digits
    const { logos } = await IconTier.read("core", testHost().files);
    expect(Object.keys(LOGO_COLORS).toSorted()).toEqual(
        [...logos.keys()].map((name) => `logo/${name}`).toSorted(),
    );
    expect(Object.values(LOGO_COLORS).filter((color) => !/^#[0-9A-F]{6}$/u.test(color))).toEqual(
        [],
    );
});

test("find a flag by its country's name and its code", () => {
    const flags = ICONS.filter((icon) => ["flag/ch", "flag/gb-wls"].includes(icon.name));

    expect(flags).toEqual([
        { name: "flag/ch", categories: ["flags"], tags: ["switzerland", "ch", "flag"] },
        { name: "flag/gb-wls", categories: ["flags"], tags: ["wales", "gb-wls", "flag"] },
    ]);
});
