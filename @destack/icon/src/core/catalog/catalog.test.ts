import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { ICONS } from "./icons.ts";
import { LOGO_COLORS } from "./logo.ts";
import { IconTier } from "../../icon/tier.ts";

test("list every drawn core icon and logo with its categories", async () => {
    // draw the core icons and logos in name order
    const { outlines, logos } = await IconTier.read("core", testHost().files);
    const generated = [...outlines.keys(), ...[...logos.keys()].map((name) => `logo/${name}`)];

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
