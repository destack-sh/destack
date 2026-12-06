import { expect, onTestFinished, test, vi } from "@destack/test";
import { render } from "@destack/view/test";
import { createSignal, flush } from "@destack/view";
import { ComponentDefaultsContext } from "@destack/view/declare";
import { Icon, LazyIcon } from "@destack/ui/icon";
import acorn from "@destack/icon/phosphor/acorn";
import trash from "@destack/icon/phosphor/trash";
import alarm from "@destack/icon/phosphor/alarm";
import alien from "@destack/icon/phosphor/alien";
import { IconDrawing, type IconName } from "@destack/icon";

/** The regular trash icon's body as Phosphor draws it. */
const TRASH =
    '<path d="M216,48H176V40a24,24,0,0,0-24-24H104A24,24,0,0,0,80,40v8H40a8,8,0,0,0,0,16h8V208a16,16,0,0,0,16,16H192a16,16,0,0,0,16-16V64h8a8,8,0,0,0,0-16ZM96,40a8,8,0,0,1,8-8h48a8,8,0,0,1,8,8v8H96Zm96,168H64V64H192ZM112,104v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Zm48,0v64a8,8,0,0,1-16,0V104a8,8,0,0,1,16,0Z"></path>';

/** Wrap an icon body in the SVG element an icon renders, with its style's class. */
function svg(attributes: string, body: string): string {
    return `<svg viewBox="0 0 256 256" fill="currentColor" ${attributes} data-slot="icon" class="x2lah0s">${body}</svg>`;
}

test("draw at 1em hidden", async () => {
    // an unlabeled icon draws the regular body at 1em, hidden from assistive technology
    const { container } = render(() => <Icon icon={trash} />);
    await expect
        .poll(() => container.innerHTML)
        .toBe(svg('width="1em" height="1em" aria-hidden="true"', TRASH));
});

test("expose a labeled icon", async () => {
    // a labeled icon is an image with the label as its accessible name
    const { container } = render(() => <Icon icon={trash} label="Delete" />);
    await expect
        .poll(() => container.innerHTML)
        .toBe(svg('width="1em" height="1em" role="img" aria-label="Delete"', TRASH));
});

test("draw the selected weight", async () => {
    // the bold weight draws its own body, which differs from the regular one
    const { container } = render(() => <Icon icon={trash} weight="bold" />);
    await expect
        .poll(() => container.innerHTML)
        .toBe(
            svg(
                'width="1em" height="1em" aria-hidden="true"',
                trash.bold.replace("/>", "></path>"),
            ),
        );
    expect(trash.bold).not.toBe(trash.regular);
});

test("draw the theme's weight", async () => {
    // draw a theme's light weight where the caller and a glyph leave it undefined
    const { tritonTheme } = await import("@destack/theme/declare");
    const { container } = render(() => (
        <ComponentDefaultsContext value={() => tritonTheme.components}>
            <Icon icon={trash} />
            <Icon icon={trash} weight={undefined} />
        </ComponentDefaultsContext>
    ));
    const light = svg(
        'width="1em" height="1em" aria-hidden="true"',
        trash.light.replace("/>", "></path>"),
    );
    await expect.poll(() => container.innerHTML).toBe(light + light);
});

test("size by length or units", async () => {
    // a size sets both dimensions, as a CSS length or in user units
    const { container } = render(() => (
        <>
            <Icon icon={trash} size="2rem" />
            <Icon icon={trash} size={24} />
        </>
    ));
    await expect
        .poll(() => container.innerHTML)
        .toBe(
            svg('width="2rem" height="2rem" aria-hidden="true"', TRASH) +
                svg('width="24" height="24" aria-hidden="true"', TRASH),
        );
});

test("draw passed bodies", () => {
    // passed bodies draw the icon chosen at run time
    const [isAcorn, setAcorn] = createSignal(true);
    const { container } = render(() => <Icon icon={isAcorn() ? acorn : trash} size={16} />);
    const drawn = container.innerHTML;
    setAcorn(false);
    flush();
    expect([drawn, container.innerHTML]).toEqual([
        svg('width="16" height="16" aria-hidden="true"', acorn.regular.replace("/>", "></path>")),
        svg('width="16" height="16" aria-hidden="true"', TRASH),
    ]);
});

test("reserve size until loaded", async () => {
    // load a module no other test draws first, so the body arrives on the next turn, then draw its frame at once
    await IconDrawing.load("alarm");
    const { container } = render(() => <LazyIcon name="alarm" size={32} label="Alarm" />);
    const loading = container.innerHTML;
    await expect.poll(() => container.innerHTML).not.toBe(loading);
    expect([loading, container.innerHTML]).toEqual([
        `<span data-slot="loading" aria-busy="true" style="display: contents;">${svg('width="32" height="32" role="img" aria-label="Alarm"', "")}</span>`,
        svg(
            'width="32" height="32" role="img" aria-label="Alarm"',
            alarm.regular.replaceAll("/>", "></path>"),
        ),
    ]);
});

test("report a module the page cannot load, drawing it empty", async () => {
    // fail the module's load as an offline page does, and record what the page reports
    const offline = new TypeError("module 'anchor.js' is unavailable: the page is offline");
    const load = vi.spyOn(IconDrawing, "load").mockRejectedValue(offline);
    const reported: unknown[] = [];
    const report = vi.spyOn(globalThis, "reportError").mockImplementation((error) => {
        reported.push(error);
    });
    onTestFinished(() => {
        load.mockRestore();
        report.mockRestore();
    });

    // draw the icon empty at its size once the load fails, reporting the failure once
    const { container } = render(() => <LazyIcon name="anchor" size={32} label="Anchor" />);
    await expect.poll(() => reported.length).toBe(1);
    expect([container.innerHTML, reported]).toEqual([
        svg('width="32" height="32" role="img" aria-label="Anchor"', ""),
        [offline],
    ]);
});

test("load each selected module", async () => {
    // switching the name draws the newly selected icon in the selected weight
    const [name, setName] = createSignal<IconName>("acorn");
    const { container } = render(() => <LazyIcon name={name()} weight="bold" />);
    setName("alien");
    await expect
        .poll(() => container.innerHTML)
        .toBe(
            svg(
                'width="1em" height="1em" aria-hidden="true"',
                alien.bold.replaceAll("/>", "></path>"),
            ),
        );
});
