import { callableTrait, type TraitBehavior } from "./trait.ts";
import { PRESENT, permission } from "@destack/access";
import { IconName } from "@destack/icon";
import { Hue } from "@destack/style";
import { type SchemaRegistry, type JsonValue, schema } from "@destack/schema";
import { type Localization, Message, t } from "@destack/locale";
import { field, type Field } from "../field/field.ts";
import type { ObjectDefinition } from "../object/object.ts";
import type { Erasure } from "./trait.ts";
import { ObjectFileLimits, ObjectFile } from "../file/file.ts";
import { TextList } from "../field/list.ts";
import { Condition, type JsonCondition, type OpenCondition } from "@destack/db";
import { Layout } from "../presentation/layout.ts";
import { GLYPHS, Glyph } from "../presentation/glyph.ts";

/** The options a type's presentation takes. */
const PRESENTABLE_OPTIONS: ReadonlySet<string> = new Set<keyof PresentableOptions>([
    "title",
    "time",
    "titles",
    "address",
    "byline",
    "subtitle",
    "icon",
    "color",
    "shape",
    "unread",
    "cover",
    "progress",
    "card",
    "properties",
    "layouts",
]);

/** The fields an object is titled by when its type names none, the first one it has. */
const TITLE_FIELDS = ["title", "name"] as const;

/** The times that records store besides their fields. */
const STORED_TIMES: ReadonlySet<string> = new Set(["createdAt", "updatedAt"]);

/** The kinds of value that refer to an object. */
const REFERRING_KINDS: ReadonlySet<string> = new Set(["object", "person"]);

/** The point a file field's image centres on as a cover: its middle. */
export const COVER_FOCUS = 0.5;

/** The fields a presented type stores each object's icon, color and cover in. */
export const PresentableField = { icon: "icon", color: "color", cover: "cover" } as const;

/** The outlines of an avatar: round for a person, square for a space, a robot for an agent. */
export const AvatarShape = schema.enum(["circle", "square", "bot"]);
/** The outline of an avatar. */
export type AvatarShape = schema.Infer<typeof AvatarShape>;

/** An object's icon: a glyph or an image. */
export const Icon = schema
    .union([
        ...GLYPHS,
        schema.object({
            /** The image. */
            file: ObjectFile,
        }),
    ])
    .meta({ id: "object.icon", title: "Icon" });
/** An object's icon. */
export type Icon = schema.Infer<typeof Icon>;

/** An object's cover: an image, and the banner's vertical centre. */
export const Cover = schema
    .object({
        /** The image. */
        file: ObjectFile,
        /** The banner's centre, from 0 at the top to 1 at the bottom. */
        focus: schema.number().min(0).max(1).default(COVER_FOCUS),
    })
    .meta({ id: "object.cover", title: "Cover" });
/** An object's cover. */
export type Cover = schema.Infer<typeof Cover>;

/** The schemas every reader of a description has as code, which descriptions refer to by id. */
export const OBJECT_SCHEMAS: SchemaRegistry = {
    "object.glyph": Glyph,
    "object.icon": Icon,
    "object.cover": Cover,
    "object.file": ObjectFile,
    "object.text-list": TextList,
};

/** How a time reads as a title: its day and minute, such as Dec 28, 18:00. */
const TITLE_TIME = {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
} as const;

/** How an object type presents its objects, piece by piece. */
export interface PresentableOptions {
    /**
     * The field titling each object, a string or a reference, `title` or `name` when absent.
     *
     * A variant titles an object by what its current kind refers to, such as an attendee's `who`.
     * A second one titles an object without a title: a reference, such as `form.object`, or a time.
     */
    readonly title?: string | readonly [field: string, other: string];
    /**
     * The time people read an object by, such as when an email was sent, else its last edit.
     *
     * The field that a `timed` type places its objects by gives the start of each.
     */
    readonly time?: string;
    /** The titles of the type's predefined objects by their identifiers, in place of the field. */
    readonly titles?: Readonly<Record<string, Message>>;
    /** What an address has alone, the title before the identifier when absent. */
    readonly address?: "identifier";
    /** The field that says who each object is from. */
    readonly byline?: string;
    /** The field shown under the title. */
    readonly subtitle?: string;
    /** Each object's icon: chosen, with images within limits, a set's icon, or a choice's. */
    readonly icon?: true | string | ObjectFileLimits | PresentableChoice | PresentableIcon;
    /** Each object's color: stored, by conditions, the first met winning, or a choice's. */
    readonly color?:
        | true
        | readonly { readonly where: OpenCondition; readonly swatch: Hue }[]
        | PresentableChoice;
    /** The outline of each object's avatar, round when absent. */
    readonly shape?: AvatarShape;
    /** When an object is unread for everyone, and the method that marks it as read. */
    readonly unread?: PresentableUnread;
    /** Each object's cover: a file field the type declares, or a stored image within limits. */
    readonly cover?: { readonly field: string } | { readonly limits: ObjectFileLimits };
    /** How far each object is: the fields counting what is completed and all that counts. */
    readonly progress?: PresentableProgress;
    /** The fields a card shows beside the chip. */
    readonly card?: readonly string[];
    /** The fields people inspect and set on one object, in order, some under a condition. */
    readonly properties?: readonly (string | PresentableProperty)[];
    /** The layouts lists show the objects in, the first one by default. */
    readonly layouts?: readonly Layout[];
}

/** The fields that tell how far an object is, such as the tasks of a project. */
export interface PresentableProgress {
    /** The field counting what is completed. */
    readonly completed: string;
    /** The field counting all that counts. */
    readonly total: string;
}

/** What a value tells people, the stronger first: a problem now, or one ahead. */
const VALUE_TONES = ["danger", "warning"] as const;

/** What a value tells people: a problem now, or one ahead. */
export type ValueTone = (typeof VALUE_TONES)[number];

/** A field people inspect, under a condition or in a tone, whole or by its members. */
export interface PresentableProperty {
    /** The field. */
    readonly field: string;
    /** What an object meets to show the field, every object when absent. */
    readonly where?: OpenCondition;
    /** What an object meets to show a member of a struct field, by the member's name. */
    readonly members?: Readonly<Record<string, OpenCondition>>;
    /** What an object meets for the value to show in a tone, such as danger once it is overdue. */
    readonly tone?: Readonly<Partial<Record<ValueTone, OpenCondition>>>;
}

/**
 * When an object is unread for everyone, and how opening it changes that.
 *
 * Take this where one person reads for all, such as a shared mailbox.
 * A `receipt` marks what each person read for themselves, for every type.
 */
export interface PresentableUnread {
    /** What an object meets while it is unread, such as a thread with an unread email. */
    readonly when: OpenCondition;
    /** The method that marks an object as read, called once each time a person opens it. */
    readonly read: string;
}

/** The field whose current choice gives each object its icon or color. */
export interface PresentableChoice {
    /** The enum or state field, such as a task's status, or for an icon a variant's kind. */
    readonly choice: string;
}

/** An icon each object may store, else the one of a field's current choice. */
export interface PresentableIcon extends PresentableChoice {
    /** The images an object stores as its icon. */
    readonly limits: ObjectFileLimits;
    /** The choices that show a picture or initials. */
    readonly portraits?: readonly string[];
}

/** The presentation a type declares: a glyph and a stored color, or each piece set. */
export type PresentableDefinition = true | PresentableOptions;

/** The fields presentation adds: the icon, the color and the cover. */
export type PresentationFieldsOf<Presenting> = Presenting extends PresentableDefinition
    ? (Presenting extends { readonly icon: PresentableIcon }
          ? {
                /** The object's icon. */
                readonly icon: ReturnType<typeof Presentable.iconField>;
            }
          : Presenting extends { readonly icon: PresentableChoice }
            ? {}
            : Presenting extends true | { readonly icon: true | ObjectFileLimits }
              ? {
                    /** The object's icon. */
                    readonly icon: ReturnType<typeof Presentable.iconField>;
                }
              : {}) &
          (Presenting extends true | { readonly color: true }
              ? {
                    /** The object's color. */
                    readonly color: ReturnType<typeof Presentable.colorField>;
                }
              : {}) &
          (Presenting extends { readonly cover: { readonly limits: ObjectFileLimits } }
              ? {
                    /** The object's cover image. */
                    readonly cover: ReturnType<typeof Presentable.coverField>;
                }
              : {})
    : {};

/** The presentation of an object type, its pieces resolved to the fields storing them. */
const PresentationSchema = schema.object({
    /** The field titling each object, absent for a type titled by its identifier. */
    title: schema.string().min(1).exactOptional(),
    /** What titles an object without a title: a reference, a variant or its member, or a time. */
    reference: schema.string().min(1).exactOptional(),
    /** The field of the time people read an object by. */
    time: schema.string().min(1).exactOptional(),
    /** The titles of predefined objects by their identifiers. */
    titles: schema.record(schema.string().min(1), Message).exactOptional(),
    /** What an address has alone, the title before the identifier when absent. */
    address: schema.literal("identifier").exactOptional(),
    /** The field that says who each object is from. */
    byline: schema.string().min(1).exactOptional(),
    /** The field shown under the title. */
    subtitle: schema.string().min(1).exactOptional(),
    /** The icon's field, its images' limits and the choice standing in, or every object's icon. */
    icon: schema
        .union([
            schema.object({
                field: schema.string().min(1),
                limits: ObjectFileLimits.exactOptional(),
                choice: schema.string().min(1).exactOptional(),
                portraits: schema.array(schema.string().min(1)).exactOptional(),
            }),
            schema.object({ fixed: IconName }),
            schema.object({ choice: schema.string().min(1) }),
        ])
        .exactOptional(),
    /** Each object's color: its field, or conditions, the first met winning. */
    color: schema
        .union([
            schema.object({ field: schema.string().min(1) }),
            schema.object({ choice: schema.string().min(1) }),
            schema.object({
                conditions: schema.array(schema.object({ where: Condition.schema, swatch: Hue })),
            }),
        ])
        .exactOptional(),
    /** The outline of each object's avatar, round when absent. */
    shape: AvatarShape.exactOptional(),
    /** What an object meets while it is unread, and the method that marks it as read. */
    unread: schema.object({ when: Condition.schema, read: schema.string().min(1) }).exactOptional(),
    /** The field storing each object's cover, and the limits of a stored cover's image. */
    cover: schema
        .object({ field: schema.string().min(1), limits: ObjectFileLimits.exactOptional() })
        .exactOptional(),
    /** The fields counting what is completed of an object, and all that counts. */
    progress: schema
        .object({ completed: schema.string().min(1), total: schema.string().min(1) })
        .exactOptional(),
    /** The fields a card shows beside the chip. */
    card: schema.array(schema.string().min(1)).exactOptional(),
    /** The fields people inspect and set on one object, in order, some under a condition. */
    properties: schema
        .array(
            schema.union([
                schema.string().min(1),
                schema.object({
                    field: schema.string().min(1),
                    where: Condition.schema.exactOptional(),
                    members: schema.record(schema.string(), Condition.schema).exactOptional(),
                    tone: schema
                        .object({
                            danger: Condition.schema.exactOptional(),
                            warning: Condition.schema.exactOptional(),
                        })
                        .exactOptional(),
                }),
            ]),
        )
        .exactOptional(),
    /** The layouts lists show the objects in, the first one by default. */
    layouts: schema.array(Layout).min(1).exactOptional(),
});
/** The presentation of an object type. */
export type Presentation = schema.Infer<typeof PresentationSchema>;

/** The conditions under which a field's value shows in each tone. */
export type PropertyTones = NonNullable<
    Exclude<NonNullable<Presentation["properties"]>[number], string>["tone"]
>;

/** The presentation of an object type, and how an object's row reads through it. */
export const Presentation = Object.assign(PresentationSchema, {
    /** The tones of values, the stronger first. */
    tones: VALUE_TONES,

    /** Read an object's title from its row, else the time that titles it, none without either. */
    title(
        presentation: Presentation,
        row: Readonly<Record<string, JsonValue | undefined>>,
        localization: Localization,
    ): string | undefined {
        // take the title of a predefined object
        const { id } = row;
        const predefined = typeof id === "string" ? presentation.titles?.[id] : undefined;
        const own = presentation.title === undefined ? undefined : row[presentation.title];
        const stored = predefined ?? own;

        // render a message title in the reader's locale
        const parsed = Message.safeParse(stored);
        const title = parsed.success ? localization.render(parsed.data) : stored;
        if (typeof title === "string" && title !== "") {
            return title;
        }

        // write the time of an object without a title
        const { reference } = presentation;
        const time = reference === undefined ? undefined : row[reference];

        return typeof time === "number" ? localization.date(time, TITLE_TIME) : undefined;
    },

    /** Read an object's subtitle from its row, none when empty. */
    subtitle(
        presentation: Presentation,
        row: Readonly<Record<string, JsonValue | undefined>>,
    ): string | undefined {
        const stored = presentation.subtitle === undefined ? undefined : row[presentation.subtitle];

        return typeof stored === "string" && stored !== "" ? stored : undefined;
    },

    /** Read an object's cover from its row, none without an image. */
    cover(
        presentation: Presentation,
        row: Readonly<Record<string, JsonValue | undefined>>,
    ): Cover | undefined {
        // read the stored cover, else the cover field's image, centred
        const stored = presentation.cover === undefined ? undefined : row[presentation.cover.field];
        const cover = Cover.safeParse(stored);
        const file = ObjectFile.safeParse(stored);

        return cover.success
            ? cover.data
            : file.success && ObjectFile.isImage(file.data)
              ? { file: file.data, focus: COVER_FOCUS }
              : undefined;
    },

    /** Read the image an object is, such as an image file, none for one that only has a cover. */
    picture(
        presentation: Presentation,
        row: Readonly<Record<string, JsonValue | undefined>>,
    ): ObjectFile | undefined {
        const { cover } = presentation;
        const isOwn = cover !== undefined && cover.field !== PresentableField.cover;

        return isOwn ? Presentation.cover(presentation, row)?.file : undefined;
    },

    /** Read the field with the image an object's icon shows: its icon's, else its picture's. */
    imageField({ icon, cover }: Presentation): string {
        return icon !== undefined && "field" in icon && icon.field !== undefined
            ? icon.field
            : (cover?.field ?? PresentableField.icon);
    },

    /** Read how far an object is from its row, none where nothing counts. */
    progress(
        { progress }: Presentation,
        row: Readonly<Record<string, unknown>>,
    ): { readonly completed: number; readonly total: number } | undefined {
        // read both counts
        const completed = progress === undefined ? undefined : row[progress.completed];
        const total = progress === undefined ? undefined : row[progress.total];

        return typeof completed === "number" && typeof total === "number" && total > 0
            ? { completed, total }
            : undefined;
    },

    /** Read the fields a presentation draws: its title, icon, color and cover. */
    fields(presentation: Presentation): readonly string[] {
        const { title, icon, color, cover } = presentation;

        return [title, icon, color, cover].flatMap((piece) =>
            piece === undefined
                ? []
                : typeof piece === "string"
                  ? [piece]
                  : "field" in piece
                    ? [piece.field]
                    : [],
        );
    },

    /** List the columns a presentation reads: its title, subtitle, icon, color and cover. */
    columns(presentation: Presentation): readonly string[] {
        const { title, subtitle, icon, color, cover } = presentation;
        const fields = [
            title,
            subtitle,
            icon !== undefined && "field" in icon ? icon.field : undefined,
            icon !== undefined && "choice" in icon ? icon.choice : undefined,
            color === undefined || "conditions" in color
                ? undefined
                : "field" in color
                  ? color.field
                  : color.choice,
            cover?.field,
        ];

        return fields.filter((name) => name !== undefined);
    },
});

/** Objects shown by title, subtitle, icon, color and cover in pickers, mentions and titles. */
export const Presentable = {
    /** Add a presented definition's icon, color and cover fields, refusing a declared namesake. */
    expand<Definition extends ObjectDefinition>(
        definition: Definition,
    ): Erasure<Definition, "fields"> {
        // leave a definition presenting nothing
        const options = Presentable.options(definition);
        if (options === undefined) {
            return definition;
        }

        // add each stored piece's field: a glyph, or an icon with images
        const { icon } = options;
        const limits = Presentable.iconLimits(icon);
        const stored =
            icon === true
                ? Presentable.glyphField()
                : limits === undefined
                  ? undefined
                  : Presentable.iconField(limits);
        const added: Record<string, Field> = {
            ...(stored === undefined ? {} : { icon: stored }),
            ...(options.color === true ? { color: Presentable.colorField() } : {}),
            ...(options.cover === undefined || "field" in options.cover
                ? {}
                : { cover: Presentable.coverField(options.cover.limits) }),
        };
        const declared = definition.fields ?? {};
        const taken = Object.keys(added).find((name) => Object.hasOwn(declared, name));
        if (taken !== undefined) {
            throw new TypeError(
                `object '${definition.name}' cannot declare field '${taken}': its presentation adds it`,
            );
        }

        return { ...definition, fields: { ...declared, ...added } };
    },

    /** Resolve a definition's presentation to its fields, a title for every type. */
    of(
        definition: Pick<ObjectDefinition, "name" | "presentable" | "fields" | "nested" | "timed">,
    ): Presentation {
        // title by the given field or the first title field, decorating only a presentable type
        const options = Presentable.options(definition) ?? {};
        const fields = definition.fields ?? {};
        const [given, other] = [options.title ?? []].flat();
        const isVariant = given !== undefined && fields[given]?.type === "variant";
        const reference = isVariant ? given : other;
        const title = isVariant
            ? undefined
            : (given ?? TITLE_FIELDS.find((name) => Object.hasOwn(fields, name)));
        const isParent = title === "parent" && definition.nested !== undefined;
        if (
            title !== undefined &&
            !isParent &&
            !Presentable.isText(fields[title]) &&
            fields[title]?.isObjectReference !== true
        ) {
            throw new TypeError(
                `object '${definition.name}' presents '${title}', which is not a string or a reference field`,
            );
        }
        const isTitling =
            reference === undefined ||
            Presentable.isTime(fields, reference) ||
            Presentable.isReference(fields, reference);
        if (!isTitling) {
            throw new TypeError(
                `object '${definition.name}' takes its title from '${reference}', which is not a reference or a time field`,
            );
        }
        const { byline, subtitle, time } = options;
        const { timed } = definition;
        const placed = timed === undefined ? [] : "in" in timed ? [timed.in] : [timed.start];
        if (time !== undefined && !Presentable.isTime(fields, time) && !placed.includes(time)) {
            throw new TypeError(
                `object '${definition.name}' presents '${time}' as its time, which is not a time or a 'timed' field`,
            );
        }
        if (byline !== undefined && !Presentable.isByline(fields[byline])) {
            throw new TypeError(
                `object '${definition.name}' presents '${byline}' as its byline, which is not a string, a person or a reference field`,
            );
        }
        if (
            subtitle !== undefined &&
            !Presentable.isText(fields[subtitle]) &&
            fields[subtitle]?.valueRollup === undefined
        ) {
            throw new TypeError(
                `object '${definition.name}' presents '${subtitle}', which is not a string field`,
            );
        }
        const { icon, color, cover } = options;
        if (
            cover !== undefined &&
            "field" in cover &&
            fields[cover.field]?.source.builder !== "file"
        ) {
            throw new TypeError(
                `object '${definition.name}' presents '${cover.field}' as its cover, which is not a file field`,
            );
        }

        // take progress only from numbers
        const { progress } = options;
        const counted = progress === undefined ? [] : [progress.completed, progress.total];
        const uncounted = counted.find((name) => fields[name]?.valueType.kind !== "number");
        if (uncounted !== undefined) {
            throw new TypeError(
                `object '${definition.name}' presents '${uncounted}' as its progress, which is not a number field`,
            );
        }

        // take a choice's icon and color only from a field with choices
        for (const chosen of [icon, color]) {
            const name = Presentable.choiceField(chosen);
            const type = name === undefined ? undefined : fields[name]?.type;
            const isKind = type === "variant" && chosen === icon;
            if (name !== undefined && type !== "enum" && type !== "state" && !isKind) {
                throw new TypeError(
                    `object '${definition.name}' presents the choice of '${name}', which is not an enum or a state field`,
                );
            }
        }

        // refuse unknown choices
        const portraits = typeof icon === "object" && "portraits" in icon ? icon.portraits : [];
        const choices = fields[Presentable.choiceField(icon) ?? ""]?.choices ?? [];
        const unlisted = portraits?.find((name) => !choices.some(({ value }) => value === name));
        if (unlisted !== undefined) {
            throw new TypeError(
                `object '${definition.name}' presents portraits of '${unlisted}', which is not a choice of its icon`,
            );
        }

        // show members under conditions only of a struct field that has them
        for (const property of options.properties ?? []) {
            if (typeof property === "string" || property.members === undefined) {
                continue;
            }
            const type = fields[property.field]?.valueType;
            const known = type?.kind === "struct" ? type.members.map((each) => each.name) : [];
            const unknown = Object.keys(property.members).find((member) => !known.includes(member));
            if (unknown !== undefined) {
                throw new TypeError(
                    `object '${definition.name}' presents '${property.field}.${unknown}', which is not a member of a struct field`,
                );
            }
        }

        return PresentationSchema.parse({
            ...(title === undefined ? {} : { title }),
            ...(reference === undefined ? {} : { reference }),
            ...(options.time === undefined ? {} : { time: options.time }),
            ...(options.titles === undefined ? {} : { titles: options.titles }),
            ...(options.address === undefined ? {} : { address: options.address }),
            ...(byline === undefined ? {} : { byline }),
            ...(options.subtitle === undefined ? {} : { subtitle: options.subtitle }),
            ...(icon === undefined ? {} : { icon: Presentable.icon(icon) }),
            ...(color === undefined ? {} : { color: Presentable.color(color) }),
            ...(options.shape === undefined ? {} : { shape: options.shape }),
            ...(options.unread === undefined
                ? {}
                : {
                      unread: {
                          when: Condition.json(options.unread.when),
                          read: options.unread.read,
                      },
                  }),
            ...(cover === undefined
                ? {}
                : "field" in cover
                  ? { cover: { field: cover.field } }
                  : { cover: { field: PresentableField.cover, limits: cover.limits } }),
            ...(progress === undefined ? {} : { progress }),
            ...(options.card === undefined ? {} : { card: options.card }),
            ...(options.properties === undefined
                ? {}
                : { properties: options.properties.map((each) => Presentable.property(each)) }),
            ...(options.layouts === undefined ? {} : { layouts: options.layouts }),
        });
    },

    /** Read a definition's presentation options, a glyph and a stored color for `true`. */
    options(definition: Pick<ObjectDefinition, "presentable">): PresentableOptions | undefined {
        // present nothing without the trait
        const presentable = definition.presentable;
        if (presentable === undefined) {
            return undefined;
        }

        // refuse an option presentation does not know, such as a misspelt one
        const options: PresentableOptions =
            presentable === true ? { icon: true, color: true } : presentable;
        const unknown = Object.keys(options).find((key) => !PRESENTABLE_OPTIONS.has(key));
        if (unknown !== undefined) {
            throw new TypeError(
                `presentable option '${unknown}' is invalid: presentation knows no such option`,
            );
        }

        return options;
    },

    /** Resolve a declared icon to the field it is read from, or to the one icon it is. */
    icon(icon: NonNullable<PresentableOptions["icon"]>): Presentation["icon"] {
        // store an icon chosen per object
        if (icon === true) {
            return { field: PresentableField.icon };
        }
        // show one icon of a set
        else if (typeof icon === "string") {
            return { fixed: IconName.parse(icon) };
        }
        // store an icon per object, images within limits, else show a choice's
        else if ("choice" in icon && "limits" in icon) {
            const { choice, limits, portraits } = icon;

            return {
                field: PresentableField.icon,
                limits,
                choice,
                ...(portraits === undefined ? {} : { portraits: [...portraits] }),
            };
        }
        // show the icon of a field's choice
        else if ("choice" in icon) {
            return { choice: icon.choice };
        }
        // store an icon per object, images within limits
        else {
            return { field: PresentableField.icon, limits: icon };
        }
    },

    /** Resolve an inspected field, with the condition an object meets to show it. */
    property(
        property: NonNullable<PresentableOptions["properties"]>[number],
    ): NonNullable<Presentation["properties"]>[number] {
        // keep a field without conditions as it is
        if (typeof property === "string") {
            return property;
        }

        // resolve the conditions on the field and its members
        const { field: name, where, members, tone } = property;

        return {
            field: name,
            ...(where === undefined ? {} : { where: Condition.json(where) }),
            ...(members === undefined ? {} : { members: closedConditions(members) }),
            ...(tone === undefined ? {} : { tone: closedConditions(tone) }),
        };
    },

    /** Resolve a declared color to the field it is read from, or to its conditions. */
    color(color: NonNullable<PresentableOptions["color"]>): Presentation["color"] {
        // store a color chosen per object
        if (color === true) {
            return { field: PresentableField.color };
        }
        // show the color of a field's choice
        else if ("choice" in color) {
            return { choice: color.choice };
        }
        // color by the first condition met
        else {
            return {
                conditions: color.map((each) => ({
                    where: Condition.json(each.where),
                    swatch: each.swatch,
                })),
            };
        }
    },

    /** Read the field a piece takes its choice from, none for a piece stored or fixed. */
    choiceField(
        piece: PresentableOptions["icon"] | PresentableOptions["color"],
    ): string | undefined {
        return typeof piece === "object" && "choice" in piece ? piece.choice : undefined;
    },

    /** Read the limits of the images objects store as their icon, none for a type storing none. */
    iconLimits(icon: PresentableOptions["icon"]): ObjectFileLimits | undefined {
        // store none for a glyph, an icon of a set or a choice's alone
        if (typeof icon !== "object") {
            return undefined;
        } else if ("choice" in icon) {
            return "limits" in icon ? icon.limits : undefined;
        } else {
            return icon;
        }
    },

    /** Decide whether a path refers to an object: a reference, or a member of a variant's kinds. */
    isReference(fields: Readonly<Record<string, Field>>, path: string): boolean {
        // read the field, and the member of its kinds
        const [name = "", member] = path.split(".");
        const type = fields[name]?.valueType;

        return (
            (member === undefined && fields[name]?.isObjectReference === true) ||
            (type?.kind === "variant" &&
                type.kinds.some(({ members }) =>
                    members.some(
                        (each) =>
                            (member === undefined || each.name === member) &&
                            REFERRING_KINDS.has(each.type.kind),
                    ),
                ))
        );
    },

    /** Decide whether a name is that of a time: a field, or a stored time. */
    isTime(fields: Readonly<Record<string, Field>>, name: string): boolean {
        return fields[name]?.type === "time" || STORED_TIMES.has(name);
    },

    /** Decide whether a field says who an object is from: text, a person or another object. */
    isByline(declared: Field | undefined): boolean {
        return (
            Presentable.isText(declared) ||
            declared?.isObjectReference === true ||
            declared?.type === "subject" ||
            declared?.valueRollup !== undefined
        );
    },

    /** Decide whether a field stores text a title shows: plain text, a choice or a message. */
    isText(declared: Field | undefined): boolean {
        const type = declared?.type;

        return type === "string" || type === "text" || type === "enum" || type === "message";
    },

    /** The field storing an object's icon: an emoji, a set's icon or an image within limits. */
    iconField(limits: ObjectFileLimits) {
        return field
            .json<Icon>(Icon, { blobs: "file.parts", limits })
            .optional()
            .labeled(t.context("label")`icon`);
    },

    /** The field storing an object's icon as a glyph, which takes no image. */
    glyphField() {
        return field
            .json<Icon>(Glyph)
            .optional()
            .labeled(t.context("label")`icon`);
    },

    /** The field storing an object's color. */
    colorField() {
        return field
            .enum(Hue.choices)
            .optional()
            .labeled(t.context("label")`color`);
    },

    /** The field storing an object's cover, an image within limits. */
    coverField(limits: ObjectFileLimits) {
        return field
            .json(Cover, { blobs: "file.parts", limits })
            .optional()
            .labeled(t.context("label")`cover`);
    },
};

/** Show objects with an icon, a cover and a color. */
export const presentable = callableTrait("presentable", {}, true);

/** The trait that derives PRESENT from list on presentable types. */
export const presentableTrait: TraitBehavior<{ readonly listing: string }> = {
    key: "presentable",
    options: (definition) => {
        // find the type's list permission, else its read permission
        const methods = Object.values(definition.methods ?? {});
        const listing =
            methods.find((declared) => declared.kind === "list")?.permission ??
            methods.find((declared) => declared.kind === "get")?.permission;

        return definition.presentable === undefined || listing === undefined
            ? undefined
            : { listing };
    },
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    // derive PRESENT from the list permission
    policy: (options) => ({ permissions: { [PRESENT]: permission(options.listing) } }),
};

/** Close each of some named conditions over its variables. */
function closedConditions(
    conditions: Readonly<Record<string, OpenCondition>>,
): Readonly<Record<string, JsonCondition>> {
    return Object.fromEntries(
        Object.entries(conditions).map(([name, each]) => [name, Condition.json(each)]),
    );
}
