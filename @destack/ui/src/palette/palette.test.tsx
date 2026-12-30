import { expect, test, vi } from "@destack/test";
import { createMemo, flush } from "@destack/view";
import { ScopeProfiler, render, stubPopovers } from "@destack/view/test";
import { CommandPalette } from "./palette.tsx";
import type { PalettePage } from "./state.ts";

test("open many entries with a few runs of each scope", () => {
    // record each scope's runs while a palette opens nine groups of fifty entries
    using profiler = new ScopeProfiler();
    const root: PalettePage = {
        id: "root",
        title: "Commands",
        icon: "command",
        groups: Array.from({ length: 9 }, (_, group) => ({
            id: `group-${String(group)}`,
            title: `Group ${String(group)}`,
            status: () => "complete",
            items: () =>
                Array.from({ length: 50 }, (_entry, index) => ({
                    id: `entry-${String(group)}-${String(index)}`,
                    title: `Entry ${String(group)} ${String(index)}`,
                    actions: [{ id: "run", title: "Run", run: () => undefined }],
                })),
        })),
    };
    stubPopovers();
    const { container } = render(() => (
        <CommandPalette
            uses={[]}
            onUsesChange={() => undefined}
            root={root}
            open
            onOpenChange={() => undefined}
        />
    ));
    flush();

    // the palette shows every entry, and every scope runs a few times, not once per entry
    expect({
        entries: container.ownerDocument.querySelectorAll("[role=option]").length,
        hot: profiler.hot(3),
    }).toEqual({ entries: 450, hot: [] });
});

test("show an excerpt with its inline nodes", async () => {
    const root: PalettePage = {
        id: "root",
        title: "Commands",
        icon: "command",
        groups: [
            {
                id: "objects",
                title: "Objects",
                status: () => "complete",
                items: () => [
                    {
                        id: "page-1",
                        title: "Launch",
                        excerpt: [
                            { text: "Formula " },
                            { node: { type: "math", value: "x" } },
                            { text: " in the plan" },
                        ],
                        actions: [{ id: "open", title: "Open", run: () => undefined }],
                    },
                ],
            },
        ],
    };
    stubPopovers();
    const { container } = render(() => (
        <CommandPalette
            uses={[]}
            onUsesChange={() => undefined}
            root={root}
            open
            onOpenChange={() => undefined}
        />
    ));
    flush();

    // show the formula between the text spans once temml loads
    await vi.waitFor(() => {
        const option = container.ownerDocument.querySelector("[role=option]");
        expect({
            text: option?.textContent,
            formulas: option?.querySelectorAll(".katex, math").length,
        }).toEqual({ text: "LaunchFormula x in the plan", formulas: 1 });
    });
});

/** The detail of an entry, once its data arrives. */
function PendingDetail(properties: { readonly answer: Promise<string> }) {
    const data = createMemo(async () => await properties.answer);

    return <p>{data()}</p>;
}

test("move the highlight while a detail loads", async () => {
    // list an object with its detail, then one whose detail loads
    const { promise: answer, resolve } = Promise.withResolvers<string>();
    const root: PalettePage = {
        id: "root",
        title: "Commands",
        icon: "command",
        groups: [
            {
                id: "found",
                title: "Found",
                status: () => "complete",
                items: () => [
                    { id: "plan", title: "Plan", actions: [], detail: () => <p>In May</p> },
                    {
                        id: "launch",
                        title: "Launch",
                        actions: [],
                        detail: () => <PendingDetail answer={answer} />,
                    },
                ],
            },
        ],
    };
    stubPopovers();
    const { container } = render(() => (
        <CommandPalette
            uses={[]}
            onUsesChange={() => undefined}
            root={root}
            open
            onOpenChange={() => undefined}
        />
    ));
    flush();
    const { ownerDocument: page } = container;
    const read = () => ({
        highlighted: page.querySelector("[role=option][aria-selected=true]")?.textContent,
        detail: page.querySelector("[data-slot=command-detail]")?.textContent,
        isBusy: page.querySelector("[data-slot=command-detail]")?.getAttribute("aria-busy"),
    });
    await vi.waitFor(() =>
        expect(read()).toEqual({ highlighted: "Plan", detail: "In May", isBusy: null }),
    );
    page.querySelector("[data-slot=command-input]")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();

    // keep the detail before until the next one arrives
    await vi.waitFor(() =>
        expect(read()).toEqual({ highlighted: "Launch", detail: "In May", isBusy: "true" }),
    );
    resolve("In June");
    await vi.waitFor(() =>
        expect(read()).toEqual({ highlighted: "Launch", detail: "In June", isBusy: null }),
    );
});
