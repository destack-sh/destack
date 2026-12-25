import { argument, t } from "@destack/locale";
import { AsyncBoundary } from "../boundary/index.ts";
import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { radius, space, stroke } from "@destack/theme/tokens.stylex";
import type { ObjectReference } from "@destack/sync";
import {
    createMemo,
    For,
    type JSX,
    omit,
    type Presence,
    type PresenceStatus,
    Show,
    useActions,
    useLocale,
    useObjectAppearance,
    usePresences,
    useView,
} from "@destack/view";
import { AvatarGroup, AvatarGroupCount } from "../avatar/index.ts";
import { ObjectAvatar, ObjectTitle } from "../avatar/object.tsx";
import { state } from "@destack/theme/state";
import { followPerson } from "./action.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";

/** The most people it shows before counting the rest, as small avatars beside header actions. */
const SHOWN = 4;

/** How active each status is, the most active of a person's presences showing. */
const ACTIVITY: Readonly<Record<PresenceStatus, number>> = {
    idle: 0,
    viewing: 1,
    editing: 2,
    typing: 3,
};

/** The styles of the people on an object. */
const styles = style.create({
    // ring a person in their color
    ring: (hue: string) => ({
        outlineWidth: stroke.ring,
        outlineStyle: "solid",
        outlineColor: hue,
        outlineOffset: stroke.border,
    }),
    // stand apart from the text before it, with room for the ring
    ringed: {
        marginInline: space[2],
    },
    // press a face as it stands
    follow: {
        display: "inline-flex",
        padding: 0,
        borderWidth: 0,
        borderRadius: radius.full,
        backgroundColor: "transparent",
    },
    // dim a person who is away
    idle: {
        opacity: 0.5,
    },
    // list the people one per row
    people: {
        display: "grid",
        gridTemplateColumns: "auto auto",
        columnGap: space[2],
        rowGap: space[1],
    },
    // quiet a person's status beside their name, in the tooltip's own ink
    status: {
        opacity: 0.7,
    },
});

/** What each status reads as beside a person's name. */
const STATUSES = {
    viewing: t.context("label")`Viewing`,
    editing: t.context("label")`Editing`,
    typing: t.context("label")`Typing`,
    idle: t.context("label")`Away`,
} as const satisfies Record<PresenceStatus, unknown>;

/** The properties of the people on an object. */
export interface ObjectPresenceProperties {
    /** The object. */
    readonly reference: ObjectReference;
}

/** Render the other people on an object as overlapping avatars, dimmed while they are away. */
export function ObjectPresence(properties: ObjectPresenceProperties): JSX.Element {
    return (
        <AsyncBoundary fallback={null}>
            <People reference={properties.reference} />
        </AsyncBoundary>
    );
}

/** Render the people once their presences load. */
function People(properties: ObjectPresenceProperties): JSX.Element {
    const presences = usePresences(() => properties.reference);

    return <PresenceFaces presences={presences()} limit={SHOWN} size="sm" />;
}

/** The properties of the faces of people. */
export interface PresenceFacesProperties {
    /** The people's presences, of which each person shows once and the viewer never. */
    readonly presences: readonly Presence[];
    /** The most faces before counting the rest. */
    readonly limit: number;
    /** The size of a face. */
    readonly size: "xs" | "sm";
}

/** Render the other people of presences as overlapping avatars, nothing for none. */
export function PresenceFaces(properties: PresenceFacesProperties): JSX.Element {
    // take the most active presence of each other person, in the order they came
    const view = useView();
    const people = createMemo(
        () => {
            const active = new Map<string, Presence>();
            for (const presence of properties.presences) {
                const { id } = presence.principal;
                const known = active.get(id);
                const isMoreActive =
                    known === undefined || ACTIVITY[presence.status] > ACTIVITY[known.status];
                if (id !== view().user.id && isMoreActive) {
                    active.set(id, presence);
                }
            }

            return [...active.values()];
        },
        { equals: isSameFaces },
    );

    // show the first few and count the rest
    const locale = useLocale();
    const rest = () => people().length - properties.limit;

    return (
        <Show when={people().length > 0}>
            <Tooltip>
                {/* Faces, keeping the group's own slot */}
                <TooltipTrigger
                    render={(attributes) => (
                        <AvatarGroup
                            {...omit(attributes, "data-slot")}
                            size={properties.size}
                            xstyle={properties.size !== "xs" && styles.ringed}
                            aria-label={locale().render(t.context("label")`People here`)}
                        >
                            <For
                                each={people().slice(0, properties.limit)}
                                keyed={(person) => person.principal.id}
                            >
                                {(person) => <Face person={person()} size={properties.size} />}
                            </For>
                            <Show when={rest() > 0}>
                                <AvatarGroupCount>{`+${String(rest())}`}</AvatarGroupCount>
                            </Show>
                        </AvatarGroup>
                    )}
                />

                {/* Each person and what they do */}
                <TooltipContent>
                    <div {...style.attrs(styles.people)}>
                        <For each={people()} keyed={(person) => person.principal.id}>
                            {(person) => (
                                <>
                                    <ObjectTitle reference={person().principal} />
                                    <span {...style.attrs(styles.status)}>
                                        {locale().render(STATUSES[person().status])}
                                    </span>
                                </>
                            )}
                        </For>
                    </div>
                </TooltipContent>
            </Tooltip>
        </Show>
    );
}

/** Check whether two lists show the same people with the same statuses, wherever they are. */
function isSameFaces(one: readonly Presence[], other: readonly Presence[]): boolean {
    return (
        one.length === other.length &&
        one.every(({ principal, status }, index) => {
            const against = other[index];

            return principal.id === against?.principal.id && status === against.status;
        })
    );
}

/** Render a present person's avatar. */
function Face(properties: {
    /** The person. */
    readonly person: Presence;
    /** The size of the face. */
    readonly size: PresenceFacesProperties["size"];
}): JSX.Element {
    // ring a face large enough for it
    const appearance = useObjectAppearance(() => properties.person.principal);
    const ring = () => {
        const color = appearance()?.color;

        return (
            properties.size !== "xs" && color !== undefined && styles.ring(swatches[color].solid)
        );
    };

    // follow the person from their face, where the page shows what they see
    const actions = useActions();
    const locale = useLocale();
    const given = () => ({ person: properties.person.principal });
    const isFollowable = () =>
        properties.size !== "xs" &&
        actions.has(followPerson, null, given()) &&
        actions.accepts(followPerson, null, given());

    // draw the face
    const face = () => (
        <ObjectAvatar
            reference={properties.person.principal}
            size={properties.size}
            role={isFollowable() ? undefined : "img"}
            xstyle={[ring(), properties.person.status === "idle" && styles.idle]}
        />
    );

    return (
        <Show when={isFollowable()} fallback={face()}>
            <button
                type="button"
                aria-label={locale().render(t.context("action")`Follow ${argument("person")}`, {
                    person: appearance()?.title ?? "",
                })}
                onClick={() => actions.start(followPerson, null, given())}
                {...style.attrs(state.focus, styles.follow)}
            >
                {face()}
            </button>
        </Show>
    );
}
