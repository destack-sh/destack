import {
    ActionInput,
    Choice,
    type Field,
    ObjectAppearance,
    ObjectFile,
    type ObjectType,
    tagging,
    ValueType,
} from "@destack/object";
import { RelativeTime } from "../relative-time/index.ts";
import { Timestamp } from "../timestamp/index.ts";
import { type JsonObject, type JsonValue, PlainDate, schema } from "@destack/schema";
import { linkHref } from "./link.tsx";
import { Link } from "../link/index.ts";
import * as style from "@destack/style";
import { color, swatch } from "@destack/theme/tokens.stylex";
import type { Localization } from "@destack/locale";
import {
    For,
    type JSX,
    Match,
    Show,
    Switch,
    untrack,
    useActionContext,
    useEnvironment,
    useLocale,
    useObjectRelations,
} from "@destack/view";
import {
    ObjectChip,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipAvatar,
    ObjectChipIcon,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { icons } from "../icon/icons.stylex.ts";
import { Icon } from "../icon/index.ts";
import { Glyph } from "../glyph/index.ts";
import { Badge } from "../badge/index.ts";
import { Cluster } from "../cluster/index.ts";
import { ObjectTags } from "../object-tags/index.ts";

/** The text an absent value shows, a dash muted beside present ones. */
export const ABSENT = "–";

/** The kinds of values that show a face or an icon of their own. */
const ICON_KINDS: ReadonlySet<ValueType["kind"]> = new Set<ValueType["kind"]>([
    "person",
    "object",
    "choice",
]);

/** The styles of a value: a choice's icon beside its title, and absence muted. */
const styles = style.create({
    // stand quietly before the value
    label: {
        display: "grid",
        flexShrink: 0,
        color: color.mutedForeground,
    },
    // sit on the title's baseline among words, the icon centred beside it
    choice: {
        display: "inline-flex",
        alignItems: "baseline",
        gap: icons.gap,
        minWidth: 0,
    },
    icon: {
        // leave no gap for a choice without an icon
        display: { default: "inline-flex", ":empty": "none" },
        alignSelf: "center",
    },
    title: {
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
    },
    absent: {
        color: color.mutedForeground,
    },
    number: {
        fontVariantNumeric: "tabular-nums",
    },
    warning: {
        color: swatch.warningText,
    },
    danger: {
        color: swatch.destructiveText,
    },
});

/** How a time is written: relative to now, or as a timestamp beside others in a list. */
export type TimeFormat = "relative" | "timestamp";

/** The properties of a field's value. */
export interface ValueProperties {
    /** What the value is. */
    readonly type: ValueType;
    /** The value, absent for none. */
    readonly value: JsonValue | undefined;
    /** How a time is written, relative to now by default. */
    readonly time?: TimeFormat;
}

/** Render one field's value by its kind: a choice or an object by its icon and title. */
export function Value(properties: ValueProperties): JSX.Element {
    const locale = useLocale();

    return <>{draw(properties.type, properties.value, locale(), properties.time)}</>;
}

/** The properties of an object's field value. */
export interface ObjectFieldValueProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's row. */
    readonly row: JsonObject;
    /** The field's name, or a property's as `properties.size`. */
    readonly name: string;
    /** The fields of the properties people add to the type, by name. */
    readonly properties: Readonly<Record<string, Field>>;
    /** How a time is written, relative to now by default. */
    readonly time?: TimeFormat;
}

/** An object's taggings as its row holds them, each with its tag where the person reads it. */
const Taggings = schema.array(
    schema.looseObject({
        tag: schema
            .looseObject({
                id: schema.identifier("tag"),
                name: schema.string(),
                color: style.Hue.nullish().transform((hue) => hue ?? null),
            })
            .nullish(),
    }),
);

/** Render an object's field value as it is, another object or a person by its face, or its tags. */
export function ObjectFieldValue(properties: ObjectFieldValueProperties): JSX.Element {
    // read the tags of a type people tag
    const isTags = () => properties.name === tagging.plural && properties.object.attaches(tagging);
    const taggings = () => Taggings.parse(properties.row[properties.name]);

    return (
        <Show
            when={isTags()}
            fallback={
                <Show
                    when={ObjectAppearance.tones(properties.object, properties.name)}
                    fallback={<DeclaredValue {...properties} />}
                >
                    <ObjectFieldTone {...properties}>
                        <DeclaredValue {...properties} />
                    </ObjectFieldTone>
                </Show>
            }
        >
            <Show
                when={taggings().length > 0}
                fallback={<span {...style.attrs(styles.absent)}>{ABSENT}</span>}
            >
                <Cluster space="1">
                    <ObjectTags taggings={taggings()} />
                </Cluster>
            </Show>
        </Show>
    );
}

/** Render the icon that stands for a field's label, none beside a value with its own. */
export function ObjectFieldIcon(
    properties: Pick<ObjectFieldValueProperties, "object" | "name">,
): JSX.Element {
    const icon = () => {
        const { object, name } = properties;

        return ICON_KINDS.has(object.valueType(name, {}).kind) ? undefined : object.fieldIcon(name);
    };

    return (
        <Show when={icon()}>
            {(shown) => (
                <span {...style.attrs(styles.label)}>
                    <Icon icon={shown()} />
                </span>
            )}
        </Show>
    );
}

/** The properties of the tone of an object's field. */
export interface ObjectFieldToneProperties extends Pick<
    ObjectFieldValueProperties,
    "object" | "row" | "name"
> {
    /** What takes the tone. */
    readonly children: JSX.Element;
}

/** Render content in the tone an object's field has now, such as an overdue date. */
export function ObjectFieldTone(properties: ObjectFieldToneProperties): JSX.Element {
    // decide the tone at the reader's time
    const context = useActionContext();
    const tone = () =>
        ObjectAppearance.tone(properties.object, properties.name, properties.row, context());

    return (
        <Show when={tone()} fallback={properties.children}>
            {(shown) => (
                <span data-tone={shown()} {...style.attrs(styles.title, styles[shown()])}>
                    {properties.children}
                </span>
            )}
        </Show>
    );
}

/** Read the type of an object's field value, a value rollup's from the field it reads. */
export function useValueType(
    properties: Pick<ObjectFieldValueProperties, "object" | "name" | "properties">,
): () => ValueType {
    // read the type's relations for a value rollup alone
    const rollup = untrack(() => properties.object.fields[properties.name]?.valueRollup);
    const relations =
        rollup === undefined ? undefined : useObjectRelations(() => properties.object);

    return () =>
        relations === undefined
            ? properties.object.valueType(properties.name, properties.properties)
            : relations().valueType(properties.object, properties.name, properties.properties);
}

/** Render a field's value. */
function DeclaredValue(properties: ObjectFieldValueProperties): JSX.Element {
    // read the field's type
    const type = useValueType(properties);

    // write a period as its time
    const period = usePeriod();

    // read the identifier of a number people use one for, such as TRK-214
    const value = () => properties.object.value(properties.row, properties.name);
    const isIdentifier = () =>
        properties.name === "number" && properties.object.isIdentified && value() !== undefined;

    // read when it was last edited, which every list writes relative to now
    const updatedAt = () => {
        const { object, name } = properties;
        const time = value();

        return name === "updatedAt" && object.isRecordTime(name) && typeof time === "number"
            ? time
            : undefined;
    };

    return (
        <Switch
            fallback={<Value type={type()} value={value()} time={properties.time ?? "relative"} />}
        >
            <Match when={isIdentifier()}>
                <span {...style.attrs(styles.number)}>
                    {ObjectAppearance.identifier(properties.object, properties.row)}
                </span>
            </Match>
            <Match when={updatedAt()}>{(time) => <RelativeTime value={time()} />}</Match>
            <Match when={period(properties, value())}>
                {(shown) => <span {...style.attrs(styles.title)}>{shown()}</span>}
            </Match>
        </Switch>
    );
}

/** Read a field's period as text, absent for other fields. */
export function usePeriod(): (
    field: { readonly object: ObjectType; readonly name: string },
    value: JsonValue | undefined,
) => string | undefined {
    // use the current time and locale
    const locale = useLocale();
    const { clock } = useEnvironment();

    return ({ object, name }, value) => {
        const moment = { now: clock.now(), timeZone: locale().timeZone };

        return value === undefined || value === null
            ? undefined
            : object.timed?.title(name, value, locale(), moment);
    };
}

/** Write a value as a row shows it: a number in its format, a date as its day, else as text. */
export function writeValue(type: ValueType, value: JsonValue, locale: Localization): string {
    if (type.kind === "number") {
        return locale.number(schema.number().parse(value), type.format);
    } else if (type.kind === "date") {
        return locale.plainDate(PlainDate.parse(value), { month: "short", day: "numeric" });
    } else if (type.kind === "duration") {
        return locale.duration(ValueType.milliseconds(type, value));
    }

    return ValueType.plain(type, value, locale);
}

/** The format of a moment too far from now for a relative time. */
const MOMENT: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" };

/** Draw a value by its type, in a reader's locale. */
function draw(
    type: ValueType,
    value: JsonValue | undefined,
    locale: Localization,
    time: TimeFormat = "relative",
): JSX.Element {
    // write absence muted, text as it reads, and a number in the reader's format
    if (value === undefined) {
        return <span {...style.attrs(styles.absent)}>{ABSENT}</span>;
    } else if (
        type.kind === "text" ||
        type.kind === "message" ||
        type.kind === "language" ||
        type.kind === "zone"
    ) {
        return <span {...style.attrs(styles.title)}>{ValueType.text(type, value, locale)}</span>;
    }
    // link a web address, an email address and a phone number
    else if (type.kind === "url" || type.kind === "email" || type.kind === "phone") {
        const text = ValueType.text(type, value, locale);

        return (
            <Link
                href={linkHref(type.kind, text)}
                target={type.kind === "url" ? "_blank" : undefined}
                rel="noreferrer"
                xstyle={styles.title}
            >
                {text}
            </Link>
        );
    } else if (type.kind === "number") {
        return <span {...style.attrs(styles.number)}>{writeValue(type, value, locale)}</span>;
    }
    // write a time in its format, a date as its day, a duration in its largest unit
    else if (type.kind === "time") {
        const moment = ValueType.milliseconds(type, value);

        return time === "timestamp" ? (
            <Timestamp value={moment} />
        ) : (
            <RelativeTime value={moment} format={MOMENT} />
        );
    } else if (type.kind === "date") {
        return <span>{writeValue(type, value, locale)}</span>;
    } else if (type.kind === "duration") {
        return <span {...style.attrs(styles.number)}>{writeValue(type, value, locale)}</span>;
    }
    // check a true boolean
    else if (type.kind === "boolean") {
        return value === true ? (
            <Icon icon="check" />
        ) : (
            <span {...style.attrs(styles.absent)}>{ABSENT}</span>
        );
    }
    // show a choice or a state by its icon and title
    else if (type.kind === "choice") {
        const choice = ValueType.choice(type, value, locale);

        return (
            <span {...style.attrs(styles.choice)}>
                <span {...style.attrs(styles.icon)}>
                    <ChoiceIcon choice={choice} />
                </span>
                <span {...style.attrs(styles.title)}>{choice.title}</span>
            </span>
        );
    }
    // show another object by its icon, a principal by its avatar
    else if (type.kind === "object" || type.kind === "person") {
        return (
            <ObjectChip reference={ValueType.reference(type, value)}>
                <ObjectChipTrigger variant="plain">
                    {type.kind === "person" ? <ObjectChipAvatar /> : <ObjectChipIcon />}
                    <ObjectChipTitle />
                </ObjectChipTrigger>
                <ObjectChipPreview />
            </ObjectChip>
        );
    }
    // show a list of texts as badges
    else if (ActionInput.item(type)?.kind === "text") {
        return (
            <Cluster space="1">
                <For each={schema.array(schema.string()).parse(value)}>
                    {(text) => (
                        <Badge variant="soft" color="gray">
                            {text}
                        </Badge>
                    )}
                </For>
            </Cluster>
        );
    }

    // show a glyph as itself, named by its emoji or icon
    const glyph = ValueType.glyph(type, value);
    if (glyph !== undefined) {
        return (
            <span {...style.attrs(styles.icon)}>
                <Glyph glyph={glyph} label={ValueType.plain(type, value, locale)} />
            </span>
        );
    }

    // show a stored file by its name
    const file = ValueType.file(type, value);
    if (file !== undefined) {
        return (
            <span {...style.attrs(styles.choice)}>
                <span {...style.attrs(styles.icon)}>
                    <Icon icon={ObjectFile.isImage(file) ? "image" : "paperclip"} />
                </span>
                <span {...style.attrs(styles.title)}>{file.name}</span>
            </span>
        );
    }

    // show a variant's kind by its icon, and any value as its plain text
    const kind =
        type.kind === "variant"
            ? ValueType.structure(type, schema.jsonObject().parse(value)).kind
            : undefined;

    return (
        <span {...style.attrs(styles.choice)}>
            <Show when={kind?.icon === undefined ? undefined : kind}>
                {(shown) => (
                    <span {...style.attrs(styles.icon)}>
                        <ChoiceIcon choice={Choice.of(shown(), locale)} />
                    </span>
                )}
            </Show>
            <span {...style.attrs(styles.title)}>{ValueType.plain(type, value, locale)}</span>
        </span>
    );
}
