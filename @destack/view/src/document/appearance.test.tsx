import type { ColorScheme } from "@destack/theme";
import { testSimulation } from "@destack/test/world";
import { present } from "@destack/schema";
import { expect, onTestFinished, test } from "@destack/test";
import { BrowserSimulation } from "@destack/environment/browser/simulation";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { ActionRegistry } from "../page/action.ts";
import { appearance } from "../setting/display.ts";
import { render } from "../test/dom.ts";
import { type Accessor, flush } from "../solid/reactive.ts";
import {
    AppearanceScript,
    createAppearance,
    createColorScheme,
    type LocalAppearance,
} from "./appearance.tsx";

/** Run a component in a root of a tab of its own, answering the tab. */
async function mount(
    component: () => null,
    actions = new ActionRegistry(),
): Promise<BrowserEnvironment> {
    // render in a fresh tab, and reset the root's scheme after the test
    const simulation = testSimulation();
    onTestFinished(() => simulation[Symbol.asyncDispose]());
    const tab = new BrowserSimulation(simulation).environment("tab");
    render(component, { environment: tab, actions });
    onTestFinished(() => document.documentElement.removeAttribute("style"));
    flush();

    return tab;
}

test("restore the stored appearance", () => {
    const host = document.createElement("div");
    const { unmount } = render(() => <AppearanceScript storageKey="site-appearance" />, {
        container: host,
    });

    // read the stored scheme under the key, else the default, and set it on the root
    expect(host.querySelector("script")?.innerHTML).toBe(
        'try{const a=localStorage.getItem("site-appearance")??"system";if(a==="light"||a==="dark")document.documentElement.style.colorScheme=a}catch{}',
    );
    unmount();
});

test("store and apply an appearance by its setting's action", async () => {
    const actions = new ActionRegistry();
    let local: LocalAppearance | undefined;
    const tab = await mount(() => {
        local = createAppearance({ storageKey: "site-appearance" });

        return null;
    }, actions);

    // choose dark, then return to the system's appearance
    const input = present(appearance.action.inputs[0], "the input");
    const read = () => [
        local?.appearance(),
        local?.resolvedAppearance(),
        actions.current(appearance.action, input, null),
        tab.storage.local.getItem("site-appearance"),
        document.documentElement.style.colorScheme,
    ];
    await actions.run(appearance.action, null, { value: "dark" });
    flush();
    const dark = read();
    await actions.run(appearance.action, null, { value: "system" });
    flush();
    const system = read();

    // dark is stored and set, the system's is stored but leaves the scheme to the device
    expect({ dark, system }).toEqual({
        dark: ["dark", "dark", ["dark"], "dark", "dark"],
        system: ["system", "light", ["system"], "system", "light dark"],
    });
});

test("follow a dark theme root", async () => {
    const panel = document.createElement("div");
    panel.style.colorScheme = "dark";
    document.body.append(panel);
    onTestFinished(() => panel.remove());
    let scheme: Accessor<ColorScheme> | undefined;
    await mount(() => {
        scheme = createColorScheme(() => panel);

        return null;
    });

    // resolve dark from the root's own scheme
    expect(scheme?.()).toBe("dark");
});
