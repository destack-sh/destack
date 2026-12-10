import { expect, test } from "@destack/test";
import { testHost } from "@destack/test/host";
import { BRAND_COLORS } from "./brand.ts";
import { ICONS } from "./icons.ts";
import { IconTier } from "../../icon/tier.ts";

test("list every drawn core icon with its categories", async () => {
    // draw the core icons in name order
    const generated = [...(await IconTier.read("core", testHost().files)).outlines.keys()];

    // list exactly those icons, each in at least one category
    expect(ICONS.map((icon) => icon.name)).toEqual(generated);
    expect(ICONS.filter((icon) => icon.categories.length === 0)).toEqual([]);
});

test("give every brand icon one opaque hex color", () => {
    // list the brand icons and the brands with a color
    const brands = ICONS.map((icon) => icon.name).filter((name) => name.startsWith("brand-"));
    const colored = Object.keys(BRAND_COLORS).toSorted();

    // color exactly the brand icons, each as six uppercase hex digits
    expect(colored).toEqual(brands);
    expect(Object.values(BRAND_COLORS).filter((color) => !/^#[0-9A-F]{6}$/u.test(color))).toEqual(
        [],
    );
});
