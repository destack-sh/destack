import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "./index.ts";
import { markup, render } from "@destack/view/test";

/** List whether each item of a container is open, in order. */
function opened(container: Element): boolean[] {
    return [...container.querySelectorAll("details")].map((item) => item.open);
}

test("share one name per accordion", () => {
    const { container } = render(() => (
        <Accordion defaultValue="styled">
            <AccordionItem value="accessible">
                <AccordionTrigger>Is it accessible?</AccordionTrigger>
                <AccordionContent>Yes.</AccordionContent>
            </AccordionItem>
            <AccordionItem value="styled">
                <AccordionTrigger>Is it styled?</AccordionTrigger>
                <AccordionContent>Yes.</AccordionContent>
            </AccordionItem>
        </Accordion>
    ));
    const chevron =
        '<span><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon"></svg></span>';
    expect(markup(container)).toBe(
        '<div data-slot="accordion" data-orientation="vertical">' +
            '<details data-slot="accordion-item" name="id-1" data-closed="">' +
            `<summary data-slot="accordion-trigger">Is it accessible?${chevron}</summary>` +
            '<div><div data-slot="accordion-content" data-closed="">Yes.</div></div></details>' +
            '<details data-slot="accordion-item" name="id-1" data-open="" open="">' +
            `<summary data-slot="accordion-trigger" data-panel-open="">Is it styled?${chevron}</summary>` +
            '<div><div data-slot="accordion-content" data-open="">Yes.</div></div></details></div>',
    );
});

test("leave multiple accordion items unnamed", () => {
    const { container } = render(() => (
        <Accordion multiple>
            <AccordionItem value="shipping">
                <AccordionTrigger>Shipping</AccordionTrigger>
            </AccordionItem>
        </Accordion>
    ));
    expect(container.querySelector("details")?.hasAttribute("name")).toBe(false);
});

test("open the controlled items", () => {
    const [value, setValue] = createSignal<readonly string[]>(["shipping"]);
    const { container } = render(() => (
        <Accordion multiple value={value()} onValueChange={setValue}>
            <AccordionItem value="shipping">
                <AccordionTrigger>Shipping</AccordionTrigger>
            </AccordionItem>
            <AccordionItem value="returns">
                <AccordionTrigger>Returns</AccordionTrigger>
            </AccordionItem>
        </Accordion>
    ));
    const before = opened(container);
    setValue(["returns"]);
    flush();
    expect([before, opened(container)]).toEqual([
        [true, false],
        [false, true],
    ]);
});

test("keep a disabled item closed", () => {
    const { container } = render(() => (
        <Accordion>
            <AccordionItem value="billing" disabled>
                <AccordionTrigger>Billing</AccordionTrigger>
            </AccordionItem>
        </Accordion>
    ));
    container.querySelector("summary")?.click();
    flush();
    expect([
        opened(container),
        container.querySelector("summary")?.getAttribute("aria-disabled"),
    ]).toEqual([[false], "true"]);
});
