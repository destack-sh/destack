import { expect, test } from "@destack/test";
import { render } from "@destack/view/test";
import { createSignal, flush } from "@destack/view";
import { Icon } from "@destack/ui/icon";
import nut from "@destack/icon/core/nut";
import trash from "@destack/icon/core/trash";
import { type CoreIconName, IconDrawing } from "@destack/icon";

/** Wrap an icon body in the SVG element an icon renders, with its style's classes. */
function svg(attributes: string, body: string): string {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ${attributes} data-slot="icon" class="x2lah0s x1rh74zt">${body}</svg>`;
}

/** Wrap an icon body in the SVG element a sized icon renders, its size as its font size. */
function sized(size: string, body: string): string {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" width="1em" height="1em" aria-hidden="true" data-slot="icon" class="x2lah0s x1rh74zt xdmh292" style="--x-fontSize: ${size};">${body}</svg>`;
}

/** Close each shape element the way the DOM serialises it. */
function closed(drawing: IconDrawing): string {
    return drawing.body.replaceAll(/<(path|circle|rect|ellipse|line)([^>]*)\/>/gu, "<$1$2></$1>");
}

test("draw at 1em hidden", async () => {
    // an unlabeled icon draws its body at 1em, hidden from assistive technology
    const { container } = render(() => <Icon icon={trash} />);
    await expect
        .poll(() => container.innerHTML)
        .toBe(svg('width="1em" height="1em" aria-hidden="true"', closed(trash)));
});

test("expose a labeled icon", async () => {
    // a labeled icon is an image with the label as its accessible name
    const { container } = render(() => <Icon icon={trash} label="Delete" />);
    await expect
        .poll(() => container.innerHTML)
        .toBe(svg('width="1em" height="1em" role="img" aria-label="Delete"', closed(trash)));
});

test("size by length or pixels", async () => {
    // a size sets the font size both dimensions follow, as a CSS length or in pixels
    const { container } = render(() => (
        <>
            <Icon icon={trash} size="2rem" />
            <Icon icon={trash} size={24} />
        </>
    ));
    await expect
        .poll(() => container.innerHTML)
        .toBe(sized("2rem", closed(trash)) + sized("24px", closed(trash)));
});

test("draw passed bodies", () => {
    // passed bodies draw the icon chosen at run time
    const [isNut, setNut] = createSignal(true);
    const { container } = render(() => <Icon icon={isNut() ? nut : trash} size={16} />);
    const drawn = container.innerHTML;
    setNut(false);
    flush();
    expect([drawn, container.innerHTML]).toEqual([
        sized("16px", closed(nut)),
        sized("16px", closed(trash)),
    ]);
});

test("give each filled icon its own mask", async () => {
    // draw the same filled body twice, each masking with its own id
    const body = '<mask id="cut-lock"></mask><g mask="url(#cut-lock)"></g>';
    const { container } = render(() => (
        <>
            <Icon icon={{ body }} />
            <Icon icon={{ body }} />
        </>
    ));
    await expect.poll(() => container.querySelectorAll("svg").length).toBe(2);

    // point each icon's group at its own mask, and no two icons at the same one
    const pairs = [...container.querySelectorAll("svg")].map((icon) => [
        icon.querySelector("mask")?.id,
        icon.querySelector("g")?.getAttribute("mask"),
    ]);
    expect(pairs.map(([id, url]) => url === `url(#${String(id)})`)).toEqual([true, true]);
    expect(new Set(pairs.map(([id]) => id)).size).toBe(2);
});

test("draw a named icon's symbol", () => {
    // draw each name's symbol from its file
    const [name, setName] = createSignal<CoreIconName>("nut");
    const { container } = render(() => <Icon icon={name()} />);
    const first = container.innerHTML;
    setName("alien");
    flush();

    expect([first, container.innerHTML]).toEqual(
        (["nut", "alien"] as const).map((each) =>
            svg(
                'width="1em" height="1em" aria-hidden="true"',
                `<use href="${IconDrawing.url(each).href}#icon"></use>`,
            ),
        ),
    );
});

test("draw an app icon's symbol", () => {
    // draw the app icon from its symbol file
    const { container } = render(() => <Icon icon={{ app: "tasks" }} />);
    const url = IconDrawing.url({ app: "tasks" });

    expect(container.innerHTML).toBe(
        svg('width="1em" height="1em" aria-hidden="true"', `<use href="${url.href}#icon"></use>`),
    );
});
