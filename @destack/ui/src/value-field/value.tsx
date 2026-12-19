import {
    ActionInput,
    Choice,
    type Field,
    ObjectFile,
    type ObjectType,
    ValueType,
    type ValueStructure,
} from "@destack/object";
import { type JsonObject, type JsonValue, PlainDate, present, schema } from "@destack/schema";
import { linkHref } from "./link.tsx";
import { Link } from "../link/index.ts";
import { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { color, space } from "@destack/theme/tokens.stylex";
import type { Localization } from "@destack/locale";
import { For, type JSX, Show, useLocale } from "@destack/view";
import {
    ObjectChip,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipAvatar,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { Glyph } from "../glyph/index.ts";
import { Badge } from "../badge/index.ts";
import { Cluster } from "../cluster/index.ts";

/** The text an absent value shows, a dash muted beside present ones. */
export const ABSENT = "–";

/** The styles of a value: a choice's icon beside its title, and absence muted. */
const styles = style.create({
    // sit on the title's baseline among words, the icon centred beside it
    choice: {
        display: "inline-flex",
        alignItems: "baseline",
        gap: space[1],
        minWidth: 0,
    },
    icon: {
        display: "inline-flex",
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
});

/** The properties of a field's value. */
export interface ValueProperties {
    /** What the value is. */
    readonly type: ValueType;
    /** The value, absent for none. */
    readonly value: JsonValue | undefined;
}

/** Render one field's value by its kind: a choice or an object by its icon and title. */
export function Value(properties: ValueProperties): JSX.Element {
    const locale = useLocale();

    return <>{draw(properties.type, properties.value, locale())}</>;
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
}

/** Render an object's field value as it is, another object or a person by its face. */
export function ObjectFieldValue(properties: ObjectFieldValueProperties): JSX.Element {
    // read the value by its field, a property's under the object's properties
    const type = () => properties.object.valueType(properties.name, properties.properties);

    return <Value type={type()} value={properties.object.value(properties.row, properties.name)} />;
}

/** Draw a value by its type, in a reader's locale. */
function draw(type: ValueType, value: JsonValue | undefined, locale: Localization): JSX.Element {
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
        const number = locale.number(schema.number().parse(value), type.format);

        return <span {...style.attrs(styles.number)}>{number}</span>;
    }
    // write a time and a date as their day, and a duration in its largest unit
    else if (type.kind === "time") {
        const instant = ValueType.milliseconds(type, value);

        return <span>{locale.date(instant, { month: "short", day: "numeric" })}</span>;
    } else if (type.kind === "date") {
        const date = PlainDate.parse(value);

        return <span>{locale.plainDate(date, { month: "short", day: "numeric" })}</span>;
    } else if (type.kind === "duration") {
        const length = locale.duration(ValueType.milliseconds(type, value));

        return <span {...style.attrs(styles.number)}>{length}</span>;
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
    // show another object or a principal as its chip, with its avatar
    else if (type.kind === "object" || type.kind === "person") {
        return (
            <ObjectChip reference={ObjectReference.parse(value)}>
                <ObjectChipTrigger variant="plain">
                    <ObjectChipAvatar />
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

    // show any other list as its items, each as its type shows it
    const item = ActionInput.item(type);
    if (item !== undefined) {
        return (
            <Cluster space="2">
                <For each={schema.array(schema.json()).parse(value)}>
                    {(each) => draw(item, each, locale)}
                </For>
            </Cluster>
        );
    }

    // show a glyph as itself, named by its emoji or icon
    const glyph = ValueType.glyph(type, value);
    if (glyph !== undefined) {
        return (
            <span {...style.attrs(styles.icon)}>
                <Glyph
                    glyph={glyph}
                    label={present(ValueType.plain(type, value, locale), "a glyph's name")}
                />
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

    // show a struct's members, and a variant's kind before its members, an unnamed object's too
    const structure =
        type.kind === "struct" || type.kind === "variant" ? type : ActionInput.structure(type);
    if (structure !== undefined) {
        return drawStructure(
            ValueType.structure(structure, schema.jsonObject().parse(value)),
            locale,
        );
    }

    // show other structure as its JSON, muted
    return <span {...style.attrs(styles.absent, styles.title)}>{JSON.stringify(value)}</span>;
}

/** Draw a struct's given members, or a variant's kind by its icon and title before its members. */
function drawStructure(structure: ValueStructure, locale: Localization): JSX.Element {
    const choice = structure.kind === undefined ? undefined : Choice.of(structure.kind, locale);

    return (
        <span {...style.attrs(styles.choice)}>
            {/* Kind */}
            {choice === undefined ? null : (
                <>
                    <ChoiceIcon choice={choice} />
                    <span {...style.attrs(styles.title)}>{choice.title}</span>
                </>
            )}

            {/* Members as one run of text, after the kind and between each other */}
            <Show when={structure.members.length > 0}>
                <span>
                    {choice === undefined ? null : "· "}
                    <For each={structure.members}>
                        {(member, index) => (
                            <>
                                {index() > 0 ? ", " : null}
                                {draw(member.type, member.value, locale)}
                            </>
                        )}
                    </For>
                </span>
            </Show>
        </span>
    );
}
