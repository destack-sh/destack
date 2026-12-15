import { expect, onTestFinished, test } from "@destack/test";
import { KeyboardDriver } from "./keyboard.ts";
import { PointerDriver } from "./pointer.ts";

test("carry held modifiers on pointer events until they are let go", () => {
    // follow the keys and clicks on a button
    const button = document.createElement("button");
    document.body.append(button);
    onTestFinished(() => button.remove());
    const seen: string[] = [];
    for (const type of ["keydown", "keyup", "pointerdown", "click"] as const) {
        button.addEventListener(type, (event) => {
            const key = event instanceof KeyboardEvent ? ` ${event.key}` : "";
            seen.push(`${type}${key} ${event.shiftKey ? "shift" : "plain"}`);
        });
    }

    // click with Shift held, then let it go and click again
    const keyboard = new KeyboardDriver(document);
    const pointer = new PointerDriver("mouse", keyboard);
    button.focus();
    keyboard.down("Shift");
    pointer.move(button, undefined);
    pointer.press();
    pointer.release();
    keyboard.up("Shift");
    pointer.press();
    pointer.release();

    // the key's own events, then a shifted click, then a plain one
    expect(seen).toEqual([
        "keydown Shift shift",
        "pointerdown shift",
        "click shift",
        "keyup Shift plain",
        "pointerdown plain",
        "click plain",
    ]);
});
