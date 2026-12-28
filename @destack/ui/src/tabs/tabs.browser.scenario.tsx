import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { size } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX } from "@destack/view";
import { viewInteraction } from "@destack/view/scenario";
import { Tabs, TabsHeader, TabsItem, TabsList, TabsTitle, TabsTrigger } from "./index.ts";

/** The styles of the rows. */
const styles = style.create({
    narrow: { inlineSize: `calc(10 * ${size[3]})` },
    wide: { inlineSize: `calc(24 * ${size[3]})` },
});

/** The files open in the row. */
const FILES = ["plan.md", "timeline.tsx", "overflow.tsx", "tabs.tsx", "README.md"];

/** Fill the row with the tabs that fit while others hide, and leave tabs that all fit alone. */
export const tabsFill = defineScenario({
    of: Tabs,
    interaction: viewInteraction,
    name: "fill",
    parameters: {},
    render: () => <Files />,
    when: [
        {
            click: { role: "button", name: "Measure" },
            then: [{ texts: { role: "status" }, is: ["3 tabs, filled"] }],
        },
        { click: { role: "button", name: "Widen" } },
        { wait: 200 },
        {
            click: { role: "button", name: "Measure" },
            then: [{ texts: { role: "status" }, is: ["5 tabs, not filled"] }],
        },
    ],
});

/** Render a row of files, and how many of them show up to its end. */
function Files(): JSX.Element {
    // widen the row, and read it on a press
    const [isWide, setWide] = createSignal(false);
    const [read, setRead] = createSignal("");
    let row: HTMLDivElement | undefined;

    // compare the tabs' end with the start of the menu, or the end of the row
    const measure = () => {
        // read the tabs that show, and the menu
        const tabs = [...(row?.querySelectorAll<HTMLElement>("[data-slot=tabs-item]") ?? [])]
            .map((each) => each.getBoundingClientRect())
            .filter(({ width }) => width > 0);
        const menu = row
            ?.querySelector("[data-slot=overflow-menu-trigger]")
            ?.getBoundingClientRect();

        // tell whether the last tab ends beside it
        const end =
            menu === undefined || menu.width === 0
                ? (row?.getBoundingClientRect().right ?? 0)
                : menu.left;
        const gap = end - Math.max(...tabs.map(({ right }) => right));
        setRead(`${String(tabs.length)} tabs, ${gap < 16 ? "filled" : "not filled"}`);
    };

    return (
        <>
            <div
                ref={(element) => {
                    row = element;
                }}
                {...style.attrs(isWide() ? styles.wide : styles.narrow)}
            >
                <Tabs defaultValue="timeline.tsx">
                    <TabsHeader>
                        <TabsList aria-label="Files" variant="card" sizing="shrink">
                            <For each={FILES}>
                                {(file) => (
                                    <TabsItem value={file}>
                                        <TabsTrigger>
                                            <TabsTitle>{file}</TabsTitle>
                                        </TabsTrigger>
                                    </TabsItem>
                                )}
                            </For>
                        </TabsList>
                    </TabsHeader>
                </Tabs>
            </div>
            <button type="button" onClick={measure}>
                Measure
            </button>
            <button type="button" onClick={() => setWide(true)}>
                Widen
            </button>
            <output>{read()}</output>
        </>
    );
}
