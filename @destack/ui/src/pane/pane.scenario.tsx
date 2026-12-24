import { defineScenario } from "@destack/scenario";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, useEnvironment } from "@destack/view";
import { Button } from "../button/index.ts";
import { Icon } from "../icon/index.ts";
import { Tabs, TabsClose, tabsListVariants, TabsTitle, TabsTrigger } from "../tabs/index.ts";
import { FILES_TYPE } from "../drag/index.ts";
import {
    PANE_TYPE,
    PaneHeader,
    PaneContent,
    PaneGroup,
    PaneMove,
    PaneTab,
    usePane,
    PaneTabsList,
    Pane,
    TAB_TYPE,
} from "./index.ts";
import { type PaneChange, PaneLayout } from "@destack/view/frame/pane";
import { Overflow, OverflowMenu } from "../overflow/index.ts";

/** The styles of the examples' windows. */
const styles = style.create({
    window: {
        height: "28rem",
        borderWidth: stroke.border,
        borderColor: color.border,
        borderRadius: radius[4],
    },
    editor: {
        display: "block",
        width: "100%",
        height: "100%",
        padding: space[4],
        borderWidth: 0,
        resize: "none",
        backgroundColor: "transparent",
        color: color.foreground,
        outlineStyle: "none",
    },
    bar: {
        padding: space[2],
        paddingInline: space[4],
        borderBlockEndWidth: stroke.border,
        borderBlockEndColor: color.border,
        cursor: "grab",
    },
    tile: {
        padding: space[4],
    },
});

/** Files in panes, which split, merge and keep what is typed in them. */
export const paneEditor = defineScenario({
    of: PaneGroup,
    name: "editor",
    render: () => <Editor />,
});

/** Render files in panes. */
function Editor(): JSX.Element {
    const [layout, setLayout] = createSignal(
        PaneLayout.of(["plan.md", "tabs.tsx", "pane.tsx"], ["README.md"]),
    );

    return (
        <PaneGroup
            layout={layout()}
            onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
            href={(item) => `?file=${item.value}`}
            icon={(item) => (item.value.endsWith(".md") ? "file-text" : "file-code")}
            xstyle={styles.window}
            content={(item) => (
                <textarea
                    aria-label={item().value}
                    {...style.attributes([text.sm, styles.editor])}
                >{`// ${item().value}`}</textarea>
            )}
        />
    );
}

/** Files in panes, whose owner selects at once and saves later. */
export const paneSaved = defineScenario({
    of: PaneGroup,
    name: "saved",
    render: () => <Saved />,
});

/** Render files in panes, each change saved a moment after its selection. */
function Saved(): JSX.Element {
    // start with two panes
    const { clock } = useEnvironment();
    const [layout, setLayout] = createSignal(
        PaneLayout.of(["plan.md", "tabs.tsx", "pane.tsx"], ["README.md"]),
    );
    const change = async (made: PaneChange): Promise<void> => {
        // select the item in focus at once
        const focused = PaneLayout.selected(PaneLayout.active(PaneLayout.apply(layout(), made)));
        if (focused !== undefined) {
            setLayout((all) => PaneLayout.select(all, focused.id));
        }

        // save the change a moment later
        await clock.sleep(50);
        setLayout((all) => PaneLayout.apply(all, made));
    };

    return (
        <PaneGroup
            layout={layout()}
            onLayoutChange={change}
            href={(item) => `?file=${item.value}`}
            xstyle={styles.window}
            content={(item) => <p>{item().value}</p>}
        />
    );
}

/** Files in panes, which take more from the desktop. */
export const paneFiles = defineScenario({
    of: PaneGroup,
    name: "files",
    render: () => <Files />,
});

/** Render files in panes, and read those dropped there. */
function Files(): JSX.Element {
    // remember what each file says
    const [layout, setLayout] = createSignal(PaneLayout.of(["plan.md"]));
    const texts = new Map([["plan.md", "Drop a text file beside this one."]]);
    const open = async (move: PaneMove): Promise<void> => {
        // read each file, then open the first where it landed and the others beside it
        const files = move.items.flatMap((item) => (item.kind === "file" ? [item.file] : []));
        for (const [index, file] of files.entries()) {
            texts.set(file.name, await file.text());
            setLayout((all) =>
                PaneLayout.open(
                    all,
                    file.name,
                    index === 0 && move.place.kind !== "window" ? move.place : undefined,
                ),
            );
        }
    };

    return (
        <PaneGroup
            layout={layout()}
            onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
            onMove={(move) =>
                move.items.length === 0
                    ? setLayout((all) => PaneMove.apply(all, move))
                    : void open(move)
            }
            xstyle={styles.window}
            content={(item) => (
                <textarea aria-label={item().value} {...style.attributes([text.sm, styles.editor])}>
                    {texts.get(item().value) ?? ""}
                </textarea>
            )}
        >
            {() => <Pane accepts={[TAB_TYPE, PANE_TYPE, FILES_TYPE]} />}
        </PaneGroup>
    );
}

/** The views of a dashboard in panes without tabs. */
export const paneTiles = defineScenario({
    of: PaneGroup,
    name: "tiles",
    render: () => <Tiles />,
});

/** Render a dashboard's views. */
function Tiles(): JSX.Element {
    const [layout, setLayout] = createSignal(
        PaneLayout.open(PaneLayout.of(["Sales"], ["Visits"]), "Orders", {
            kind: "side",
            side: "bottom",
        }),
    );

    return (
        <PaneGroup
            layout={layout()}
            onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
            xstyle={styles.window}
            content={(item) => <div {...style.attrs(styles.tile)}>{item().value} today</div>}
        >
            {(pane) => (
                <Pane>
                    <PaneHeader xstyle={[text.sm, styles.bar]}>
                        {PaneLayout.selected(pane())?.value}
                    </PaneHeader>
                    <PaneContent />
                </Pane>
            )}
        </PaneGroup>
    );
}

/** Panes with tabs of one's own. */
export const paneCustom = defineScenario({
    of: PaneGroup,
    name: "custom",
    render: () => <Custom />,
});

/** Render panes with tabs of one's own. */
function Custom(): JSX.Element {
    const [layout, setLayout] = createSignal(PaneLayout.of(["one", "two"], ["three"]));
    const open = (pane: string): void => {
        setLayout((all) =>
            PaneLayout.open(
                all,
                { id: PaneLayout.freeItem(all, "new"), value: "new" },
                { kind: "item", pane },
            ),
        );
    };

    return (
        <PaneGroup
            layout={layout()}
            onLayoutChange={(change) => setLayout((all) => PaneLayout.apply(all, change))}
            xstyle={styles.window}
            content={(item) => <div {...style.attrs(styles.tile)}>{item().value}</div>}
        >
            {(pane) => (
                <Pane>
                    <Tabs state={usePane().tabs}>
                        <PaneHeader
                            render={(bar) => (
                                <Overflow
                                    {...bar}
                                    xstyle={tabsListVariants({ variant: "subtle" })}
                                />
                            )}
                        >
                            <PaneTabsList>
                                {(item) => (
                                    <PaneTab item={item()}>
                                        <TabsTrigger>
                                            <Icon icon="file" />
                                            <TabsTitle>{item().value}</TabsTitle>
                                        </TabsTrigger>
                                        <TabsClose />
                                    </PaneTab>
                                )}
                            </PaneTabsList>
                            <OverflowMenu />
                            <Button
                                isIconOnly
                                variant="ghost"
                                aria-label="New"
                                onClick={() => open(pane().id)}
                            >
                                <Icon icon="plus" />
                            </Button>
                        </PaneHeader>
                    </Tabs>
                    <PaneContent />
                </Pane>
            )}
        </PaneGroup>
    );
}
