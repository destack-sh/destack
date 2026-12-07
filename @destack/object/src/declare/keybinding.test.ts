import { Keyboard } from "@destack/locale";
import { PackageId } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { expect, test } from "@destack/test";
import { Keybinding } from "./keybinding.ts";

/** The package declaring the bound actions. */
const TASKS = PackageId.parse("package-019f7480-0000-7000-8000-000000000001");

test("choose the person's keys", () => {
    // bind keys to actions alone and to one action's input values
    const complete = { packageId: TASKS, name: "complete" };
    const archive = { packageId: TASKS, name: "archive" };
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
    const levels = Keybinding.of(turn, "any", [
        { keys: "mod+alt+0", input: { level: "text" } },
        { keys: "mod+alt+1", input: { level: "heading" } },
    ]);

    // expect the person's keys over the declared ones, unbound ones gone, and the person's own added
    expect([
        Keybinding.choose(complete, "page", Keybinding.of(complete, "page", "mod+k"), overrides),
        Keybinding.choose(archive, "page", Keybinding.of(archive, "page", "mod+k"), overrides),
        Keybinding.choose(turn, "any", levels, overrides),
        Keybinding.choose(star, "page", [], overrides),
    ]).toEqual([
        [
            {
                action: complete,
                key: ["mod+shift+c"],
                mac: ["mod+shift+c"],
                input: {},
                focus: "page",
            },
        ],
        [],
        [
            {
                action: turn,
                key: ["mod+alt+t"],
                mac: ["mod+alt+t"],
                input: { level: "text" },
                focus: "any",
            },
            {
                action: turn,
                key: ["mod+alt+1"],
                mac: ["mod+alt+1"],
                input: { level: "heading" },
                focus: "any",
            },
            {
                action: turn,
                key: ["mod+alt+q"],
                mac: ["mod+alt+q"],
                input: { level: "quote" },
                focus: "any",
            },
        ],
        [{ action: star, key: ["s"], mac: ["s"], input: {}, focus: "page" }],
    ]);
});

test("list the keys of each keyboard", () => {
    const keybindings = Keybinding.of({ packageId: TASKS, name: "pin" }, "any", {
        key: ["mod+p", "p"],
        mac: "mod+o",
    });
    const keyboards = [new Keyboard({ isCommand: false }), new Keyboard({ isCommand: true })];

    expect(
        keyboards.map((keyboard) => keybindings.map((each) => Keybinding.on(each, keyboard))),
    ).toEqual([[["mod+p", "p"]], [["mod+o"]]]);
});
