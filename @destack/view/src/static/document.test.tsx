import { expect, test } from "@destack/test";
import { DEFAULT_DISPLAY, type Display } from "@destack/theme";
import { destackTheme } from "@destack/theme/declare";
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { DisplayContext } from "../page/theme.ts";
import { DocumentTheme } from "./document.tsx";

/** Read the root's custom properties and scheme. */
function rootStyle(): Readonly<Record<string, string>> {
    const { style } = document.documentElement;
    const names = Array.from({ length: style.length }, (_, index) => style.item(index));

    return Object.fromEntries(names.map((name) => [name, style.getPropertyValue(name)]));
}

test("style the root by the theme in the display", () => {
    // render the root's theme in the default display, then switch the display to dark
    const [display, setDisplay] = createSignal<Display>(DEFAULT_DISPLAY);
    const dispose = render(
        () => (
            <DisplayContext value={display}>
                <DocumentTheme />
            </DisplayContext>
        ),
        document.createElement("div"),
    );
    flush();
    const shown = rootStyle();
    const dark = { ...DEFAULT_DISPLAY, appearance: "dark" } as const;
    setDisplay(dark);
    flush();
    const switched = rootStyle();
    dispose();

    // expect the theme's variables in each display, the scheme among them
    expect({ shown, switched }).toEqual({
        shown: destackTheme.variables(DEFAULT_DISPLAY),
        switched: destackTheme.variables(dark),
    });
});
