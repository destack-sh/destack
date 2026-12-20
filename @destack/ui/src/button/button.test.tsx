import { BrowserSimulation } from "@destack/environment/browser/simulation";
import { testSimulation } from "@destack/test/world";
import { expect, test } from "@destack/test";
import { createSignal, flush } from "@destack/view";
import * as style from "@destack/style";
import { Button } from "./index.ts";
import { classes, markup, render, stubPopovers } from "@destack/view/test";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { renderElement } from "../render/index.ts";

/** The styles of a part that draws a button. */
const outer = style.create({ raised: { opacity: 0.5 } });

test("render a native button", () => {
    const { container } = render(() => (
        <Button variant="outline" size="sm" type="submit" aria-label="Save note" disabled>
            Save
        </Button>
    ));
    expect(markup(container)).toBe(
        '<button data-slot="button" data-variant="outline" data-size="sm" disabled="" type="submit" aria-label="Save note">Save</button>',
    );
});

test("retain styles under a styled part", () => {
    const { container } = render(() => (
        <>
            <Button xstyle={outer.raised} />
            {renderElement(
                "div",
                "outer",
                { render: (part) => <Button {...part} /> },
                outer.raised,
            )}
        </>
    ));
    const [plain, drawn] = container.querySelectorAll("button");

    expect(drawn?.className).toBe(plain?.className);
});

test("restyle on variant change", () => {
    const [variant, setVariant] = createSignal<"default" | "destructive">("default");
    const { container } = render(() => <Button variant={variant()} />);
    const before = classes(container);
    setVariant("destructive");
    flush();

    // the button follows its variant without rendering again
    expect(classes(container)).not.toEqual(before);
    expect(markup(container)).toBe(
        '<button data-slot="button" data-variant="destructive" data-size="default" type="button"></button>',
    );
});

test("render a link as a button", () => {
    const { container } = render(() => (
        <Button
            variant="outline"
            type="submit"
            aria-label="Open notes"
            render={(part) => <a href="/notes" {...part} />}
        >
            Notes
        </Button>
    ));
    expect(markup(container)).toBe(
        '<a href="/notes" data-slot="button" data-variant="outline" data-size="default" aria-label="Open notes">Notes</a>',
    );
});

test("mark a loading button busy", async () => {
    await using simulation = testSimulation();
    const tab = new BrowserSimulation(simulation).environment("tab");
    const [isLoading, setLoading] = createSignal(true);
    const clicks: string[] = [];
    const { container } = render(
        () => (
            <Button loading={isLoading()} onClick={() => clicks.push("save")}>
                Save
            </Button>
        ),
        { environment: tab },
    );
    const button = container.querySelector("button");
    const read = () => [
        button?.getAttribute("aria-busy"),
        button?.getAttribute("aria-disabled"),
        button?.disabled,
        container.querySelector("[data-slot=spinner]") !== null,
    ];
    const pass = async (milliseconds: number) => {
        await simulation.jump(simulation.clock.now() + milliseconds);
        flush();

        return read();
    };
    button?.click();
    const atOnce = read();
    const later = await pass(200);
    setLoading(false);
    flush();
    const done = read();
    button?.click();
    const gone = await pass(400);

    // spin at once, behind the loading delay, and stop at once when the spinner never showed
    expect({ atOnce, later, done, gone, clicks }).toEqual({
        atOnce: ["true", "true", false, true],
        later: ["true", "true", false, true],
        done: [null, null, false, false],
        gone: [null, null, false, false],
        clicks: ["save"],
    });
});

test("hint icon-only buttons", () => {
    stubPopovers();
    const { container } = render(() => (
        <>
            <Button isIconOnly aria-label="Archive">
                A
            </Button>
            <Button>Save</Button>
            <Tooltip>
                <TooltipTrigger
                    render={(attributes) => <Button isIconOnly aria-label="Pin" {...attributes} />}
                />
                <TooltipContent>Pin to the top</TooltipContent>
            </Tooltip>
        </>
    ));

    // reach each button from the keyboard, reading the tooltip it shows
    const hints = [...container.querySelectorAll<HTMLElement>("button")].map((button) => {
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
        button.focus();
        flush();
        const hint = document.querySelector("[role=tooltip][data-popover-open]")?.textContent;
        button.blur();
        flush();

        return hint;
    });

    expect(hints).toEqual(["Archive", undefined, "Pin to the top"]);
});

test("focus when autofocused once mounted", () => {
    const { container } = render(() => <Button autofocus>Save</Button>);
    flush();

    expect(document.activeElement === container.querySelector("button")).toBe(true);
});
