import * as style from "@destack/style";
import { surface } from "@destack/theme/surface";
import { color, icon, radius, shadow, size, space, stroke } from "@destack/theme/tokens.stylex";
import { createDeferred, createUniqueId, type JSX, omit, Show, untrack } from "@destack/view";
import type { FrameBadge } from "@destack/view/frame";
import { Button, type ButtonProperties } from "../button/index.ts";
import { CounterBadge } from "../counter-badge/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { createKeyboardInset } from "../position/index.ts";
import { type RenderAttributes, renderElement } from "../render/index.ts";
import { anchor, safeArea } from "./bands.stylex.ts";
import { type ShellElementProperties, useShell } from "./shell.tsx";

/** The height of the bar over a phone's own edge, as tall as a platform's tab bar. */
const BAR_HEIGHT = "49px";

/** The styles of a shell's bar. */
const styles = style.create({
    bar: {
        gridArea: "bar",
        // stack toasts above the bar
        anchorName: anchor.bar,
        display: "flex",
        alignItems: "center",
        justifyContent: "space-around",
        minInlineSize: 0,
        blockSize: `calc(${BAR_HEIGHT} + ${safeArea.bottom})`,
        paddingBlockEnd: safeArea.bottom,
        paddingInline: space[2],
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    // take a finger over the bar's height and an equal share of its width
    item: {
        position: "relative",
        flex: "1 1 0",
        blockSize: BAR_HEIGHT,
        minInlineSize: 0,
        borderRadius: radius[4],
        backgroundColor: "transparent",
        color: { default: color.mutedForeground, ":is([aria-current])": color.foreground },
        [icons.size]: `calc(${icon.lg} * 1.2)`,
    },
    // set the glyph on a filled plate, as the bar's one action
    primary: {
        color: color.foreground,
        "::before": {
            content: "''",
            position: "absolute",
            zIndex: -1,
            inlineSize: `calc(${size[3]} * 1.25)`,
            blockSize: size[2],
            borderRadius: radius.full,
            backgroundColor: color.card,
            boxShadow: shadow.raised,
        },
        isolation: "isolate",
    },
    // sit on the glyph's corner
    badge: {
        position: "absolute",
        insetBlockStart: space[1],
        insetInlineStart: "calc(50% + 4px)",
    },
});

/** Render the bar at the bottom of a compact shell while no keyboard or sheet covers it. */
export function ShellBar(
    properties: ShellElementProperties<HTMLElement> & {
        /** The bar's name, as screen readers list it. */
        readonly "aria-label": string;
    },
): JSX.Element {
    const shell = useShell();
    const keyboard = createKeyboardInset();

    return (
        <Show when={shell.size() === "compact" && keyboard() === 0 && !shell.isCovered()}>
            {renderElement("nav", "shell-bar", properties, [surface.page, styles.bar])}
        </Show>
    );
}

/** The properties of a bar's place or action, named by its label. */
export type ShellBarItemProperties = Omit<
    ButtonProperties,
    "isIconOnly" | "variant" | "size" | "xstyle"
> & {
    /** The name of the place or action. */
    readonly "aria-label": string;
    /** The place's address, which renders it as a link. */
    readonly href?: string | undefined;
    /** Whether the place is shown. */
    readonly active?: boolean | undefined;
    /** The badge there. */
    readonly badge?: FrameBadge | undefined;
};

/** Render a place of a shell's bar as its icon, marked while shown. */
export function ShellBarItem(properties: ShellBarItemProperties): JSX.Element {
    // render a link for an address, else a button
    const rest = omit(properties, "active", "href", "badge", "children");
    const badgeId = createUniqueId();
    const badge = createDeferred(() => properties.badge, { loadingValue: undefined });
    const link =
        untrack(() => properties.href) === undefined
            ? {}
            : {
                  render: (attributes: RenderAttributes) => (
                      <a {...attributes} href={properties.href} />
                  ),
              };

    return (
        <Button
            {...link}
            {...rest}
            isIconOnly
            variant="ghost"
            aria-current={properties.active === true ? "page" : undefined}
            aria-describedby={badge() === undefined ? undefined : badgeId}
            data-slot="shell-bar-item"
            xstyle={styles.item}
        >
            {properties.children}
            <CounterBadge id={badgeId} badge={badge()} xstyle={styles.badge} />
        </Button>
    );
}

/** Render the one action of a shell's bar, such as creating an object, on a filled plate. */
export function ShellBarAction(
    properties: Omit<ShellBarItemProperties, "href" | "active" | "badge"> &
        Pick<ButtonProperties, "xstyle">,
): JSX.Element {
    return (
        <Button
            {...properties}
            isIconOnly
            variant="ghost"
            data-slot="shell-bar-action"
            xstyle={[styles.item, styles.primary, properties.xstyle]}
        />
    );
}
