import { Submission } from "@destack/object/client";
import type { schema } from "@destack/schema";
import { expect, test } from "@destack/test";
import { createSignal, flush, type SettingState, Show } from "@destack/view";
import { appearance, type SettingPreview, useSettingPreview } from "@destack/view/setting";
import { render } from "@destack/view/test";
import { NO_SEARCH, SettingControl } from "./setting.tsx";

test("end a control's preview as the control goes", () => {
    // show the appearance control until hidden, reading the page's preview
    const [isShown, setShown] = createSignal(true);
    let preview: SettingPreview | undefined;
    const state: SettingState<schema.Schema> = [
        () => "system",
        () => new Submission(Promise.resolve(), Promise.resolve()),
        { current: () => "everywhere", options: ["everywhere"], move: () => Promise.resolve() },
    ];
    const { container } = render(() => {
        preview = useSettingPreview();

        return (
            <Show when={isShown()}>
                <SettingControl setting={appearance} search={NO_SEARCH} state={state} />
            </Show>
        );
    });

    // point at dark, then hide the control while pointing
    const [, , dark] = container.querySelectorAll("[role=radio]");
    dark?.dispatchEvent(new Event("pointerenter"));
    flush();
    const previewed = preview?.values();
    setShown(false);
    flush();

    // preview dark, then nothing once the control is gone
    expect([previewed, preview?.values()]).toEqual([{ appearance: "dark" }, {}]);
});
