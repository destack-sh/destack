import bracketsCurly from "@destack/icon/phosphor/brackets-curly";
import caretDown from "@destack/icon/phosphor/caret-down";
import fileTs from "@destack/icon/phosphor/file-ts";
import fileTsx from "@destack/icon/phosphor/file-tsx";
import gitBranch from "@destack/icon/phosphor/git-branch";
import x from "@destack/icon/phosphor/x";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { font, motion, stroke, swatch } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";
import { createEffect, createSignal, For, Show } from "@destack/view";

import { typeScale } from "../../layout/type.stylex";
import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { PACKAGE, PIANO, type SourceFile } from "./piano";
import { serviceIndexOf, services } from "./service";

/** A row of the explorer: a folder, or a file with its source, at its depth in the tree. */
type Entry = { name: string; depth: number; file: SourceFile | undefined };

/** The explorer's rows: folders, then files, at each level as editors list them. */
const ENTRIES: readonly Entry[] = entriesOf(PIANO, "", 0);

/** The file each service opens: the one with the most of its lines, by service index. */
const OPENS: readonly (SourceFile | undefined)[] = services.map((service) => fileOf(service.label));

/** The order the services light while the code shows, each for a few beats. */
export const LIT_ORDER: readonly number[] = [
    "Database",
    "Identity",
    "Jobs",
    "Messaging",
    "Analytics",
    "Hosting",
    "Code",
].map(serviceIndexOf);

/** Find the tokens of a line to colour: strings, components, keywords and calls. */
const TOKEN =
    /("[^"]*"|`[^`]*`|<\/?[A-Z][A-Za-z]*|\b(?:import|from|export|const|default|function|return|type)\b|\b[a-zA-Z]+(?=\())/u;

/** Find the lines that are comments, coloured whole. */
const COMMENT = /^\s*(?:\/\/|\/\*\*|\*|\{\/\*)/u;

/** The lines the editor keeps above a block it scrolls to. */
const SCROLL_MARGIN = 2;

/** Draw the piano app's package in a code editor, each block lit with the service it runs on. */
export function Source(properties: {
    lit: number | undefined;
    onLight: (index: number | undefined) => void;
}) {
    // open the file of the lit service, or the file pointed at in the explorer
    const [opened, setOpened] = createSignal<SourceFile>(PACKAGE);
    const [pointed, setPointed] = createSignal<SourceFile>();
    const file = () => pointed() ?? opened();
    createEffect(
        () => (properties.lit === undefined ? undefined : OPENS[properties.lit]),
        (lit) => {
            if (lit !== undefined) {
                setOpened(lit);
            }
        },
    );

    // scroll the lit block into view, at once when the file changes
    const [code, setCode] = createSignal<HTMLElement>();
    createEffect(
        () => [code(), file(), properties.lit] as const,
        ([element, shown, lit]) => reveal(element, shown, lit),
    );

    return (
        <div data-component="Source" {...style.attrs(browserStyles.browser, styles.editor)}>
            {/* title bar */}
            <div {...style.attrs(styles.titleBar)}>
                <TrafficLights />
                <span {...style.attrs(styles.title)}>{nameOf(file())} — piano</span>
            </div>

            {/* explorer: the package's folders and files */}
            <div {...style.attrs(styles.explorer)}>
                <span {...style.attrs(styles.explorerTitle)}>Explorer</span>
                <For each={ENTRIES}>
                    {(entry) => (
                        <span
                            onPointerEnter={() => {
                                if (entry.file !== undefined) {
                                    setPointed(entry.file);
                                    properties.onLight(mainOf(entry.file));
                                }
                            }}
                            onPointerLeave={() => {
                                setPointed(undefined);
                                properties.onLight(undefined);
                            }}
                            {...style.attributes(
                                [styles.entry, entry.file === file() && styles.entryOpen],
                                { "padding-inline-start": `${0.5 + entry.depth * 0.625}rem` },
                            )}
                        >
                            <Icon
                                icon={entry.file === undefined ? caretDown : iconOf(entry.name)}
                                xstyle={[
                                    styles.entryIcon,
                                    entry.file !== undefined && styles.fileIcon,
                                ]}
                            />
                            {entry.name}
                        </span>
                    )}
                </For>
            </div>

            {/* the open file: its tab, its path, then the code a line at a time */}
            <div {...style.attrs(styles.pane)}>
                <div {...style.attrs(styles.tabs)}>
                    <span {...style.attrs(styles.tab)}>
                        <Icon icon={iconOf(nameOf(file()))} xstyle={styles.fileIcon} />
                        {nameOf(file())}
                        <Icon icon={x} xstyle={styles.dim} />
                    </span>
                </div>
                <div {...style.attrs(styles.crumbs)}>
                    {["piano", ...file().path.split("/")].join(" › ")}
                </div>
                <Show when={file()} keyed>
                    {(shown) => (
                        <div ref={setCode} {...style.attrs(styles.code)}>
                            <For each={shown.lines}>
                                {([text, label], index) => {
                                    // light the line with its block, and tag the block's first line
                                    const service =
                                        label === undefined ? undefined : serviceIndexOf(label);
                                    const name =
                                        service === undefined ? undefined : services[service]?.name;
                                    const isLit = () =>
                                        service !== undefined && service === properties.lit;
                                    const isFirst = () =>
                                        label !== undefined &&
                                        shown.lines[index() - 1]?.[1] !== label;

                                    return (
                                        <div
                                            onPointerEnter={() => properties.onLight(service)}
                                            onPointerLeave={() => properties.onLight(undefined)}
                                            {...style.attrs(styles.line, isLit() && styles.lineLit)}
                                        >
                                            <span {...style.attrs(styles.number)}>
                                                {index() + 1}
                                            </span>
                                            <span {...style.attrs(styles.text)}>
                                                {tokensOf(text)}
                                            </span>
                                            {isLit() && isFirst() ? (
                                                <span {...style.attrs(styles.tag)}>{name}</span>
                                            ) : undefined}
                                        </div>
                                    );
                                }}
                            </For>
                        </div>
                    )}
                </Show>
            </div>

            {/* status bar: the branch, then the language */}
            <div {...style.attrs(styles.status)}>
                <span {...style.attrs(styles.branch)}>
                    <Icon icon={gitBranch} />
                    main
                </span>
                <span {...style.attrs(styles.language)}>
                    {file().path.endsWith(".json") ? "JSON" : "TypeScript"}
                </span>
            </div>
        </div>
    );
}

/** List the folders and files under a folder, folders first, each sorted by name. */
function entriesOf(files: readonly SourceFile[], folder: string, depth: number): Entry[] {
    // split the files directly in the folder from the folders below it
    const below = files.filter((each) => each.path.startsWith(folder));
    const own = below.filter((each) => !each.path.slice(folder.length).includes("/"));
    const nested = below.flatMap((each) => {
        const [name, ...rest] = each.path.slice(folder.length).split("/");

        return name !== undefined && rest.length > 0 ? [name] : [];
    });
    const names = [...new Set(nested)].toSorted();

    return [
        ...names.flatMap((name) => [
            { name, depth, file: undefined },
            ...entriesOf(below, `${folder}${name}/`, depth + 1),
        ]),
        ...own
            .map((each) => ({ name: nameOf(each), depth, file: each }))
            .toSorted((left, right) => left.name.localeCompare(right.name)),
    ];
}

/** Return the file with the most lines a service runs, if any. */
function fileOf(label: string): SourceFile | undefined {
    const counted = PIANO.map((file) => ({
        file,
        count: file.lines.filter((line) => line[1] === label).length,
    })).filter((each) => each.count > 0);

    return counted.reduce<(typeof counted)[number] | undefined>(
        (best, each) => (best === undefined || each.count > best.count ? each : best),
        undefined,
    )?.file;
}

/** Return the index of the service that runs most of a file's lines. */
function mainOf(file: SourceFile): number | undefined {
    const counts = services.map(
        (service) => file.lines.filter((line) => line[1] === service.label).length,
    );
    const most = Math.max(...counts);

    return most === 0 ? undefined : counts.indexOf(most);
}

/** Return the name of a file, the last part of its path. */
function nameOf(file: SourceFile): string {
    return file.path.split("/").at(-1) ?? file.path;
}

/** Return the icon of a file by its extension. */
function iconOf(name: string) {
    return name.endsWith(".json") ? bracketsCurly : name.endsWith(".tsx") ? fileTsx : fileTs;
}

/** Scroll the code to the lit block when it is out of view, leaving a margin of lines above it. */
function reveal(element: HTMLElement | undefined, file: SourceFile, lit: number | undefined) {
    // find the first line of the lit block
    const label = lit === undefined ? undefined : services[lit]?.label;
    const index = label === undefined ? -1 : file.lines.findIndex((line) => line[1] === label);
    const last = label === undefined ? -1 : file.lines.findLastIndex((line) => line[1] === label);
    const first = element?.children.item(index);
    const end = element?.children.item(last);
    if (element === undefined || !(first instanceof HTMLElement) || !(end instanceof HTMLElement)) {
        return;
    }

    // scroll only when the block leaves the view
    const top = element.scrollTop;
    const bottom = top + element.clientHeight;
    if (first.offsetTop < top || end.offsetTop + end.offsetHeight > bottom) {
        const margin = SCROLL_MARGIN * first.offsetHeight;
        element.scrollTo({ top: Math.max(0, first.offsetTop - margin), behavior: "smooth" });
    }
}

/** Split a line of code into spans, each token coloured by its kind. */
function tokensOf(code: string) {
    // colour a comment whole
    if (COMMENT.test(code)) {
        return <span {...style.attrs(styles.comment)}>{code}</span>;
    }

    // colour each token by its kind, the text between them as is
    return code.split(TOKEN).map((part, index) =>
        index % 2 === 0 ? (
            part
        ) : part.startsWith('"') || part.startsWith("`") ? (
            <span {...style.attrs(styles.string)}>{part}</span>
        ) : part.startsWith("<") ? (
            <>
                {part.startsWith("</") ? "</" : "<"}
                <span {...style.attrs(styles.component)}>{part.replace(/^<\/?/u, "")}</span>
            </>
        ) : code.at(code.indexOf(part) + part.length) === "(" ? (
            <span {...style.attrs(styles.call)}>{part}</span>
        ) : (
            <span {...style.attrs(styles.keyword)}>{part}</span>
        ),
    );
}

/** The editor's colours, a dark theme in either appearance, as code editors ship by default. */
const ink = {
    editor: "#1f1f1f",
    side: "#181818",
    border: "#2b2b2b",
    text: "#cccccc",
    dim: "#868686",
    status: "#007acc",
    keyword: "#569cd6",
    string: "#ce9178",
    method: "#dcdcaa",
    label: "#ffffff",
    ts: "#3178c6",
    lit: "#264f78",
    hover: "#2a2d2e",
    open: "#37373d",
    comment: "#6a9955",
    component: "#4ec9b0",
};

/** Fade a file in as it opens. */
const appear = style.keyframes({
    from: { opacity: 0 },
    to: { opacity: 1 },
});

/** The source styles. */
const styles = style.create({
    editor: {
        backgroundColor: ink.editor,
        color: ink.text,
        display: "grid",
        gridTemplateColumns: "minmax(7.5rem, 28%) minmax(0, 1fr)",
        gridTemplateRows: "auto minmax(0, 1fr) auto",
        fontSize: "0.75rem",
    },
    titleBar: {
        alignItems: "center",
        backgroundColor: ink.side,
        borderBlockEndColor: ink.border,
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: stroke.border,
        display: "grid",
        gridColumn: "1 / -1",
        gridTemplateColumns: "auto 1fr auto",
        height: "2.25rem",
        paddingInline: "0.75rem",
    },
    title: {
        color: ink.dim,
        textAlign: "center",
    },

    // explorer
    explorer: {
        alignContent: "start",
        backgroundColor: ink.side,
        borderInlineEndColor: ink.border,
        borderInlineEndStyle: "solid",
        borderInlineEndWidth: stroke.border,
        display: "grid",
        overflow: "hidden",
        paddingBlockEnd: "0.5rem",
    },
    explorerTitle: {
        color: ink.dim,
        fontSize: typeScale.label,
        fontWeight: 600,
        letterSpacing: "0.04em",
        paddingBlockEnd: "0.375rem",
        paddingBlockStart: "0.625rem",
        paddingInline: "0.75rem",
        textTransform: "uppercase",
    },
    entry: {
        alignItems: "center",
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: ink.hover },
        },
        cursor: "default",
        display: "flex",
        gap: "0.375rem",
        lineHeight: 1.7,
        overflow: "hidden",
        paddingInlineEnd: "0.5rem",
        transitionDuration: motion.durationShort,
        transitionProperty: "background-color",
        transitionTimingFunction: motion.easingStandard,
        whiteSpace: "nowrap",
    },
    entryOpen: {
        backgroundColor: ink.open,
        color: ink.label,
    },
    entryIcon: {
        color: ink.dim,
        flexShrink: 0,
        height: "0.875rem",
        width: "0.875rem",
    },
    dim: {
        color: ink.dim,
    },
    fileIcon: {
        color: ink.ts,
    },

    // the open file
    pane: {
        display: "grid",
        gridTemplateRows: "auto auto minmax(0, 1fr)",
        minWidth: 0,
    },
    tabs: {
        backgroundColor: ink.side,
        display: "flex",
    },
    tab: {
        alignItems: "center",
        backgroundColor: ink.editor,
        borderBlockStartColor: ink.status,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: "1px",
        display: "flex",
        gap: "0.375rem",
        height: "2.125rem",
        paddingInline: "0.75rem",
    },
    crumbs: {
        color: ink.dim,
        paddingBlock: "0.25rem",
        paddingInline: "0.75rem",
    },
    code: {
        alignContent: "start",
        animationDuration: motion.durationMedium,
        animationName: appear,
        animationTimingFunction: motion.easingStandard,
        display: "grid",
        fontFamily: font.code,
        lineHeight: 1.7,
        overflow: "hidden",
        paddingBlockEnd: "0.75rem",
    },
    line: {
        alignItems: "center",
        borderInlineStartColor: "transparent",
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: "2px",
        display: "flex",
        gap: "1rem",
        paddingInlineEnd: "0.75rem",
        position: "relative",
        transitionDuration: motion.durationShort,
        transitionProperty: "background-color, border-color",
        transitionTimingFunction: motion.easingStandard,
        whiteSpace: "pre",
    },
    lineLit: {
        backgroundColor: ink.lit,
        borderInlineStartColor: swatch.accentSolid,
    },
    number: {
        color: ink.dim,
        flexShrink: 0,
        fontVariantNumeric: "tabular-nums",
        textAlign: "end",
        width: "2.25rem",
    },
    text: {
        flexGrow: 1,
        minWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    string: {
        color: ink.string,
    },
    comment: {
        color: ink.comment,
    },
    component: {
        color: ink.component,
    },
    keyword: {
        color: ink.keyword,
    },
    call: {
        color: ink.method,
    },
    tag: {
        backgroundColor: swatch.accentSolid,
        borderRadius: "4px",
        color: swatch.accentLabel,
        flexShrink: 0,
        fontFamily: font.text,
        fontSize: typeScale.label,
        fontWeight: 600,
        lineHeight: 1,
        paddingBlock: "0.25rem",
        paddingInline: "0.375rem",
        // float the tag over the line's end, so lighting a block moves no line
        position: "absolute",
        right: "0.75rem",
        top: "50%",
        transform: "translateY(-50%)",
    },

    // status bar
    status: {
        alignItems: "center",
        backgroundColor: ink.status,
        color: ink.label,
        display: "flex",
        flexWrap: "wrap",
        fontSize: typeScale.label,
        gap: "0.5rem",
        gridColumn: "1 / -1",
        paddingBlock: "0.25rem",
        paddingInline: "0.625rem",
    },
    branch: {
        alignItems: "center",
        display: "flex",
        gap: "0.25rem",
        marginInlineEnd: "0.5rem",
    },
    language: {
        marginInlineStart: "auto",
    },
});
