import { expect, test } from "@destack/test";
import { createRoot } from "@destack/view";
import { controlOf, OpenState } from "./index.ts";

test("create or take a control", () => {
    // ask with a control, without, and with each property of an open state beside it
    const given = { name: "given" };
    const made = { name: "made" };
    const refused = [{ open: false }, { defaultOpen: true }, { onOpenChange: () => undefined }].map(
        (properties) => () => controlOf({ control: given, ...properties }, () => made),
    );

    expect([
        controlOf({ control: given }, () => made),
        controlOf({ open: true }, () => made),
    ]).toEqual([given, made]);
    for (const refuse of refused) {
        expect(refuse).toThrow(
            new TypeError("an overlay given a control leaves its open state to it"),
        );
    }
});

/** Rendered content that is an accessor, as a component's content can be. */
function rendered(): string {
    return "live";
}

test("call content that asks for the payload, and leave rendered content live", () => {
    // render an accessor and a function of the payload
    const [content, asked] = createRoot((dispose) => {
        const state = new OpenState<string>({ open: true }, "overlay");
        const result = [
            state.render(rendered),
            state.render((payload) => `payload ${String(payload())}`),
        ];
        dispose();

        return result;
    });

    // expect the accessor itself back, so its changes still reach the page
    expect([content, asked]).toEqual([rendered, "payload undefined"]);
});
