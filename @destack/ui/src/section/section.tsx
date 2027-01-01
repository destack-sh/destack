import { t } from "@destack/locale";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, size, space, weight } from "@destack/theme/tokens.stylex";
import {
    children,
    createContext,
    createEffect,
    createUniqueId,
    isServer,
    type JSX,
    Match,
    merge,
    omit,
    type QueryStatus,
    Switch,
    useContext,
    useLocale,
} from "@destack/view";
import { labeledOf } from "../button/compact.ts";
import { Loader } from "../loader/index.ts";
import { createContainer, createNarrow } from "../position/index.ts";
import { type ElementProperties, renderElement } from "../render/index.ts";
import { contentMarker } from "../card/marker.stylex.ts";

/** The styles of a section and its parts. */
const styles = style.create({
    // set the heading over the content, clear of a button beside its title
    section: {
        display: { default: "flex", ":empty": "none" },
        flexDirection: "column",
        gap: space[2],
        minWidth: 0,
    },
    // align the title, count and actions at control height, and put the description below
    header: {
        display: "flex",
        flexWrap: "wrap",
        flexShrink: 0,
        alignItems: "center",
        columnGap: space[2],
        rowGap: space[1],
        minHeight: size[2],
    },
    title: {
        margin: 0,
        fontSize: "inherit",
        fontWeight: weight.semibold,
    },
    // set the description below the title, as quiet as an item description
    description: {
        order: 1,
        flexBasis: "100%",
        marginBlock: `0 ${space[2]}`,
        marginInline: 0,
        color: color.mutedForeground,
        textWrap: "pretty",
    },
    // set one line under the title, as tall as a row
    empty: {
        margin: 0,
        paddingBlock: space[1],
        color: color.mutedForeground,
    },
    loader: {
        placeItems: "center start",
        padding: `${space[1]} 0`,
    },
    count: {
        color: color.mutedForeground,
        fontVariantNumeric: "tabular-nums",
    },
    // put the actions at the heading's end
    actions: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        marginInlineStart: "auto",
    },
});

/** The properties of a section's part, its native element's attributes included. */
export type SectionElementProperties<Element extends HTMLElement = HTMLElement> = Omit<
    JSX.HTMLAttributes<Element>,
    "class"
> &
    ElementProperties;

/** The identifier of the title the section around is labelled by, none outside a section. */
const SectionTitleContext = createContext<string | null>(null);

/** Report whether a section is around. */
export function useIsSection(): boolean {
    return useContext(SectionTitleContext) !== null;
}

/** Render a section of a page, labelled by its title: a heading, then its content. */
export function Section(properties: SectionElementProperties): JSX.Element {
    const title = createUniqueId();

    return (
        <SectionTitleContext value={title}>
            {renderElement("section", "section", { "aria-labelledby": title, ...properties }, [
                contentMarker,
                styles.section,
            ])}
        </SectionTitleContext>
    );
}

/** Render a section heading: its title, count and actions, with the description below. */
export function SectionHeader(properties: SectionElementProperties<HTMLDivElement>): JSX.Element {
    return renderElement("div", "section-header", properties, styles.header);
}

/** Render a section's title. */
export function SectionTitle(
    properties: SectionElementProperties<HTMLHeadingElement>,
): JSX.Element {
    const id = present(useContext(SectionTitleContext), "a section around the title");

    return renderElement("h2", "section-title", merge({ id }, properties), styles.title);
}

/** Render a section's description below its title. */
export function SectionDescription(
    properties: SectionElementProperties<HTMLParagraphElement>,
): JSX.Element {
    return renderElement("p", "section-description", properties, styles.description);
}

/** The properties of the message of a section with nothing in it. */
export type SectionEmptyProperties = SectionElementProperties<HTMLParagraphElement> & {
    /** Whether what the section lists is whole, "complete" for what waits for no answer. */
    readonly status: QueryStatus;
};

/** Render in one line that a section has nothing once it is whole, else what it waits for. */
export function SectionEmpty(properties: SectionEmptyProperties): JSX.Element {
    // render the line with what it tells
    const locale = useLocale();
    const rest = omit(properties, "status", "children");
    const line = (content: () => JSX.Element) =>
        renderElement("p", "section-empty", rest, [text.sm, styles.empty], {
            get children() {
                return content();
            },
        });

    return (
        <Switch fallback={line(() => properties.children)}>
            {/* Waiting for an answer, which may still bring some */}
            <Match when={properties.status === "pending"}>
                <Loader xstyle={styles.loader} />
            </Match>

            {/* Offline before the answer */}
            <Match when={properties.status === "offline"}>
                {line(() => locale().render(t`This shows once you are back online.`))}
            </Match>

            {/* Failed */}
            <Match when={properties.status === "failed"}>
                {line(() => locale().render(t`Could not load`))}
            </Match>
        </Switch>
    );
}

/** Render how many things a section has, such as `3` or `1/4`. */
export function SectionCount(properties: SectionElementProperties<HTMLSpanElement>): JSX.Element {
    return renderElement("span", "section-count", properties, styles.count);
}

/** Render the actions at a section heading's end, several as icons where room is short. */
export function SectionActions(properties: SectionElementProperties<HTMLDivElement>): JSX.Element {
    // read the actions with an icon and words
    const actions = children(() => properties.children);
    const labeled = () =>
        labeledOf(
            actions
                .toArray()
                .filter(
                    (action): action is HTMLElement => !isServer && action instanceof HTMLElement,
                ),
        );

    // hide the words of several actions in a narrow heading
    const container = createContainer();
    const isNarrow = createNarrow(container.element);
    createEffect(
        () => ({ actions: labeled(), isNarrow: isNarrow() }),
        (shown) => {
            for (const action of shown.actions) {
                action.toggleAttribute("data-compact", shown.isNarrow && shown.actions.length > 1);
            }
        },
    );

    return renderElement("div", "section-actions", omit(properties, "children"), styles.actions, {
        ref: container.attach,
        get children() {
            return actions();
        },
    });
}
