import { type TextInlineNode, type TextSpan, TextValue } from "@destack/object";
import { type JsonValue, schema } from "@destack/schema";
import * as style from "@destack/style";
import { Hue } from "@destack/style";
import { Subject } from "@destack/sync";
import { swatches } from "@destack/theme/swatch";
import { color, swatch } from "@destack/theme/tokens.stylex";
import {
    type Component,
    createComponent,
    createMemo,
    For,
    type JSX,
    Show,
    untrack,
    useContext,
    useLocale,
    ObjectLookupContext,
} from "@destack/view";
import {
    ObjectChip,
    ObjectChipAvatar,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { TextContext, type TextNodeProperties } from "./context.ts";
import { textStyles } from "./flow.tsx";
import { CatalogIconName } from "@destack/icon";
import { Icon } from "../icon/index.ts";
import { TextMathNode } from "./math.tsx";

/** The addresses inside the space. */
const INSIDE = /^(?:#|\/(?!\/))/u;

/** The addresses of other sites, which open in a new tab. */
const OUTSIDE = /^https?:/iu;

/** The kit's marks, outermost first. */
const MARKS: readonly string[] = [
    "suggestion",
    "link",
    "background",
    "color",
    "bold",
    "italic",
    "underline",
    "strike",
    "code",
];

/** A date node's value: a day, or a moment with its offset. */
const DateValue = schema.string();

/** The styles of spans. */
const styles = style.create({
    // text a suggestion adds, underlined in the accent
    added: {
        color: swatch.accentText,
        textDecorationLine: "underline",
        textDecorationColor: swatch.accentSolid,
        textUnderlineOffset: "0.2em",
        backgroundColor: `color-mix(in oklab, ${swatch.accentSolid} 10%, transparent)`,
    },
    // text a suggestion removes, struck through in the destructive color
    removed: {
        color: color.mutedForeground,
        textDecorationLine: "line-through",
        textDecorationColor: swatch.destructiveSolid,
    },
    // an inline node in the muted color and its own direction
    node: {
        color: color.mutedForeground,
        unicodeBidi: "plaintext",
    },
    // an icon centred on the capitals beside it
    icon: {
        display: "inline-block",
        verticalAlign: "-0.125em",
    },
    colored: (value: string) => ({
        color: value,
    }),
});

/** Build a span's render key from its marks or node. */
export function shapeOf(span: TextSpan): string {
    return JSON.stringify("text" in span ? (span.marks ?? {}) : span.node);
}

/** Render a span: its text in its marks, or its node. */
export function TextInline(properties: {
    /** The span. */
    readonly span: TextSpan;
}): JSX.Element {
    // render a node by the app's component, else by type
    const { components, editing } = useContext(TextContext);
    const lookup = useContext(ObjectLookupContext);
    const span = untrack(() => properties.span);
    if (!("text" in span)) {
        const node = () => (
            <InlineNode
                node={span.node}
                component={untrack(() => components().nodes?.[span.node.type])}
                hasLookup={lookup !== null}
            />
        );

        return editing.isEditing ? (
            <span data-node="" contenteditable="false">
                {node()}
            </span>
        ) : (
            node()
        );
    }

    // wrap the text in its marks, outermost first
    const characters = () => ("text" in properties.span ? properties.span.text : "");
    const marks = MARKS.filter((type) => span.marks?.[type] !== undefined);
    const others = Object.keys(span.marks ?? {}).filter((type) => !MARKS.includes(type));
    const drawn = [...others, ...marks].reduceRight<() => JSX.Element>(
        (inner, type) => () => (
            <Mark type={type} value={span.marks?.[type] ?? null}>
                {inner()}
            </Mark>
        ),
        () => <Stretches text={characters()} />,
    );

    return drawn();
}

/** Render an inline node by the app's component, else by type. */
function InlineNode(properties: {
    /** The node. */
    readonly node: TextInlineNode;
    /** The app's component for the type, undefined for none. */
    readonly component: Component<TextNodeProperties> | undefined;
    /** Whether mentions can look up objects. */
    readonly hasLookup: boolean;
}): JSX.Element {
    const { node, component, hasLookup } = untrack(() => properties);
    const { type, value } = node;

    // render by the app's component, else by type
    if (component !== undefined) {
        return createComponent(component, { value });
    } else if (type === "mention" && hasLookup) {
        return (
            <ObjectChip reference={Subject.object(Subject.parse(value))}>
                <ObjectChipTrigger>
                    <ObjectChipAvatar />
                    <ObjectChipTitle />
                </ObjectChipTrigger>
                <ObjectChipPreview />
            </ObjectChip>
        );
    } else if (type === "date") {
        return <TextDateNode value={DateValue.parse(value)} />;
    } else if (type === "math") {
        return <TextMathNode value={value} />;
    } else if (type === "icon") {
        return <TextIconNode icon={CatalogIconName.parse(value)} />;
    } else {
        return `@${type}`;
    }
}

/** Render an icon in the size and color of the text, named for readers of the text alone. */
function TextIconNode(properties: {
    /** The icon. */
    readonly icon: CatalogIconName;
}): JSX.Element {
    return (
        <Icon
            icon={properties.icon}
            label={CatalogIconName.words(properties.icon)}
            size="1em"
            xstyle={styles.icon}
        />
    );
}

/** Render a date, or a moment in the reader's time zone. */
function TextDateNode(properties: {
    /** The day, or the moment with its offset. */
    readonly value: string;
}): JSX.Element {
    const locale = useLocale();
    const written = () => {
        const isDay = !properties.value.includes("T");
        const format = new Intl.DateTimeFormat(
            locale().tag,
            isDay
                ? { dateStyle: "medium", timeZone: "UTC" }
                : { dateStyle: "medium", timeStyle: "short" },
        );

        return format.format(new Date(isDay ? `${properties.value}T00:00:00Z` : properties.value));
    };

    return (
        <time {...style.attrs(styles.node)} datetime={properties.value}>
            {written()}
        </time>
    );
}

/** A stretch of text and its reveal. */
interface Stretch {
    /** The text. */
    readonly text: string;
    /** Whether it shows at once, fades in, or waits for its line. */
    readonly entry: "shown" | "fading" | "waiting";
}

/** Render text that grows at its end. */
function Stretches(properties: {
    /** The text. */
    readonly text: string;
}): JSX.Element {
    // append new stretches, and start over on a change
    const { reveal, editing } = useContext(TextContext);
    const stretches = createMemo<readonly Stretch[]>((before = []) => {
        // reuse the stretches of unchanged text
        const shown = before.map((stretch) => stretch.text).join("");
        const characters = properties.text;
        if (characters === shown) {
            return before;
        }

        // split waiting text into words
        const isGrowing = characters.startsWith(shown);
        const added = isGrowing ? characters.slice(shown.length) : characters;
        const isWaiting = reveal.isWaiting();
        const entry = isWaiting ? "waiting" : reveal.isFading() ? "fading" : "shown";
        const words = isWaiting ? (added.match(/\S+\s*|\s+/gu) ?? []) : [added];

        return [
            ...(isGrowing ? before : []),
            ...words.map((word) => ({ text: word, entry }) as const),
        ];
    });

    return (
        <Show when={!editing.isEditing} fallback={<Breaks text={properties.text} />}>
            <For each={stretches()}>
                {(stretch) =>
                    stretch.entry === "shown" ? (
                        <Breaks text={stretch.text} />
                    ) : (
                        <span
                            data-slot="text-stretch"
                            ref={(element) => {
                                if (stretch.entry === "waiting") {
                                    reveal.add(element);
                                }
                            }}
                            {...style.attrs(
                                stretch.entry === "waiting"
                                    ? textStyles.waiting
                                    : textStyles.fading,
                            )}
                        >
                            <Breaks text={stretch.text} />
                        </span>
                    )
                }
            </For>
        </Show>
    );
}

/** Render text with its line breaks, as written while editing, so each stays a character. */
function Breaks(properties: {
    /** The text. */
    readonly text: string;
}): JSX.Element {
    const { editing } = useContext(TextContext);

    return (
        <Show when={!editing.isEditing} fallback={properties.text}>
            <For each={properties.text.split("\n")}>
                {(line, index) => (
                    <>
                        <Show when={index() > 0}>
                            <br />
                        </Show>
                        {line}
                    </>
                )}
            </For>
        </Show>
    );
}

/** Render a mark around text, by the app's component if any. */
function Mark(properties: {
    /** The mark's type. */
    readonly type: string;
    /** The mark's value. */
    readonly value: JsonValue;
    /** The text. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the type's component
    const { components } = useContext(TextContext);
    const type = untrack(() => properties.type);
    const component = untrack(() => components().marks?.[type]);
    const hue = () => Hue.parse(properties.value);

    // render by the app's component, else by type
    if (component !== undefined) {
        return createComponent(component, {
            get value() {
                return properties.value;
            },
            get children() {
                return properties.children;
            },
        });
    }
    switch (type) {
        case "bold":
            return <strong>{properties.children}</strong>;
        case "italic":
            return <em>{properties.children}</em>;
        case "underline":
            return <u>{properties.children}</u>;
        case "strike":
            return <s>{properties.children}</s>;
        case "code":
            return <code>{properties.children}</code>;
        case "color":
            return (
                <span {...style.attrs(styles.colored(swatches[hue()].text))}>
                    {properties.children}
                </span>
            );
        case "background":
            return (
                <mark
                    {...style.attrs(
                        textStyles.tinted(swatches[hue()].tint),
                        styles.colored(swatches[hue()].tintText),
                    )}
                >
                    {properties.children}
                </mark>
            );
        case "suggestion":
            return TextValue.suggestion.parse(properties.value).kind === "delete" ? (
                <del data-suggestion="delete" {...style.attrs(styles.removed)}>
                    {properties.children}
                </del>
            ) : (
                <ins data-suggestion="insert" {...style.attrs(styles.added)}>
                    {properties.children}
                </ins>
            );
        case "link":
            return (
                <TextLinkMark href={TextValue.link.parse(properties.value).href}>
                    {properties.children}
                </TextLinkMark>
            );
        default:
            return properties.children;
    }
}

/** Render a link to a safe address, else plain text. */
export function TextLinkMark(properties: {
    /** The address. */
    readonly href: string;
    /** The text. */
    readonly children: JSX.Element;
}): JSX.Element {
    return (
        <Show
            when={
                INSIDE.test(properties.href) ||
                TextValue.link.safeParse({ href: properties.href }).success
            }
            fallback={properties.children}
        >
            <a
                href={properties.href}
                {...(OUTSIDE.test(properties.href)
                    ? { target: "_blank", rel: "noopener noreferrer" }
                    : {})}
            >
                {properties.children}
            </a>
        </Show>
    );
}

/** Read the plain text of spans. */
export function plainOf(spans: readonly TextSpan[]): string {
    return spans.map((span) => ("text" in span ? span.text : "")).join("");
}
