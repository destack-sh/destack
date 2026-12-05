import { t } from "@destack/locale";
import { field } from "@destack/object";
import { expect, test } from "@destack/test";
import { render } from "@solidjs/web";
import { Errored, flush } from "solid-js";
import { ComponentDefaultsContext, defineComponent } from "./component.ts";

/** A mark drawn in a weight, regular by default. */
const Mark = defineComponent({
    name: "mark",
    properties: {
        weight: field
            .enum(["regular", "light", "bold"])
            .labeled(t`Weight`)
            .default("regular"),
    },
    render: (properties) => <i>{properties.weight}</i>,
});

/** Draw marks under a theme's values for them, and read what each shows. */
function draw(values: Readonly<Record<string, string>>): string {
    const element = document.createElement("div");
    const themed = [{ package: Mark.package.name, name: "mark", values }];
    const dispose = render(
        () => (
            <Errored fallback={(error) => <b>{String(error())}</b>}>
                <ComponentDefaultsContext value={() => themed}>
                    <Mark />
                    <Mark weight={undefined} />
                    <Mark weight="bold" />
                </ComponentDefaultsContext>
                <Mark />
            </Errored>
        ),
        element,
    );
    flush();
    const text = [...element.querySelectorAll("i, b")].map((each) => each.textContent).join(",");
    dispose();

    return text;
}

test("fill properties from the theme under the caller's", () => {
    // take the theme's weight, also for an undefined one, the caller's over it, and the declared one outside a theme
    expect(draw({ weight: "light" })).toBe("light,light,bold,regular");
});

test("refuse a theme value the component does not take", () => {
    expect(draw({ weight: "heavy" })).toBe(
        `TypeError: theme default 'weight' of component '${Mark.package.name}:mark' is invalid`,
    );
});
