import { defineIcon } from "@destack/icon/declare";
import { expect, test } from "@destack/test";
import { Choice } from "./choice.ts";

test("compare choices by value, looks and icon reference", () => {
    // draw two choices with one package icon, read again, and one with another icon
    const bar = defineIcon({ name: "bar", drawing: { body: '<rect width="3" height="9"/>' } });
    const again = { package: bar.package, name: bar.name };
    const low = { value: 1, title: "Low", icon: { icon: bar }, color: "green" } as const;
    const lowAgain = { value: 1, title: "Low", icon: { icon: again }, color: "green" } as const;
    const lowEmoji = { value: 1, title: "Low", icon: { emoji: "🌱" }, color: "green" } as const;
    const lowBell = { value: 1, title: "Low", icon: { icon: "fill/bell" } } as const;

    // expect only the choices that look the same to be the same
    expect([
        Choice.isSame(low, lowAgain),
        Choice.isSame(low, lowEmoji),
        Choice.isSame(lowEmoji, { ...lowEmoji }),
        Choice.isSame(lowBell, { ...lowBell, title: "Lower" }),
    ]).toEqual([true, false, true, false]);
});

test("reuse the earlier choices that look the same", () => {
    // list two choices, then the same two read again beside a third
    const low = { value: 1, title: "Low" };
    const high = { value: 3, title: "High" };
    const earlier = [low, high];
    const reused = Choice.reuse(earlier, [{ ...low }, { value: 2, title: "Medium" }, { ...high }]);

    // expect the earlier list for the same choices, else the earlier objects beside the new one
    expect([
        Choice.reuse(earlier, [{ ...low }, { ...high }]) === earlier,
        reused[0] === low,
        reused[2] === high,
        reused,
    ]).toEqual([true, true, true, [low, { value: 2, title: "Medium" }, high]]);
});
