import { ActionKeybinding } from "@destack/object";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { expect, test } from "@destack/test";
import { Keybinding } from "./keybinding.ts";

/** The package declaring the bound actions. */
const TASKS = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");

test("bind the person's keys", () => {
    // bind keys to actions alone and to one action's input values
    const complete = { packageId: TASKS, name: "complete" };
    const archive = { packageId: TASKS, name: "archive" };
    const pin = { packageId: TASKS, name: "pin" };
    const turn = { packageId: TASKS, name: "turn" };
    const star = { packageId: TASKS, name: "star" };
    const turnKey = DeclarationReference.key(turn);
    const overrides = {
        [DeclarationReference.key(complete)]: "mod+shift+c",
        [DeclarationReference.key(archive)]: null,
        [`${turnKey} {"level":"text"}`]: "mod+alt+t",
        [`${turnKey} {"level":"quote"}`]: "mod+alt+q",
        [DeclarationReference.key(star)]: "s",
    } as const;
    const one = { keybindings: ActionKeybinding.of("mod+k"), focus: "page" } as const;
    const several = {
        keybindings: ActionKeybinding.of({ key: ["mod+p", "p"], mac: "mod+o" }),
        focus: "any",
    } as const;
    const levels = {
        keybindings: ActionKeybinding.of([
            { keys: "mod+alt+0", input: { level: "text" } },
            { keys: "mod+alt+1", input: { level: "heading" } },
        ]),
        focus: "any",
    } as const;

    // expect the person's keys over the declared ones, unbound ones gone, and the person's own added
    expect([
        Keybinding.of(complete, one, overrides, false),
        Keybinding.of(archive, one, overrides, false),
        Keybinding.of(pin, several, overrides, false),
        Keybinding.of(pin, several, overrides, true),
        Keybinding.of(turn, levels, overrides, false),
        Keybinding.of(star, { keybindings: [], focus: "page" }, overrides, false),
    ]).toEqual([
        [{ action: complete, key: "mod+shift+c", input: {}, focus: "page" }],
        [],
        [
            { action: pin, key: "mod+p", input: {}, focus: "any" },
            { action: pin, key: "p", input: {}, focus: "any" },
        ],
        [{ action: pin, key: "mod+o", input: {}, focus: "any" }],
        [
            { action: turn, key: "mod+alt+t", input: { level: "text" }, focus: "any" },
            { action: turn, key: "mod+alt+1", input: { level: "heading" }, focus: "any" },
            { action: turn, key: "mod+alt+q", input: { level: "quote" }, focus: "any" },
        ],
        [{ action: star, key: "s", input: {}, focus: "page" }],
    ]);
});
