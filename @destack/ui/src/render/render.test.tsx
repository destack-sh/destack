import * as style from "@destack/style";
import { expect, test } from "@destack/test";
import { createMemo, createSignal, flush, type JSX } from "@destack/view";
import { markup, render } from "@destack/view/test";
import {
    contentOr,
    type ElementProperties,
    mergeProperties,
    type RenderAttributes,
    type Render,
    renderElement,
    useRender,
} from "./index.ts";

/** The properties of the parts of these tests. */
type PartProperties = ElementProperties &
    Omit<JSX.HTMLAttributes<HTMLDivElement>, "class" | "style">;

/** The properties of a test part: attributes any element takes, and options only the part reads. */
const PROPERTIES = {
    id: "save",
    "aria-label": "Save note",
    "data-testid": "save",
    variant: "outline",
    disabled: true,
    children: "Save",
};

/** The styles of two test parts, one rendering the other: both set the position. */
const styles = style.create({
    outer: { position: "relative", opacity: 0.5 },
    inner: { position: "sticky", color: "red" },
    caller: { position: "sticky" },
});

/** The attributes a test part gives its element. */
const PART: RenderAttributes = { "data-slot": "button", role: "link", tabindex: 0 };

/** Render a plain part. */
function Plain(properties: PartProperties): JSX.Element {
    return renderElement("div", "plain", properties, null, { role: "note" });
}

/** Render a plain part drawn by another. */
function Nested(properties: PartProperties): JSX.Element {
    return <Plain {...properties} render={(part) => <Plain {...part} />} />;
}

test("render own or caller element", () => {
    const { container } = render(() => (
        <>
            {useRender({ render: undefined, defaultTagName: "button", part: PART, properties: {} })}
            {useRender({
                render: (attributes) => <a href="#notes" {...attributes} />,
                defaultTagName: "button",
                part: PART,
                properties: PROPERTIES,
            })}
        </>
    ));

    // leave the part's own options, such as its variant, off the caller's element
    expect(markup(container)).toBe(
        '<button data-slot="button" role="link" tabindex="0"></button>' +
            '<a href="#notes" data-slot="button" role="link" tabindex="0" id="save" aria-label="Save note" data-testid="save">Save</a>',
    );
});

test("run both handlers", () => {
    const calls: string[] = [];
    const { container } = render(() =>
        useRender({
            render: undefined,
            defaultTagName: "button",
            part: { onClick: () => calls.push("part") },
            properties: { onClick: () => calls.push("caller") },
        }),
    );
    container.querySelector("button")?.click();

    expect(calls).toEqual(["caller", "part"]);
});

test("render an element part", () => {
    const { container } = render(() => (
        <>
            {renderElement("div", "card-header", { id: "header", title: "Header" }, null)}
            {renderElement(
                "div",
                "card-header",
                { render: (part) => <section {...part} /> },
                null,
                {
                    id: "own",
                },
            )}
        </>
    ));

    expect(markup(container)).toBe(
        '<div data-slot="card-header" id="header" title="Header"></div>' +
            '<section data-slot="card-header" id="own"></section>',
    );
});

test("merge caller attributes", () => {
    const calls: string[] = [];
    const merged = mergeProperties(
        { id: "own", title: "Own", onClick: () => calls.push("part") },
        { id: "theirs", title: undefined, onClick: () => calls.push("caller") },
    );
    merged.onClick();

    // the caller's id and undefined title win, and both handlers run
    expect({ id: merged.id, title: merged.title, calls }).toEqual({
        id: "theirs",
        title: undefined,
        calls: ["caller", "part"],
    });
});

test("compose part styles", () => {
    const { container } = render(() =>
        renderElement(
            "div",
            "outer",
            {
                render: (attributes) =>
                    renderElement(
                        "span",
                        "inner",
                        { ...attributes, xstyle: styles.caller },
                        styles.inner,
                    ),
            },
            styles.outer,
        ),
    );

    // resolve the position once, the caller's sticky over the outer part's relative
    expect(container.querySelector("span")?.getAttribute("class")).toBe(
        style.attributes([styles.inner, styles.outer, styles.caller]).class,
    );
});

test("run outer handlers inside", () => {
    const ran: string[] = [];
    const { container } = render(() =>
        renderElement(
            "div",
            "outer",
            {
                render: (attributes) =>
                    renderElement(
                        "div",
                        "inner",
                        { ...attributes, render: (inner) => <li {...inner} /> },
                        null,
                    ),
            },
            null,
            {
                onPointerDown: () => void ran.push("down"),
                onContextMenu: () => void ran.push("menu"),
            },
        ),
    );
    const item = container.querySelector("li");
    item?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    item?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));

    expect(ran).toEqual(["down", "menu"]);
});

test("run every reference of lists", () => {
    const ran: string[] = [];
    const mark = (name: string) => () => void ran.push(name);
    render(() => (
        <div
            {...mergeProperties(
                { ref: [mark("part one"), [mark("part two")]] },
                { ref: [mark("caller")] },
            )}
        />
    ));

    expect(ran).toEqual(["caller", "part one", "part two"]);
});

test("run caller references", () => {
    const elements: Element[] = [];
    const { container } = render(() =>
        renderElement(
            "button",
            "button",
            {
                ref: (element: Element) => void elements.push(element),
                render: (attributes) => <a href="#notes" {...attributes} />,
            },
            [],
        ),
    );

    expect(elements).toEqual([container.querySelector("a")]);
});

test("retain content on style change", () => {
    const [isSticky, setSticky] = createSignal(false, { ownedWrite: true });
    const { container } = render(() =>
        renderElement("div", "card", {}, () => [isSticky() && styles.caller], {
            get children() {
                return <b>Note</b>;
            },
        }),
    );
    const content = container.querySelector("b");
    setSticky(true);
    flush();

    expect([
        container.querySelector("b") === content,
        container.firstElementChild?.className,
    ]).toEqual([true, style.attributes([styles.caller]).class]);
});

test("build content once", () => {
    // draw a part by others, its style reading what changes before or while it builds
    const draws: Record<string, Render> = {
        native: (part) => <i {...part} />,
        part: (part) => <Plain {...part} />,
        nested: (part) => <Nested {...part} />,
    };
    const counts = Object.entries(draws).flatMap(([name, draw]) =>
        ["before", "inside"].map((place) => {
            // read through a memo, stale as the part first reads it
            const [version, setVersion] = createSignal(0, { ownedWrite: true });
            const write = (): void => void setVersion((each) => each + 1);
            let built = 0;
            const Outer = (properties: PartProperties): JSX.Element => {
                const isOdd = createMemo(() => version() % 2 === 1);
                if (place === "before") {
                    write();
                }

                return renderElement("div", "outer", properties, () => [isOdd() && styles.caller]);
            };
            const Content = (): JSX.Element => {
                built += 1;
                if (place === "inside" && built === 1) {
                    write();
                }

                return null;
            };
            render(() => (
                <Outer render={draw}>
                    <Content />
                </Outer>
            ));
            flush();
            write();
            flush();

            return [name, place, built];
        }),
    );

    expect(counts).toEqual([
        ["native", "before", 1],
        ["native", "inside", 1],
        ["part", "before", 1],
        ["part", "inside", 1],
        ["nested", "before", 1],
        ["nested", "inside", 1],
    ]);
});

/** Render a part with content of its own. */
function Standard(properties: { readonly children?: JSX.Element }): JSX.Element {
    return <i>{contentOr(properties, () => "standard")}</i>;
}

test("draw content or nothing", () => {
    let built = 0;
    const Content = (): JSX.Element => {
        built += 1;

        return "given";
    };
    const { container } = render(() => (
        <>
            <Standard />
            <Standard>
                <Content />
            </Standard>
            <Standard children={null} />
        </>
    ));

    expect([markup(container), built]).toEqual(["<i>standard</i><i>given</i><i></i>", 1]);
});
