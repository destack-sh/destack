import fileCode from "@destack/icon/phosphor/file-code";
import files from "@destack/icon/phosphor/files";
import gitBranch from "@destack/icon/phosphor/git-branch";
import magnifyingGlass from "@destack/icon/phosphor/magnifying-glass";
import puzzlePiece from "@destack/icon/phosphor/puzzle-piece";
import x from "@destack/icon/phosphor/x";
import * as style from "@destack/style";
import { font, motion, stroke, swatch } from "@destack/theme/tokens.stylex";
import { Icon } from "@destack/ui/icon";

import { typeScale } from "../../layout/type.stylex";
import { browserStyles } from "../figure/browser";
import { TrafficLights } from "../../layout/window";
import { serviceIndexOf, services } from "./service";

/** A line of the piano app's source: its code, and the service its block runs on. */
type Line = readonly [code: string, service: string | undefined];

/** The piano app's whole source, each block marked with the service that runs it. */
const LINES: readonly Line[] = [
    ["export const piece = defineObject({", "Database"],
    ['    name: "piece",', "Database"],
    ["    scope: space,", "Identity"],
    ["    fields: {", "Database"],
    ["        title: field.string(),", "Database"],
    ["        composer: field.string(),", "Database"],
    ["        bars: field.integer(),", "Database"],
    ["        total: field.integer(),", "Database"],
    ["    },", "Database"],
    ["});", "Database"],
    ["", undefined],
    ["export const practice = defineObject({", "Database"],
    ['    name: "practice",', "Database"],
    ["    scope: space,", "Identity"],
    ["    fields: {", "Database"],
    ["        piece: field.reference(piece),", "Database"],
    ["        start: field.time(),", "Database"],
    ["    },", "Database"],
    ["});", "Database"],
    ["", undefined],
    ["export const book = defineAction({", "Jobs"],
    ['    name: "practice.book",', "Jobs"],
    ["    input: { piece: current(piece), start: practice.fields.start },", "Jobs"],
    ['    call: (input) => practice.prepare("create", input),', "Jobs"],
    ["});", "Jobs"],
    ["", undefined],
    ["export default definePackage({", "Code"],
    ["    title: t`Piano`,", "Code"],
    ["    objects: [piece, practice],", "Code"],
    ["    actions: [book],", "Code"],
    ["    views: [main],", "Code"],
    ["});", "Code"],
];

/** The file the editor shows. */
const FILE = "package.ts";

/** The activity bar's views: files, search, source control, extensions. */
const ACTIVITIES = [files, magnifyingGlass, gitBranch, puzzlePiece];

/** The services the app runs on without a line of its own code. */
const BUILT_IN: readonly string[] = ["Analytics", "Messaging", "Hosting"];

/** The order the services light while the code shows, each for a few beats. */
export const LIT_ORDER: readonly number[] = [
    "Database",
    "Identity",
    "Jobs",
    "Code",
    ...BUILT_IN,
].map(serviceIndexOf);

/** Find the tokens of a line to colour: strings, keywords and calls. */
const TOKEN = /("[^"]*"|`[^`]*`|\b(?:export|const|default)\b|\b[a-zA-Z]+(?=\())/gu;

/** Draw the piano app's source in a code editor, each block lit with the service it runs on. */
export function Source(properties: {
    lit: number | undefined;
    onLight: (index: number | undefined) => void;
}) {
    return (
        <div data-component="Source" {...style.attrs(browserStyles.browser, styles.editor)}>
            {/* title bar */}
            <div {...style.attrs(styles.titleBar)}>
                <TrafficLights />
                <span {...style.attrs(styles.title)}>package.ts — piano</span>
            </div>

            {/* activity bar */}
            <div {...style.attrs(styles.activity)}>
                {ACTIVITIES.map((icon, index) => (
                    <Icon icon={icon} xstyle={[styles.activityIcon, index === 0 && styles.on]} />
                ))}
            </div>

            {/* the open file: its tab, its path, then the code a line at a time */}
            <div {...style.attrs(styles.pane)}>
                <div {...style.attrs(styles.tabs)}>
                    <span {...style.attrs(styles.tab)}>
                        <Icon icon={fileCode} xstyle={styles.ts} />
                        {FILE}
                        <Icon icon={x} xstyle={styles.dim} />
                    </span>
                </div>
                <div {...style.attrs(styles.crumbs)}>piano › src › {FILE}</div>
                <div {...style.attrs(styles.code)}>
                    {LINES.map(([code, label], index) => {
                        // light the line with its block, and tag the block's first line
                        const service = label === undefined ? undefined : serviceIndexOf(label);
                        const isLit = service !== undefined && service === properties.lit;
                        const isFirst = label !== undefined && LINES[index - 1]?.[1] !== label;

                        return (
                            <div
                                onPointerEnter={() => properties.onLight(service)}
                                onPointerLeave={() => properties.onLight(undefined)}
                                {...style.attrs(styles.line, isLit && styles.lineLit)}
                            >
                                <span {...style.attrs(styles.number)}>{index + 1}</span>
                                <span {...style.attrs(styles.text)}>{tokensOf(code)}</span>
                                {isLit && isFirst ? (
                                    <span {...style.attrs(styles.tag)}>
                                        {services[service]?.name}
                                    </span>
                                ) : undefined}
                            </div>
                        );
                    })}
                </div>
            </div>

            {/* status bar: the branch, then the services the engine runs without code of the app's own */}
            <div {...style.attrs(styles.status)}>
                <span {...style.attrs(styles.branch)}>
                    <Icon icon={gitBranch} />
                    main
                </span>
                <span>the engine runs</span>
                {BUILT_IN.map(serviceIndexOf).map((index) => (
                    <span
                        onPointerEnter={() => properties.onLight(index)}
                        onPointerLeave={() => properties.onLight(undefined)}
                        {...style.attrs(styles.chip, index === properties.lit && styles.chipLit)}
                    >
                        {services[index]?.name}
                    </span>
                ))}
                <span {...style.attrs(styles.language)}>TypeScript</span>
            </div>
        </div>
    );
}

/** Split a line of code into spans, each token coloured by its kind. */
function tokensOf(code: string) {
    return code
        .split(TOKEN)
        .map((part) =>
            part.startsWith('"') || part.startsWith("`") ? (
                <span {...style.attrs(styles.string)}>{part}</span>
            ) : /^(?:export|const|default)$/u.test(part) ? (
                <span {...style.attrs(styles.keyword)}>{part}</span>
            ) : /^[a-zA-Z]+$/u.test(part) && code.includes(`${part}(`) ? (
                <span {...style.attrs(styles.call)}>{part}</span>
            ) : (
                part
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
};

/** The source styles. */
const styles = style.create({
    editor: {
        backgroundColor: ink.editor,
        color: ink.text,
        display: "grid",
        gridTemplateColumns: "2.75rem minmax(0, 1fr)",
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

    // activity bar
    activity: {
        backgroundColor: ink.side,
        borderInlineEndColor: ink.border,
        borderInlineEndStyle: "solid",
        borderInlineEndWidth: stroke.border,
        display: "grid",
        alignContent: "start",
        justifyItems: "center",
        gap: "1rem",
        paddingBlock: "0.75rem",
    },
    activityIcon: {
        color: ink.dim,
        height: "1.375rem",
        width: "1.375rem",
    },
    on: {
        color: ink.text,
    },
    dim: {
        color: ink.dim,
    },
    ts: {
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
    chip: {
        borderColor: "color-mix(in srgb, white 45%, transparent)",
        borderRadius: "4px",
        borderStyle: "solid",
        borderWidth: stroke.border,
        paddingBlock: "0.0625rem",
        paddingInline: "0.375rem",
        transitionDuration: motion.durationShort,
        transitionProperty: "background-color, color",
        transitionTimingFunction: motion.easingStandard,
    },
    chipLit: {
        backgroundColor: ink.label,
        color: ink.status,
    },
});
