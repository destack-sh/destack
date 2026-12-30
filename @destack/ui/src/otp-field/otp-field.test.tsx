import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { createSignal, flush, type JSX, onCleanup, Show } from "@destack/view";
import { Field, FieldLabel } from "../field/index.ts";
import { OtpField, OtpFieldGroup, OtpFieldSlot } from "./index.ts";

/** Render a four-digit code input labelled by its field, recording each change and completion. */
function drawCode(changes: string[], completions: string[]): HTMLElement {
    return render(() => (
        <Field>
            <FieldLabel>Code</FieldLabel>
            <OtpField
                maxLength={4}
                onValueChange={(value) => changes.push(value)}
                onComplete={(value) => completions.push(value)}
            >
                <OtpFieldGroup>
                    <OtpFieldSlot index={0} />
                    <OtpFieldSlot index={1} />
                    <OtpFieldSlot index={2} />
                    <OtpFieldSlot index={3} />
                </OtpFieldGroup>
            </OtpField>
        </Field>
    )).container;
}

/** Render a code input that blurs as it unmounts, as one in a closing dialog does. */
function Closing(): JSX.Element {
    let input: HTMLInputElement | undefined;
    onCleanup(() => input?.blur());

    return <OtpField maxLength={4} ref={(element) => (input = element)} />;
}

/** Type text into an input as a paste or autofill would. */
function enter(input: HTMLInputElement, text: string): void {
    input.value = text;
    input.setSelectionRange(text.length, text.length);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
}

/** Read the character each slot shows. */
function slots(container: Element): string[] {
    return [...container.querySelectorAll("[data-slot=otp-field-slot]")].map(
        (slot) => slot.textContent ?? "",
    );
}

test("offer code autofill", () => {
    const container = drawCode([], []);
    const input = container.querySelector("input");
    expect([
        input?.getAttribute("autocomplete"),
        input?.getAttribute("inputmode"),
        input?.getAttribute("maxlength"),
        container.querySelector("label")?.htmlFor === input?.id,
    ]).toEqual(["one-time-code", "numeric", "4", true]);
});

test("fill digit slots", () => {
    const changes: string[] = [];
    const completions: string[] = [];
    const container = drawCode(changes, completions);
    const input = container.querySelector("input");
    if (input !== null) {
        enter(input, "1a2");
        enter(input, "12 345");
    }
    expect([slots(container), changes, completions]).toEqual([
        ["1", "2", "3", "4"],
        ["12", "1234"],
        ["1234"],
    ]);
});

test("mark the caret slot", () => {
    const container = drawCode([], []);
    const input = container.querySelector("input");
    input?.focus();
    flush();
    if (input !== null) {
        enter(input, "7");
    }
    const active = [...container.querySelectorAll("[data-slot=otp-field-slot]")].map((slot) =>
        slot.hasAttribute("data-active"),
    );
    expect(active).toEqual([false, true, false, false]);
});

test("focus an autofocused field once mounted, after the document's first", () => {
    // spend the document's one autofocus on an earlier input that then leaves, as a refused code's field does
    const earlier = document.createElement("input");
    earlier.autofocus = true;
    document.body.append(earlier);
    earlier.focus();
    earlier.remove();
    const container = render(() => (
        <OtpField maxLength={4} autofocus>
            <OtpFieldGroup>
                <OtpFieldSlot index={0} />
            </OtpFieldGroup>
        </OtpField>
    )).container;
    flush();

    expect(document.activeElement === container.querySelector("input")).toBe(true);
});

test("unmount a focused field", () => {
    const [isShown, setShown] = createSignal(true);
    const { container } = render(() => (
        <Show when={isShown()}>
            <Closing />
        </Show>
    ));
    container.querySelector("input")?.focus();
    flush();

    // expect the field to leave without an error
    setShown(false);
    flush();
    expect(container.querySelector("input")).toBeNull();
});
