import { Presentation, type TimedOccurrence, ValueType } from "@destack/object";
import { TimeScale } from "@destack/schema";
import { transition } from "@destack/theme/motion";
import * as style from "@destack/style";
import { Hue, type SwatchName } from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import {
    CoverCaptureContext,
    For,
    type JSX,
    LookupObject,
    Match,
    Show,
    Switch,
    useContext,
    useEnvironment,
    useLocale,
    useMount,
    useObjectAppearance,
    useObjectContents,
} from "@destack/view";
import { ObjectAvatar } from "../avatar/index.ts";
import { AsyncBoundary } from "../boundary/index.ts";
import { ObjectIcon } from "../choice-icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { Icon } from "../icon/index.ts";
import { LineText } from "../line-text/index.ts";
import { ObjectCompletion } from "../object-completion/index.ts";
import { ObjectPicture } from "../object-picture/index.ts";
import { ObjectFieldIcon, ObjectFieldValue } from "../value-field/index.ts";
import { useObjectColors, useObjectOccurrence } from "./state.ts";

/** The lines of text a cover shows at most, as many as its sheet has room for. */
const TEXT_LINES = 5;

/** The objects in one a cover shows at most, as many as its sheet has room for. */
const CONTENTS = 4;

/** An hour in milliseconds. */
const HOUR = 3_600_000;

/** The least hours a cover's day shows. */
const DAY_HOURS = 3;

/** The hours written on a cover at most, as many lines as its sheet has room for. */
const DAY_TICKS = 5;

/** A day with less than three lines of text for its hours, as on a card in a row of five. */
const LOW_DAY = "@container (height < 4.5rem)";

/** The width of an hour such as "10 AM". */
const HOUR_WIDTH = `calc(${space[8]} + ${space[2]})`;

/** The share of a cover's day at each end without an hour: half a line of its some 90 pixels. */
const DAY_EDGE = 0.1;

/** The longest event a cover shows among the hours. */
const LONGEST = 24 * HOUR;

/** The styles of an object's cover. */
const styles = style.create({
    // fill the picture's place, to look at only
    cover: {
        display: "grid",
        boxSizing: "border-box",
        inlineSize: "100%",
        blockSize: "100%",
        overflow: "hidden",
        pointerEvents: "none",
        [icons.size]: space[4],
        [icons.gap]: space[2],
    },
    // stay quiet until its color is read
    waiting: {
        backgroundColor: color.muted,
    },
    // show what it is in the middle where it has nothing else to show
    mark: (tone: string) => ({
        [icons.size]: space[8],
        placeItems: "center",
        color: tone,
    }),
    // tint the sheet by the object's color
    tint: (solid: string) => ({
        backgroundColor: `color-mix(in oklab, ${solid} 8%, ${color.card})`,
    }),
    // set the state's icon over the word
    state: {
        display: "grid",
        justifyItems: "center",
        gap: space[2],
        color: color.foreground,
        fontWeight: weight.medium,
    },
    // fade what does not fit out at the lower edge
    sheet: {
        display: "flex",
        flexDirection: "column",
        boxSizing: "border-box",
        minInlineSize: 0,
        minBlockSize: 0,
        overflow: "hidden",
        color: color.foreground,
        maskImage: `linear-gradient(to top, transparent, black ${space[8]})`,
    },
    // end at the edge, as a day shows whole
    whole: { maskImage: "none" },
    // set what matters most on one line, ruled off
    header: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[2],
        flexShrink: 0,
        paddingBlockStart: space[3],
        paddingBlockEnd: space[2],
        paddingInline: space[4],
        borderBlockEndWidth: stroke.border,
        borderBlockEndStyle: "solid",
        borderBlockEndColor: color.border,
        fontWeight: weight.medium,
    },
    // set the state above a text or the other fields
    plain: {
        paddingBlockEnd: 0,
        borderBlockEndWidth: 0,
        fontWeight: weight.regular,
    },
    end: {
        flexShrink: 0,
        color: color.mutedForeground,
        fontWeight: weight.regular,
    },
    // list what follows
    body: {
        display: { default: "flex", ":empty": "none" },
        flexDirection: "column",
        gap: space[2],
        paddingBlockStart: { default: space[3], ":not(:first-child)": space[2] },
        paddingInline: space[4],
    },
    fact: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        minInlineSize: 0,
        whiteSpace: "nowrap",
    },
    content: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        flexShrink: 0,
    },
    title: {
        flexGrow: 1,
        minInlineSize: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    text: {
        display: "-webkit-box",
        overflow: "hidden",
        margin: 0,
        color: color.mutedForeground,
        whiteSpace: "pre-line",
        overflowWrap: "anywhere",
        textWrap: "pretty",
        WebkitBoxOrient: "vertical",
        WebkitLineClamp: TEXT_LINES,
    },
    quiet: {
        color: color.mutedForeground,
    },
    // rule each hour across, its time at the start
    day: {
        flexGrow: 1,
        marginBlockStart: space[2],
        position: "relative",
        overflow: "hidden",
        containerType: "size",
    },
    place: (place: string) => ({ insetBlockStart: place }),
    line: {
        position: "absolute",
        display: { default: "block", [LOW_DAY]: "none" },
        insetInlineStart: `calc(${HOUR_WIDTH} + ${space[2]})`,
        insetInlineEnd: 0,
        borderBlockStartWidth: stroke.border,
        borderBlockStartStyle: "solid",
        borderBlockStartColor: color.border,
    },
    now: {
        borderBlockStartColor: swatch.redSolid,
    },
    time: {
        display: { default: "block", [LOW_DAY]: "none" },
        position: "absolute",
        insetInlineStart: 0,
        inlineSize: HOUR_WIDTH,
        color: color.mutedForeground,
        textAlign: "end",
        whiteSpace: "nowrap",
        transform: "translateY(-50%)",
        fontVariantNumeric: "tabular-nums",
    },
    // set the event over the hours it takes, alone in a low day
    event: {
        position: "absolute",
        insetInlineStart: { default: `calc(${HOUR_WIDTH} + ${space[3]})`, [LOW_DAY]: space[4] },
        insetInlineEnd: { default: space[3], [LOW_DAY]: space[4] },
        boxSizing: "border-box",
        overflow: "hidden",
        paddingBlock: space[1],
        paddingInline: space[2],
        borderInlineStartWidth: stroke.mark,
        borderInlineStartStyle: "solid",
        borderRadius: radius[1],
        fontWeight: weight.medium,
        whiteSpace: "nowrap",
    },
    block: (place: string, length: string, solid: string) => ({
        insetBlockStart: { default: place, [LOW_DAY]: 0 },
        blockSize: { default: length, [LOW_DAY]: `calc(100% - ${space[3]})` },
        minBlockSize: `calc(1lh + 2 * ${space[1]})`,
        backgroundColor: `color-mix(in oklab, ${solid} 16%, ${color.card})`,
        borderInlineStartColor: solid,
    }),
});

/** The properties of an object's cover. */
export interface ObjectCoverProperties {
    /** The object. */
    readonly object: LookupObject;
}

/** Render an object's cover: its picture, else one from its state. */
export function ObjectCover(properties: ObjectCoverProperties): JSX.Element {
    // find how the view draws it, outside another cover
    const mount = useMount();
    const isCaptured = useContext(CoverCaptureContext) !== null;
    const drawing = () =>
        isCaptured
            ? undefined
            : mount().covers.find(({ type }) => type.same(properties.object.type));

    return (
        <ObjectPicture
            object={properties.object.type}
            row={properties.object.row}
            drawing={drawing()}
        >
            <ObjectCoverState {...properties} />
        </ObjectPicture>
    );
}

/** Render a cover from an object's state, its type's icon where that fails. */
function ObjectCoverState(properties: ObjectCoverProperties): JSX.Element {
    return (
        <AsyncBoundary
            fallback={<span aria-hidden="true" {...style.attrs(styles.cover, styles.waiting)} />}
            failure={() => (
                <ObjectCoverMark color={Hue.of(properties.object.type.name)}>
                    <Icon icon={properties.object.type.declared.icon ?? "shapes"} />
                </ObjectCoverMark>
            )}
        >
            <ObjectCoverSheet {...properties} />
        </AsyncBoundary>
    );
}

/** Render a cover of an object's icon alone. */
function ObjectCoverMark(properties: {
    /** Its color. */
    readonly color: SwatchName;
    /** The icon. */
    readonly children: JSX.Element;
}): JSX.Element {
    const shades = () => swatches[properties.color];

    return (
        <span
            data-slot="object-cover"
            aria-hidden="true"
            {...style.attrs(styles.cover, styles.mark(shades().text), styles.tint(shades().solid))}
        >
            {properties.children}
        </span>
    );
}

/** Render an object's state, person and contents, else its icon. */
function ObjectCoverSheet(properties: ObjectCoverProperties): JSX.Element {
    // read when it takes place within a day
    const locale = useLocale();
    const reference = () => LookupObject.reference(properties.object);
    const appearance = useObjectAppearance(reference);
    const colors = useObjectColors(reference);
    const occurrence = useObjectOccurrence(() => properties.object);
    const event = () => {
        const shown = occurrence();

        return shown === undefined || shown.isWholeDay || shown.end - shown.start > LONGEST
            ? undefined
            : shown;
    };

    // read the first of its texts that says something
    const words = () => {
        const { type, row } = properties.object;

        return type.text
            .map((field) => {
                const value = type.value(row, field);

                return value === undefined || value === null
                    ? ""
                    : ValueType.plain(type.valueType(field), value, locale()).trim();
            })
            .find((each) => each !== "");
    };

    // list the fields that tell something, each once
    const facts = () => {
        const { type, row } = properties.object;

        return type.properties
            .filter((name) => !type.text.includes(name))
            .filter((name) => type.hasValue(row, name));
    };

    // tell its state, person and date apart from the others
    const state = () => {
        // take the field its icon shows, else one with transitions
        const { presentation, fields: declared } = properties.object.type;
        const chosen = presentation.icon;
        const choice = chosen !== undefined && "choice" in chosen ? chosen.choice : undefined;

        return facts().find((name) => name === choice || declared[name]?.machine !== undefined);
    };
    const person = () =>
        facts().find((name) => properties.object.type.valueType(name).kind === "person");
    const date = () => facts().find((name) => name === properties.object.type.timed?.property);
    const isHeaded = () =>
        LookupObject.isPerson(properties.object) ||
        event() !== undefined ||
        Presentation.progress(properties.object.type.presentation, properties.object.row) !==
            undefined ||
        [state(), date()].some((name) => name !== undefined);
    const others = () =>
        facts().filter((name) => name !== state() && name !== person() && name !== date());
    const fields = () => (
        <For each={others()}>
            {(name) => (
                <span {...style.attrs(styles.fact)}>
                    <ObjectCoverValue object={properties.object} name={name} />
                </span>
            )}
        </For>
    );

    // read the contents, and whether hours, progress or a list follow the header
    const contents = useObjectContents(() => properties.object, CONTENTS);
    const isRuled = () =>
        event() !== undefined ||
        Presentation.progress(properties.object.type.presentation, properties.object.row) !==
            undefined ||
        contents().length > 0;
    const isTold = () =>
        isRuled() || words() !== undefined || facts().some((name) => name !== state());

    // stand for an object without any by its face, its own icon or its type's
    const isFace = () => LookupObject.isPerson(properties.object);
    const isState = () => {
        const { icon } = properties.object.type.presentation;

        return icon !== undefined && "choice" in icon && icon.choice !== undefined;
    };
    const mark = () => (
        <ObjectCoverMark color={colors.ground()}>
            <Switch fallback={<ObjectIcon reference={reference()} appearance={appearance()} />}>
                <Match when={isFace()}>
                    <ObjectAvatar reference={reference()} size="lg" />
                </Match>
                <Match when={isState() && state()}>
                    {(name) => (
                        <span {...style.attrs(text.sm, transition.arrival, styles.state)}>
                            <ObjectCoverValue object={properties.object} name={name()} />
                        </span>
                    )}
                </Match>
                <Match when={isState()}>
                    <Icon icon={properties.object.type.declared.icon ?? "shapes"} />
                </Match>
            </Switch>
        </ObjectCoverMark>
    );

    return (
        <Show when={isTold()} fallback={mark()}>
            <span
                data-slot="object-cover"
                aria-hidden="true"
                {...style.attrs(styles.cover, styles.tint(swatches[colors.ground()].solid))}
            >
                <span
                    {...style.attrs(
                        text.sm,
                        transition.arrival,
                        styles.sheet,
                        event() !== undefined && styles.whole,
                    )}
                >
                    {/* State, date and person */}
                    <Show when={isHeaded()}>
                        <span
                            {...style.attrs(
                                styles.header,
                                (!isRuled() || event() !== undefined) && styles.plain,
                            )}
                        >
                            <ObjectCoverLead
                                object={properties.object}
                                occurrence={event()}
                                state={state()}
                            />
                            <span {...style.attrs(styles.fact, styles.end)}>
                                <Show when={event() === undefined ? date() : undefined}>
                                    {(name) => (
                                        <ObjectCoverValue
                                            object={properties.object}
                                            name={name()}
                                        />
                                    )}
                                </Show>
                                <Show when={person()}>
                                    {(name) => (
                                        <ObjectCoverFace object={properties.object} name={name()} />
                                    )}
                                </Show>
                            </span>
                        </span>
                    </Show>

                    {/* Hours, else text and the other fields */}
                    <Show
                        when={event()}
                        fallback={
                            <span data-slot="object-cover-body" {...style.attrs(styles.body)}>
                                <Show when={words()}>
                                    {(shown) => (
                                        <span {...style.attrs(styles.text)}>{shown()}</span>
                                    )}
                                </Show>
                                <AsyncBoundary fallback={fields()} failure={fields}>
                                    <For
                                        each={contents()}
                                        keyed={(each) => each.row.id}
                                        fallback={fields()}
                                    >
                                        {(each) => (
                                            <ObjectCoverContent
                                                object={each()}
                                                title={appearance()?.title}
                                            />
                                        )}
                                    </For>
                                </AsyncBoundary>
                            </span>
                        }
                    >
                        {(shown) => (
                            <ObjectCoverDay
                                title={appearance()?.title ?? ""}
                                occurrence={shown()}
                                color={colors.ground()}
                            />
                        )}
                    </Show>
                </span>
            </span>
        </Show>
    );
}

/** Render what matters most of an object: its face, day, progress or state, else its type. */
function ObjectCoverLead(properties: {
    /** The object. */
    readonly object: LookupObject;
    /** When it takes place within a day. */
    readonly occurrence: TimedOccurrence | undefined;
    /** The field of its state. */
    readonly state: string | undefined;
}): JSX.Element {
    // read how it looks and how far it is
    const locale = useLocale();
    const reference = () => LookupObject.reference(properties.object);
    const appearance = useObjectAppearance(reference);
    const isFace = () => LookupObject.isPerson(properties.object);
    const progress = () =>
        Presentation.progress(properties.object.type.presentation, properties.object.row);

    return (
        <span {...style.attrs(styles.fact)}>
            <Switch
                fallback={
                    <>
                        <Show when={appearance()}>
                            {(shown) => <ObjectIcon reference={reference()} appearance={shown()} />}
                        </Show>
                        {locale().capitalize(
                            locale().render(properties.object.type.declared.title, { count: 1 }),
                        )}
                    </>
                }
            >
                {/* Face */}
                <Match when={isFace()}>
                    <ObjectAvatar reference={reference()} size="sm" />
                </Match>

                {/* Day */}
                <Match when={properties.occurrence}>
                    {(shown) => (
                        <>
                            <Icon icon="calendar" />
                            {locale().date(shown().start, {
                                weekday: "short",
                                day: "numeric",
                                month: "short",
                            })}
                        </>
                    )}
                </Match>

                {/* Progress */}
                <Match when={progress()}>{(shown) => <ObjectCompletion {...shown()} />}</Match>

                {/* State */}
                <Match when={properties.state}>
                    {(name) => <ObjectCoverValue object={properties.object} name={name()} />}
                </Match>
            </Switch>
        </span>
    );
}

/** Render an object in another on one line: its icon and title, its date and person. */
function ObjectCoverContent(properties: {
    /** The object. */
    readonly object: LookupObject;
    /** The title of the object around. */
    readonly title: string | undefined;
}): JSX.Element {
    // read how it looks
    const reference = () => LookupObject.reference(properties.object);
    const appearance = useObjectAppearance(reference);

    // read the date and the person it has
    const has = (name: string) => properties.object.type.hasValue(properties.object.row, name);
    const date = () => [properties.object.type.timed?.property ?? ""].find((name) => has(name));
    const person = () => {
        const { type } = properties.object;

        return type.properties.find((name) => type.valueType(name).kind === "person" && has(name));
    };

    // replace a repeated title by the description
    const description = () => {
        // compare the titles
        const shown = appearance();
        const { title } = properties;
        const isRepeated = title !== undefined && shown?.title.endsWith(title) === true;

        return isRepeated ? shown?.description : undefined;
    };

    return (
        <span {...style.attrs(styles.content)}>
            <Show
                when={description()}
                fallback={
                    <Show when={appearance()}>
                        {(shown) => (
                            <>
                                <ObjectIcon reference={reference()} appearance={shown()} />
                                <span
                                    {...style.attrs(
                                        styles.title,
                                        properties.object.type.isFinished(properties.object.row) &&
                                            styles.quiet,
                                    )}
                                >
                                    <LineText text={shown().title} />
                                </span>
                            </>
                        )}
                    </Show>
                }
            >
                {(shown) => <span {...style.attrs(styles.text)}>{shown()}</span>}
            </Show>
            <Show when={date()}>
                {(name) => (
                    <span {...style.attrs(styles.end)}>
                        <ObjectFieldValue
                            object={properties.object.type}
                            row={properties.object.row}
                            name={name()}
                            properties={{}}
                            time="timestamp"
                        />
                    </span>
                )}
            </Show>
            <Show when={person()}>
                {(name) => <ObjectCoverFace object={properties.object} name={name()} />}
            </Show>
        </span>
    );
}

/** Render a field's value by its icon. */
function ObjectCoverValue(properties: {
    /** The object. */
    readonly object: LookupObject;
    /** The field's name. */
    readonly name: string;
}): JSX.Element {
    return (
        <>
            <ObjectFieldIcon object={properties.object.type} name={properties.name} />
            <ObjectFieldValue
                object={properties.object.type}
                row={properties.object.row}
                name={properties.name}
                properties={{}}
                time="timestamp"
            />
        </>
    );
}

/** Render the face of the person a field refers to. */
function ObjectCoverFace(properties: {
    /** The object. */
    readonly object: LookupObject;
    /** The field's name. */
    readonly name: string;
}): JSX.Element {
    const person = () => {
        // refer to a value of a person field
        const { type, row } = properties.object;
        const value = type.value(row, properties.name);
        const valueType = type.valueType(properties.name);

        return value === undefined || value === null || valueType.kind !== "person"
            ? undefined
            : ValueType.reference(valueType, value);
    };

    return <Show when={person()}>{(shown) => <ObjectAvatar reference={shown()} size="xs" />}</Show>;
}

/** Render the hours around an object's time, with the time it is now among them. */
function ObjectCoverDay(properties: {
    /** The object's title. */
    readonly title: string;
    /** When it takes place. */
    readonly occurrence: TimedOccurrence;
    /** Its color. */
    readonly color: SwatchName;
}): JSX.Element {
    // center the object in the hours it takes and one more
    const locale = useLocale();
    const { clock } = useEnvironment();
    const scale = (): TimeScale => {
        // span its length and an hour, a few hours at least
        const { start, end } = properties.occurrence;
        const length = Math.max(end - start + HOUR, DAY_HOURS * HOUR);
        const middle = (start + end) / 2;

        return { start: middle - length / 2, end: middle + length / 2 };
    };
    const place = (time: number) => `${String(TimeScale.at(scale(), time) * 100)}%`;
    const length = () => {
        const { start, end } = properties.occurrence;

        return `${String(TimeScale.at(scale(), scale().start + end - start) * 100)}%`;
    };
    const hours = () =>
        TimeScale.ticks(scale(), DAY_TICKS, locale().timeZone, locale().week)
            .map(({ at }) => at)
            .filter((at) => {
                const share = TimeScale.at(scale(), at);

                return DAY_EDGE < share && share < 1 - DAY_EDGE;
            });

    // mark the time it is now
    const now = () => {
        const time = clock.now();

        return scale().start < time && time < scale().end ? time : undefined;
    };

    return (
        <span {...style.attrs(styles.day)}>
            <For each={hours()}>
                {(at) => (
                    <>
                        <span {...style.attrs(styles.time, styles.place(place(at)))}>
                            {locale().date(at, { hour: "numeric" })}
                        </span>
                        <span {...style.attrs(styles.line, styles.place(place(at)))} />
                    </>
                )}
            </For>
            <Show when={now()}>
                {(at) => (
                    <span {...style.attrs(styles.line, styles.now, styles.place(place(at())))} />
                )}
            </Show>
            <span
                {...style.attrs(
                    styles.event,
                    styles.block(
                        place(properties.occurrence.start),
                        length(),
                        swatches[properties.color].solid,
                    ),
                )}
            >
                <LineText text={properties.title} />
            </span>
        </span>
    );
}
