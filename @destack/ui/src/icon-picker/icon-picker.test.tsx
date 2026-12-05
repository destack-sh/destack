import { expect, test, vi } from "@destack/test";
import { render } from "@destack/view/test";
import { flush } from "@destack/view";
import { IconPicker, IconPickerContent, IconPickerSearch } from "./index.ts";

/** Wait until a container shows an element a selector finds, flushing between looks. */
async function shown(container: HTMLElement, selector: string): Promise<HTMLElement> {
    return await vi.waitFor(() => {
        // render what the loaded data changed, then look
        flush();
        const found = container.querySelector<HTMLElement>(selector);
        if (found === null) {
            throw new TypeError(`nothing shows '${selector}'`);
        }

        return found;
    });
}

test("pick an icon by search", async () => {
    // search savings, which lists the acorn among others without category headings
    const picked: string[] = [];
    const { container } = render(() => (
        <IconPicker onIconSelect={(icon) => picked.push(icon)}>
            <IconPickerSearch value="savings" />
            <IconPickerContent />
        </IconPicker>
    ));
    (await shown(container, '[role=gridcell][aria-label="acorn"]')).click();

    expect({
        picked,
        heading: container.querySelector("[data-slot=grid-list-group-header]")?.textContent,
    }).toEqual({ picked: ["acorn"], heading: undefined });
});
