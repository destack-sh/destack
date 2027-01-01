import type { IconName } from "@destack/icon";
import type { Message } from "@destack/locale";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, weight } from "@destack/theme/tokens.stylex";
import { Avatar, AvatarFallback } from "@destack/ui/avatar";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { Reaction, ReactionGroup } from "@destack/ui/reaction";
import { createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { Portrait } from "../home/figure/portrait";
import { useDemo } from "./demo";
import {
    CATEGORIES,
    type Category,
    type Contact,
    type Ingredient,
    PRIORITIES,
    type Priority,
    type SpaceObject,
    TASK_STATES,
    type TaskState,
    type Topic,
    TOPICS,
    TYPES,
} from "./object";
import { windows } from "./window.stylex";

/** Draw an action of an app's header, its label dropped in a narrow window. */
export function AppAction(properties: {
    readonly icon: IconName;
    readonly label: Message;
    readonly onClick: () => void;
}) {
    const locale = useLocale();

    return (
        <Button
            data-note="action"
            size="sm"
            variant="ghost"
            aria-label={locale().render(properties.label)}
            onClick={() => properties.onClick()}
        >
            <Icon icon={properties.icon} />
            <span {...style.attrs(part.wide)}>{locale().render(properties.label)}</span>
        </Button>
    );
}

/** Draw a scrolling list of rows. */
export function RowList(properties: { readonly children: JSX.Element }) {
    return <div {...style.attrs(styles.list)}>{properties.children}</div>;
}

/** Draw the heading of a group of rows, with its count. */
export function RowGroup(properties: {
    readonly count?: number | string;
    readonly icon?: JSX.Element;
    readonly children: JSX.Element;
}) {
    return (
        <div {...style.attrs(text.sm, styles.group)}>
            {properties.icon}
            <span>{properties.children}</span>
            <span {...style.attrs(styles.quiet)}>{properties.count}</span>
        </div>
    );
}

/** Draw the band over a group of rows, which folds them. */
export function RowBand(properties: {
    readonly name: string;
    readonly icon: JSX.Element;
    readonly count: number;
    readonly isOpen: boolean;
    readonly onOpenChange: (isOpen: boolean) => void;
    readonly children: JSX.Element;
}) {
    return (
        <button
            type="button"
            data-band={properties.name}
            aria-expanded={properties.isOpen ? "true" : "false"}
            onClick={() => properties.onOpenChange(!properties.isOpen)}
            {...style.attrs(text.sm, state.focus, styles.band)}
        >
            <Icon
                icon={properties.isOpen ? "chevron-down" : "chevron-right"}
                xstyle={styles.quiet}
            />
            {properties.icon}
            <span>{properties.children}</span>
            <span {...style.attrs(styles.quiet, styles.count)}>{properties.count}</span>
        </button>
    );
}

/** Draw a row that opens an object. */
export function ObjectRow(properties: {
    readonly object: SpaceObject;
    readonly children: JSX.Element;
}) {
    const demo = useDemo();

    return (
        <button
            type="button"
            data-object={properties.object.id}
            aria-current={demo().opened() === properties.object.id ? "true" : undefined}
            onClick={() => demo().open(properties.object)}
            {...style.attrs(text.sm, state.focus, styles.row)}
        >
            {properties.children}
        </button>
    );
}

/** Draw an object as a chip that opens it: its icon, then its underlined title. */
export function ObjectChip(properties: { readonly object: SpaceObject }) {
    const demo = useDemo();

    return (
        <button
            type="button"
            data-chip={properties.object.id}
            onClick={() => demo().open(properties.object)}
            {...style.attrs(state.focus, styles.chip)}
        >
            <ChipLabel icon={iconOf(properties.object)} hue={TYPES[properties.object.type].hue}>
                {properties.object.title}
            </ChipLabel>
        </button>
    );
}

/** Draw the icon and the underlined label of a chip. */
function ChipLabel(properties: {
    readonly icon: IconName;
    readonly hue: Hue;
    readonly children: JSX.Element;
}) {
    return (
        <span {...style.attrs(styles.label)}>
            <span {...style.attrs(styles.glyph(swatches[properties.hue].mark))}>
                <Icon icon={properties.icon} size={14} />
            </span>
            <span {...style.attrs(styles.underlined)}>{properties.children}</span>
        </span>
    );
}

/** Read the icon of an object: an assistant's logo, else its type's. */
export function iconOf(object: SpaceObject): IconName {
    return object.type === "contact" && object.mark !== null
        ? object.mark
        : TYPES[object.type].icon;
}

/** Draw a contact's avatar: your portrait, an assistant's logo, or the initial of a name. */
export function Face(properties: {
    readonly contact: Pick<Contact, "id" | "title" | "hue"> & Partial<Pick<Contact, "mark">>;
}) {
    return (
        <Show when={properties.contact.id !== "florian"} fallback={<Portrait size="sm" />}>
            <Avatar size="sm" color={properties.contact.hue}>
                <AvatarFallback>
                    <Show
                        when={properties.contact.mark}
                        fallback={properties.contact.title.slice(0, 1)}
                    >
                        {(mark) => <Icon icon={mark()} />}
                    </Show>
                </AvatarFallback>
            </Avatar>
        </Show>
    );
}

/** Draw a contact's avatar by the contact's identifier. */
export function ContactFace(properties: { readonly id: string }) {
    const demo = useDemo();

    return (
        <Show when={demo().space.contacts.find(properties.id)}>
            {(contact) => <Face contact={contact()} />}
        </Show>
    );
}

/** Draw the icon of a task's state in its hue. */
export function StateIcon(properties: { readonly state: TaskState }) {
    const shown = () => TASK_STATES[properties.state];
    const mark = () => {
        const { hue } = shown();

        return hue === null ? color.mutedForeground : swatches[hue].mark;
    };

    return (
        <span {...style.attrs(styles.glyph(mark()))}>
            <Icon icon={shown().icon} />
        </span>
    );
}

/** Draw the icon of a priority. */
export function PriorityIcon(properties: { readonly priority: Priority }) {
    const shown = () => PRIORITIES[properties.priority];
    const mark = () => {
        const { hue } = shown();

        return hue === null ? color.mutedForeground : swatches[hue].mark;
    };

    return (
        <span {...style.attrs(styles.glyph(mark()))}>
            <Icon icon={shown().icon} />
        </span>
    );
}

/** Draw the icon of a topic in its hue. */
export function TopicIcon(properties: { readonly topic: Topic }) {
    return (
        <span {...style.attrs(styles.glyph(swatches[TOPICS[properties.topic].hue].mark))}>
            <Icon icon={TOPICS[properties.topic].icon} />
        </span>
    );
}

/** Draw the icon of a category on its hue. */
export function CategoryIcon(properties: { readonly category: Category }) {
    const shown = () => CATEGORIES[properties.category];

    return (
        <span
            {...style.attrs(styles.badge(swatches[shown().hue].tint, swatches[shown().hue].text))}
        >
            <Icon icon={shown().icon} size={14} />
        </span>
    );
}

/** Write how much of an ingredient some people need. */
export function Amount(properties: { readonly ingredient: Ingredient; readonly people: number }) {
    const locale = useLocale();
    const written = () => {
        const { amount, unit } = properties.ingredient;

        return locale().number(
            amount * properties.people,
            unit === null
                ? { maximumFractionDigits: 1 }
                : { style: "unit", unit, unitDisplay: "short", maximumFractionDigits: 0 },
        );
    };

    return <>{written()}</>;
}

/** Draw a topic as a tag: a dot in its hue, then its name. */
export function TopicTag(properties: { readonly topic: Topic }) {
    const locale = useLocale();

    return (
        <span data-tag={properties.topic} {...style.attrs(text.xs, styles.tag)}>
            <span {...style.attrs(styles.dot(swatches[TOPICS[properties.topic].hue].mark))} />
            {locale().render(TOPICS[properties.topic].label)}
        </span>
    );
}

/** Draw the reactions to a comment, which the reader joins with a press. */
export function Reactions(properties: { readonly reactions: Readonly<Record<string, number>> }) {
    // remember the reader's own reactions
    const [own, setOwn] = createSignal<ReadonlySet<string>>(new Set());
    const toggle = (emoji: string, isAdded: boolean) =>
        setOwn((all) =>
            isAdded ? new Set([...all, emoji]) : new Set([...all].filter((each) => each !== emoji)),
        );

    return (
        <Show when={Object.keys(properties.reactions).length > 0}>
            <ReactionGroup>
                <For each={Object.entries(properties.reactions)}>
                    {([emoji, count]) => (
                        <Reaction
                            emoji={emoji}
                            count={count + (own().has(emoji) ? 1 : 0)}
                            pressed={own().has(emoji)}
                            onPressedChange={(isAdded) => toggle(emoji, isAdded)}
                        />
                    )}
                </For>
            </ReactionGroup>
        </Show>
    );
}

/** Draw who is in an app with you, as faces. */
export function People(properties: { readonly ids: readonly string[] }) {
    return (
        <span data-note="people" {...style.attrs(styles.people)}>
            <For each={properties.ids}>{(id) => <ContactFace id={id} />}</For>
        </span>
    );
}

/** The styles the apps share. */
export const part = style.create({
    quiet: { color: color.mutedForeground },
    line: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
    grow: { flexGrow: 1 },
    end: { marginInlineStart: "auto" },
    fixed: { flexShrink: 0 },
    tiles: {
        display: "grid",
        gap: space[2],
        gridTemplateColumns: {
            default: "repeat(6, minmax(0, 1fr))",
            [windows.narrow]: "repeat(4, minmax(0, 1fr))",
        },
    },
    tile: {
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "grid",
        justifyItems: "center",
        padding: 0,
    },
    // show the whole title
    whole: { maxInlineSize: "100%" },
    wide: { display: { default: "inline", [windows.narrow]: "none" } },
    fill: { flexGrow: 1, minHeight: 0 },
});

/** The styles of the shared parts. */
const styles = style.create({
    people: { display: "flex", gap: space[1] },
    list: {
        flexGrow: 1,
        minHeight: 0,
        overflowY: "auto",
        paddingBlockEnd: space[5],
        paddingInline: space[2],
    },
    group: {
        alignItems: "center",
        display: "flex",
        fontWeight: weight.medium,
        gap: space[2],
        minBlockSize: "2.25rem",
        paddingInline: space[2],
    },
    quiet: { color: color.mutedForeground },
    count: { fontVariantNumeric: "tabular-nums", fontWeight: weight.regular },
    // draw the group's name on a band a shade off the page
    band: {
        alignItems: "center",
        backgroundColor: `color-mix(in oklab, ${color.muted} 60%, transparent)`,
        borderRadius: radius[4],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        fontWeight: weight.medium,
        gap: space[2],
        inlineSize: "100%",
        marginBlock: space[1],
        minBlockSize: "2rem",
        paddingInline: space[2],
        textAlign: "start",
    },
    tag: {
        alignItems: "center",
        borderColor: color.border,
        borderRadius: radius.full,
        borderStyle: "solid",
        borderWidth: stroke.border,
        display: "inline-flex",
        flexShrink: 0,
        gap: space[1],
        paddingBlock: 1,
        paddingInline: space[2],
        whiteSpace: "nowrap",
    },
    badge: (backgroundColor: string, ink: string) => ({
        alignItems: "center",
        backgroundColor,
        blockSize: "1.5rem",
        borderRadius: radius[3],
        color: ink,
        display: "inline-flex",
        flexShrink: 0,
        inlineSize: "1.5rem",
        justifyContent: "center",
    }),
    dot: (mark: string) => ({
        backgroundColor: mark,
        blockSize: "0.5rem",
        borderRadius: radius.full,
        inlineSize: "0.5rem",
    }),
    row: {
        alignItems: "center",
        backgroundColor: {
            default: "transparent",
            ":is([aria-current])": color.muted,
            ":hover": { default: null, [media.hover]: color.muted },
        },
        borderRadius: radius[3],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "flex",
        gap: space[3],
        minBlockSize: "2.125rem",
        paddingInline: space[2],
        textAlign: "start",
        width: "100%",
    },
    chip: {
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
        },
        borderRadius: radius[2],
        borderWidth: 0,
        color: "inherit",
        cursor: "pointer",
        display: "inline-block",
        font: "inherit",
        maxWidth: "100%",
        padding: 0,
        verticalAlign: "bottom",
        textAlign: "start",
    },
    label: {
        alignItems: "baseline",
        display: "inline-flex",
        minWidth: 0,
        gap: "0.25em",
        maxWidth: "100%",
    },
    glyph: (mark: string) => ({
        alignSelf: "center",
        color: mark,
        display: "inline-flex",
        flexShrink: 0,
    }),
    underlined: {
        minWidth: 0,
        overflow: "hidden",
        textDecorationColor: color.border,
        textDecorationLine: "underline",
        textOverflow: "ellipsis",
        textUnderlineOffset: "0.2em",
        whiteSpace: "nowrap",
    },
});
