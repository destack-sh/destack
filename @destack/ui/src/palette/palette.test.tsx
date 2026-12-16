import { expect, test } from "@destack/test";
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
