import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { expect, test } from "@destack/test";
import { ActionRegistry, type ViewMount } from "@destack/view";
import { Palette, PaletteContext } from "@destack/view/palette";
import { changed, MountRoot, render, testBrowser, testMount } from "@destack/view/test";
import { Toaster } from "../toast/index.ts";
import { PaletteWindow } from "./dialog.tsx";

/** The origin of the page of an app opened by itself. */
const ORIGIN = "http://tasks--team--example.localhost";

/** The time that the palette's frame takes to render, in milliseconds. */
const RENDER_MILLISECONDS = 2000;

test("frame Home's palette in the page of another app", async () => {
    // show the palette on the page of an app opened by itself
    const { context } = testMount(null);
    const mount: ViewMount = {
        ...testMount(null),
        context: { ...context, installation: { ...context.installation, name: "tasks" } },
        origin: (path) => ({ url: `${ORIGIN}${path}`, fetch: async () => Response.error() }),
    };
    const environment = testBrowser();
    const actions = new ActionRegistry();
    const palette = new Palette({
        actions,
        declared: [],
        localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
        navigation: environment.navigation,
    });
    const { container } = render(
        () => (
            <MountRoot mount={mount}>
                <PaletteContext value={palette}>
                    <Toaster>
                        <PaletteWindow
                            address={Palette.address(context.address, `${ORIGIN}/board`, null)}
                            opening={{ focus: null, action: null }}
                            title="Command palette"
                            onClose={() => undefined}
                        />
                    </Toaster>
                </PaletteContext>
            </MountRoot>
        ),
        { actions, environment },
    );
    const frame = () => container.querySelector("iframe");
    await changed(container, () => frame() !== null, RENDER_MILLISECONDS);

    // expect it at Home's own origin
    const { origin, pathname } = new URL(frame()?.src ?? "");
    expect([origin, pathname]).toEqual(["http://home--team--example.localhost", "/command"]);
});
