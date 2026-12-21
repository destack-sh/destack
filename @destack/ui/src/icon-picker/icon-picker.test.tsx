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
    // search savings, which lists the nut among others without category headings
    const picked: string[] = [];
    const { container } = render(() => (
        <IconPicker onIconSelect={(icon) => picked.push(icon)}>
            <IconPickerSearch value="savings" />
            <IconPickerContent />
        </IconPicker>
    ));
    (await shown(container, '[role=gridcell][aria-label="nut"]')).click();

    expect({
        picked,
        heading: container.querySelector("[data-slot=grid-list-group-header]")?.textContent,
    }).toEqual({ picked: ["nut"], heading: undefined });
});

test("find a brand's logo and our drawing of it by its name", async () => {
    // search a brand and list the names shown
    const { container } = render(() => (
        <IconPicker onIconSelect={() => undefined}>
            <IconPickerSearch value="github" />
            <IconPickerContent />
        </IconPicker>
    ));
    await shown(container, '[role=gridcell][aria-label="logo/github"]');
    const names = [...container.querySelectorAll("[role=gridcell]")].map((cell) =>
        cell.getAttribute("aria-label"),
    );

    expect(names.filter((name) => name === "logo/github" || name === "brand-github")).toEqual([
        "logo/github",
        "brand-github",
    ]);
});
