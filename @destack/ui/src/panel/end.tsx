import * as style from "@destack/style";
import { AsyncBoundary } from "../boundary/index.ts";
import { text } from "@destack/theme/text";
import { color, size, space } from "@destack/theme/tokens.stylex";
import { type JSX, type Presence, Show, useLocale } from "@destack/view";
import { type FrameBadge } from "@destack/view/frame";
import { CounterBadge } from "../counter-badge/index.ts";
import { PresenceFaces } from "../object-presence/index.ts";

/** The most faces an entry shows before counting the rest. */
const SHOWN = 2;

/** The styles of an entry's end. */
const styles = style.create({
    // stand at the entry's end
    end: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        flexShrink: 0,
        marginInlineStart: "auto",
    },
    // center a dot where a number stands
    badge: {
        display: "grid",
        placeItems: "center",
        minInlineSize: space[4],
    },
    // use a quieter color than a badge
    count: {
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
        // center a digit like a badge
        minInlineSize: space[4],
        textAlign: "center",
    },
    // leave the button its room
    beside: {
        marginInlineEnd: size[1],
    },
});

/** Render the people on an entry's objects and their badge, at the entry's end. */
export function PanelMenuEnd(properties: {
    /** The other presences on the objects. */
    readonly presences: readonly Presence[];
    /** The badge on the objects, absent without one. */
    readonly badge: FrameBadge | undefined;
    /** The number of objects the entry lists. */
    readonly count?: number | undefined;
    /** Whether a button stands at the entry's end, false by default. */
    readonly isBesideAction?: boolean;
}): JSX.Element {
    const locale = useLocale();

    return (
        <span
            data-slot="panel-menu-end"
            {...style.attrs(styles.end, properties.isBesideAction === true && styles.beside)}
        >
            <AsyncBoundary fallback={null}>
                <PresenceFaces presences={properties.presences} limit={SHOWN} size="xs" />
                <Show when={properties.count}>
                    {(count) => (
                        <span data-slot="panel-menu-count" {...style.attrs(text.xs, styles.count)}>
                            {locale().count(count())}
                        </span>
                    )}
                </Show>
                <Show when={properties.badge}>
                    <span {...style.attrs(styles.badge)}>
                        <CounterBadge badge={properties.badge} />
                    </span>
                </Show>
            </AsyncBoundary>
        </span>
    );
}
