import fileCode from "@destack/icon/phosphor/file-code";
import * as style from "@destack/style";
import { color, font, motion, stroke, swatch } from "@destack/theme/tokens.stylex";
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

/** Draw the piano app's source in an editor, each block lit with the service it runs on. */
export function Source(properties: {
    lit: number | undefined;
    onLight: (index: number | undefined) => void;
}) {
    return (
        <div data-component="Source" {...style.attrs(browserStyles.browser, styles.editor)}>
            {/* the file */}
            <div {...style.attrs(styles.head)}>
                <TrafficLights />
                <Icon icon={fileCode} />
                <span>piano › src › package.ts</span>
                <span {...style.attrs(styles.quiet)}>{LINES.length} lines</span>
            </div>

            {/* the code, a line at a time */}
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
                                <span {...style.attrs(styles.tag)}>{services[service]?.name}</span>
                            ) : undefined}
                        </div>
                    );
                })}
            </div>

            {/* the services the engine runs without code of the app's own */}
            <div {...style.attrs(styles.foot)}>
                <span {...style.attrs(styles.note)}>the engine runs</span>
                {BUILT_IN.map(serviceIndexOf).map((index) => (
                    <span
                        onPointerEnter={() => properties.onLight(index)}
                        onPointerLeave={() => properties.onLight(undefined)}
                        {...style.attrs(styles.chip, index === properties.lit && styles.chipLit)}
                    >
                        {services[index]?.name}
                    </span>
                ))}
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

/** The source styles. */
const styles = style.create({
    editor: {
        gridTemplateRows: "auto minmax(0, 1fr) auto",
    },
    head: {
        alignItems: "center",
        borderBlockEndColor: color.border,
        borderBlockEndStyle: "solid",
        borderBlockEndWidth: stroke.border,
        display: "flex",
        gap: "0.5rem",
        height: "2.5rem",
        paddingInline: "0.75rem",
    },
    quiet: {
        color: color.mutedForeground,
        marginInlineStart: "auto",
    },
    note: {
        color: color.mutedForeground,
    },
    code: {
        alignContent: "start",
        display: "grid",
        fontFamily: font.code,
        fontSize: "0.75rem",
        lineHeight: 1.7,
        overflow: "hidden",
        paddingBlock: "0.75rem",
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
        backgroundColor: `color-mix(in srgb, ${swatch.accentSolid} 14%, transparent)`,
        borderInlineStartColor: swatch.accentSolid,
    },
    number: {
        color: color.mutedForeground,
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
        color: swatch.accentText,
    },
    keyword: {
        color: color.mutedForeground,
    },
    call: {
        fontWeight: 600,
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
    foot: {
        alignItems: "center",
        backgroundColor: color.muted,
        borderBlockStartColor: color.border,
        borderBlockStartStyle: "solid",
        borderBlockStartWidth: stroke.border,
        display: "flex",
        flexWrap: "wrap",
        fontSize: typeScale.label,
        gap: "0.375rem",
        paddingBlock: "0.5rem",
        paddingInline: "0.75rem",
    },
    chip: {
        borderColor: `color-mix(in srgb, ${swatch.accentSolid} 40%, transparent)`,
        borderRadius: "4px",
        borderStyle: "solid",
        borderWidth: stroke.border,
        paddingBlock: "0.125rem",
        paddingInline: "0.375rem",
        transitionDuration: motion.durationShort,
        transitionProperty: "background-color, color",
        transitionTimingFunction: motion.easingStandard,
    },
    chipLit: {
        backgroundColor: swatch.accentSolid,
        color: swatch.accentLabel,
    },
});
