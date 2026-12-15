import { expect, test } from "@destack/test";
import { Input } from "./index.ts";
import { createSignal, flush } from "@destack/view";
import { markup, render } from "@destack/view/test";

test("render a native input", () => {
    const { container } = render(() => (
        <Input type="email" name="email" placeholder="Email" required />
    ));
    expect(markup(container)).toBe(
        '<input data-slot="input" type="email" name="email" placeholder="Email" required="">',
    );
});

test("give a reference once while attributes change", () => {
    // render an input whose refusal changes after it mounts
    const [invalid, setInvalid] = createSignal<"true" | undefined>(undefined, { ownedWrite: true });
    const given: HTMLInputElement[] = [];
    render(() => <Input ref={(element) => given.push(element)} aria-invalid={invalid()} />);
    setInvalid("true");
    flush();

    expect(given.length).toBe(1);
});

test("focus when autofocused once mounted", () => {
    const { container } = render(() => <Input autofocus aria-label="Name" />);
    flush();

    expect(document.activeElement === container.querySelector("input")).toBe(true);
});
