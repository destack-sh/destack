import { swatches } from "@destack/theme/swatch";
import { principal } from "@destack/access";
import * as style from "@destack/style";
import { icon, radius } from "@destack/theme/tokens.stylex";
import { type Choice, type Icon, type ObjectAppearance, Presentation } from "@destack/object";
import type { SwatchName } from "@destack/style";
import { ObjectReference, Subject } from "@destack/sync";
import {
    createMemo,
    type JSX,
    Match,
    ObjectLookupContext,
    Show,
    Switch,
    useContext,
    useObject,
} from "@destack/view";
import { ObjectAvatar } from "../avatar/index.ts";
import { Emblem } from "../emblem/index.ts";
import { Glyph, GlyphValue } from "../glyph/index.ts";
import { icons } from "../icon/icons.stylex.ts";

/** The styles of an icon and of its color. */
const styles = style.create({
    // take its container's size and color, else those of the text around it, as icons do
    glyph: {
        color: "inherit",
        width: "1em",
        height: "1em",
        fontSize: icons.size,
    },
    hue: (fill: string) => ({
        color: fill,
    }),
    // fill an icon's square, so a dot lines up with icons beside it
    slot: {
        display: "inline-grid",
        placeItems: "center",
        flexShrink: 0,
        width: "1em",
        height: "1em",
        fontSize: icons.size,
    },
    // cut an app's emblem to its tile
    emblem: {
        overflow: "hidden",
        borderRadius: radius[1],
    },
    dot: (fill: string) => ({
        width: icon.dot,
        height: icon.dot,
        borderRadius: radius.full,
        backgroundColor: fill,
        forcedColorAdjust: "none",
    }),
});

/** Render a choice's portrait, icon, avatar or color. */
export function ChoiceIcon(properties: {
    /** The choice. */
    readonly choice: Choice;
}): JSX.Element {
    // read the object to show as an avatar
    const subject = createMemo(
        () => {
            // read a group's members as the group
            const parsed = Subject.safeParse(properties.choice.value).data;
            const reference = parsed === undefined ? undefined : Subject.object(parsed);

            // show a principal's avatar
            const isPrincipal =
                reference !== undefined &&
                (principal.user.is(reference) ||
                    principal.installation.is(reference) ||
                    principal.agent.is(reference) ||
                    principal.group.is(reference));

            // show portraits, people and principals without an icon as avatars
            const isPerson = reference !== undefined && principal.user.is(reference);
            const isAvatar =
                properties.choice.isPortrait === true ||
                isPerson ||
                (properties.choice.icon === undefined && isPrincipal);

            return isAvatar ? reference : undefined;
        },
        { equals: (one, other) => ObjectReference.isSame(one, other) },
    );

    return (
        <Show
            when={subject()}
            fallback={
                <Mark
                    icon={properties.choice.icon}
                    color={properties.choice.color}
                    image={() => Subject.object(Subject.parse(properties.choice.value))}
                />
            }
        >
            {(reference) => <ObjectAvatar reference={reference()} size="xs" />}
        </Show>
    );
}

/** Render an object's portrait, icon or color. */
export function ObjectIcon(properties: {
    /** The object. */
    readonly reference: ObjectReference;
    /** How the object appears, nothing while unread. */
    readonly appearance: ObjectAppearance | undefined;
}): JSX.Element {
    // read the drawing of an app
    const emblem = () => {
        const drawing = properties.appearance?.icon;
        const isApp = principal.installation.is(properties.reference);

        return isApp && drawing !== undefined && "icon" in drawing ? drawing.icon : undefined;
    };

    return (
        <Switch
            fallback={
                <Mark
                    icon={properties.appearance?.icon}
                    color={properties.appearance?.color}
                    image={() => properties.reference}
                />
            }
        >
            {/* Portrait */}
            <Match when={properties.appearance?.isPortrait === true}>
                <ObjectAvatar reference={properties.reference} size="xs" />
            </Match>

            {/* Emblem of an app */}
            <Match when={emblem()}>
                {(shown) => (
                    <span {...style.attrs(styles.slot, styles.emblem)}>
                        <Emblem icon={shown()} color={properties.appearance?.color} />
                    </span>
                )}
            </Match>
        </Switch>
    );
}

/** Render an icon, else a color as a dot, nothing without either. */
function Mark(properties: {
    /** The icon, none without one. */
    readonly icon: Icon | undefined;
    /** The color, none without one. */
    readonly color: SwatchName | undefined;
    /** Read the object whose stored image the icon is. */
    readonly image: () => ObjectReference;
}): JSX.Element {
    // follow the object an image icon is stored on, as the row of its own type
    const lookup = useContext(ObjectLookupContext);
    const holder = () => {
        const chosen = properties.icon;

        return chosen !== undefined && "file" in chosen ? properties.image() : undefined;
    };
    const stored = lookup === null ? () => undefined : useObject(holder);

    // show an image icon from the object it is on
    const glyph = createMemo(
        (): GlyphValue | undefined => {
            const chosen = properties.icon;

            // show a chosen icon as it is
            if (chosen === undefined || !("file" in chosen)) {
                return chosen;
            }
            // show a stored image from the object it is on
            else if (lookup !== null) {
                const object = stored();

                return object === undefined
                    ? undefined
                    : {
                          source: lookup.address(
                              object,
                              Presentation.imageField(object.type.presentation),
                              chosen.file,
                          ),
                      };
            }
            // refuse a stored image outside a mounted view
            else {
                throw new TypeError("a stored image icon needs a mounted view");
            }
        },
        { equals: (one, other) => GlyphValue.isSame(one, other) },
    );
    const tint = () => {
        const own = properties.color;

        return own === undefined ? undefined : swatches[own].mark;
    };

    return (
        <Show
            when={glyph()}
            fallback={
                <Show when={tint()}>
                    {(fill) => (
                        <span aria-hidden="true" {...style.attrs(styles.slot)}>
                            <span {...style.attrs(styles.dot(fill()))} />
                        </span>
                    )}
                </Show>
            }
        >
            {(shown) => <Glyph glyph={shown()} xstyle={[styles.glyph, colorOf(tint())]} />}
        </Show>
    );
}

/** Color an icon, as the text around it without a color. */
function colorOf(fill: string | undefined): style.Styles {
    return fill !== undefined && styles.hue(fill);
}
