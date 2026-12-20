import { expect, test, vi } from "@destack/test";
import { flush } from "@destack/view";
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
