import { callableTrait, type TraitBehavior } from "./trait.ts";
import { DESCRIBE, permission } from "@destack/access";
import { IconName } from "@destack/icon/name";
import { Hue } from "@destack/style";
import { type SchemaRegistry, type JsonValue, schema } from "@destack/schema";
import { type Localization, Message, t } from "@destack/locale";
import { field, type Field } from "../field/field.ts";
import type { ObjectDefinition } from "../object/object.ts";
import type { Erasure } from "./trait.ts";
import { ObjectFileLimits, ObjectFile } from "../file/file.ts";
import { TextList } from "../field/list.ts";
import { Condition, type OpenCondition } from "@destack/db";
import { ObjectView } from "../presentation/view.ts";

/** The options a type's presentation takes. */
const PRESENTABLE_OPTIONS: ReadonlySet<string> = new Set<keyof PresentableOptions>([
    "title",
    "subtitle",
    "icon",
    "color",
    "cover",
    "card",
    "properties",
    "views",
]);

/** The fields an object is titled by when its type names none, the first one it has. */
const TITLE_FIELDS = ["title", "name"] as const;

/** The longest emoji in UTF-16 code units: 15, the longest RGI sequence. */
const EMOJI_LENGTH = 15;

/** The fields a presented type stores each object's icon, color and cover in. */
export const PresentableField = { icon: "icon", color: "color", cover: "cover" } as const;

/** The ways to choose an object's icon: an emoji or an icon set's icon. */
const CHOICES = [
    schema.object({
        /** The emoji. */
        emoji: schema.emoji().max(EMOJI_LENGTH),
    }),
    schema.object({
        /** The icon's name in the icon set. */
        icon: IconName,
    }),
] as const;

/** An object's icon chosen from an emoji or an icon set, without images. */
export const ChosenIcon = schema
    .union([...CHOICES])
    .meta({ id: "object.chosen-icon", title: "Icon" });
/** An object's icon chosen from an emoji or an icon set, without images. */
export type ChosenIcon = schema.Infer<typeof ChosenIcon>;

/** An object's icon: an emoji, an icon set's icon, or an image. */
export const Icon = schema
    .union([
        ...CHOICES,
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
        /** The point the banner centres on, from 0 at the top to 1 at the bottom. */
        focus: schema.number().min(0).max(1),
    })
    .meta({ id: "object.cover", title: "Cover" });
/** An object's cover. */
export type Cover = schema.Infer<typeof Cover>;

/** The schemas every reader of a description has as code, which descriptions refer to by id. */
export const OBJECT_SCHEMAS: SchemaRegistry = {
    "object.chosen-icon": ChosenIcon,
    "object.icon": Icon,
    "object.cover": Cover,
    "object.file": ObjectFile,
    "object.text-list": TextList,
};

/** How an object type presents its objects, piece by piece. */
export interface PresentableOptions {
    /** The field titling each object, a string or a reference, `title` or `name` when absent. */
    readonly title?: string;
    /** The field shown under the title. */
    readonly subtitle?: string;
    /** Each object's icon: chosen, with images within limits, a set's icon, or a choice's. */
    readonly icon?: true | string | ObjectFileLimits | PresentableChoice;
    /** Each object's color: stored, else by its id or none, by conditions, or a choice's. */
    readonly color?:
        | true
        | PresentableColor
        | readonly { readonly where: OpenCondition; readonly swatch: Hue }[]
        | PresentableChoice;
    /** The limits of each object's cover image, none when absent. */
    readonly cover?: ObjectFileLimits;
    /** The fields a card shows beside the chip. */
    readonly card?: readonly string[];
    /** The fields people inspect and set on one object, in order. */
    readonly properties?: readonly string[];
    /** The views lists show the objects in, the first one by default. */
    readonly views?: readonly ObjectView[];
}

/** A stored color, and the color of an object that stores none, which `true` declares as none. */
export interface PresentableColor {
    /** The color while none is stored: none, or the hue its id picks. */
    readonly unset: ColorUnset;
}

/** The color of an object that stores none: none, or the hue its id picks. */
export type ColorUnset = "none" | "id";

/** The enum or state field whose current choice gives each object its icon or color. */
export interface PresentableChoice {
    /** The field, such as a task's status. */
    readonly choice: string;
}

/** The presentation a type declares: a chosen icon and a stored color, or each piece set. */
export type PresentableDefinition = true | PresentableOptions;

/** The fields presentation adds: the chosen icon, the color and the cover. */
export type PresentationFieldsOf<Presenting> = Presenting extends PresentableDefinition
    ? (Presenting extends { readonly icon: PresentableChoice }
          ? {}
          : Presenting extends true | { readonly icon: true | ObjectFileLimits }
            ? {
                  /** The object's icon. */
                  readonly icon: ReturnType<typeof Presentable.iconField>;
              }
            : {}) &
          (Presenting extends true | { readonly color: true | PresentableColor }
              ? {
                    /** The object's color. */
                    readonly color: ReturnType<typeof Presentable.colorField>;
                }
              : {}) &
          (Presenting extends { readonly cover: ObjectFileLimits }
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
    /** The field shown under the title. */
    subtitle: schema.string().min(1).exactOptional(),
    /** The icon field and the limits of its images, or the icon of every object. */
    icon: schema
        .union([
            schema.object({
                field: schema.string().min(1),
                limits: ObjectFileLimits.exactOptional(),
            }),
            schema.object({ fixed: IconName }),
            schema.object({ choice: schema.string().min(1) }),
        ])
        .exactOptional(),
    /** Each object's color: its field, or conditions, the first met winning. */
    color: schema
        .union([
            schema.object({ field: schema.string().min(1), unset: schema.enum(["none", "id"]) }),
            schema.object({ choice: schema.string().min(1) }),
            schema.object({
                conditions: schema.array(schema.object({ where: Condition.schema, swatch: Hue })),
            }),
        ])
        .exactOptional(),
    /** The field storing each object's cover, and the limits of its image. */
    cover: schema
        .object({ field: schema.string().min(1), limits: ObjectFileLimits })
        .exactOptional(),
    /** The fields a card shows beside the chip. */
    card: schema.array(schema.string().min(1)).exactOptional(),
    /** The fields people inspect and set on one object, in order. */
    properties: schema.array(schema.string().min(1)).exactOptional(),
    /** The views lists show the objects in, the first one by default. */
    views: schema.array(ObjectView).min(1).exactOptional(),
});
/** The presentation of an object type. */
export type Presentation = schema.Infer<typeof PresentationSchema>;

/** The presentation of an object type, and how an object's row reads through it. */
export const Presentation = Object.assign(PresentationSchema, {
    /** Read an object's title field from its row, rendering a message, none when it has none. */
    title(
        presentation: Presentation,
        row: Readonly<Record<string, JsonValue | undefined>>,
        localization: Localization,
    ): string | undefined {
        // render a message title in the reader's locale
        const stored = presentation.title === undefined ? undefined : row[presentation.title];
        const parsed = Message.safeParse(stored);
        const title = parsed.success ? localization.render(parsed.data) : stored;

        return typeof title === "string" && title !== "" ? title : undefined;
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

    /** Project a row onto its presentation: id, title, subtitle, icon, color, cover. */
    describe(
        presentation: Presentation,
        row: Readonly<Record<string, JsonValue | undefined>>,
    ): Record<string, JsonValue> {
        // list the fields the presentation reads
        const { title, subtitle, icon, color, cover } = presentation;
        const fields = [
            "id",
            title,
            subtitle,
            icon === undefined || "fixed" in icon
                ? undefined
                : "field" in icon
                  ? icon.field
                  : icon.choice,
            color === undefined || "conditions" in color
                ? undefined
                : "field" in color
                  ? color.field
                  : color.choice,
            cover?.field,
        ];

        // take each listed field the row has
        return Object.fromEntries(
            fields.flatMap((name) => {
                const value = name === undefined ? undefined : row[name];

                return name === undefined || value === undefined ? [] : [[name, value]];
            }),
        );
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

        // add each stored piece's field: a chosen icon, or one with images
        const { icon } = options;
        const stored =
            icon === true
                ? Presentable.chosenIconField()
                : typeof icon === "object" && !("choice" in icon)
                  ? Presentable.iconField(icon)
                  : undefined;
        const added: Record<string, Field> = {
            ...(stored === undefined ? {} : { icon: stored }),
            ...(Presentable.isStoredColor(options.color)
                ? { color: Presentable.colorField() }
                : {}),
            ...(options.cover === undefined
                ? {}
                : { cover: Presentable.coverField(options.cover) }),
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
    of(definition: Pick<ObjectDefinition, "name" | "presentable" | "fields">): Presentation {
        // title by the given field or the first title field, decorating only a presentable type
        const options = Presentable.options(definition) ?? {};
        const fields = definition.fields ?? {};
        const title = options.title ?? TITLE_FIELDS.find((name) => Object.hasOwn(fields, name));
        if (
            title !== undefined &&
            !Presentable.isText(fields[title]) &&
            fields[title]?.isObjectReference !== true
        ) {
            throw new TypeError(
                `object '${definition.name}' presents '${title}', which is not a string or a reference field`,
            );
        }
        const { subtitle } = options;
        if (subtitle !== undefined && !Presentable.isText(fields[subtitle])) {
            throw new TypeError(
                `object '${definition.name}' presents '${subtitle}', which is not a string field`,
            );
        }
        const { icon, color } = options;

        // take a choice's icon and color only from a field with choices
        for (const chosen of [icon, color]) {
            const name = Presentable.choiceField(chosen);
            const type = name === undefined ? undefined : fields[name]?.type;
            if (name !== undefined && type !== "enum" && type !== "state") {
                throw new TypeError(
                    `object '${definition.name}' presents the choice of '${name}', which is not an enum or a state field`,
                );
            }
        }

        return PresentationSchema.parse({
            ...(title === undefined ? {} : { title }),
            ...(options.subtitle === undefined ? {} : { subtitle: options.subtitle }),
            ...(icon === undefined ? {} : { icon: Presentable.icon(icon) }),
            ...(color === undefined ? {} : { color: Presentable.color(color) }),
            ...(options.cover === undefined
                ? {}
                : { cover: { field: PresentableField.cover, limits: options.cover } }),
            ...(options.card === undefined ? {} : { card: options.card }),
            ...(options.properties === undefined ? {} : { properties: options.properties }),
            ...(options.views === undefined ? {} : { views: options.views }),
        });
    },

    /** Read a definition's presentation options, a chosen icon and a stored color for `true`. */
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
        // show the icon of a field's choice
        else if ("choice" in icon) {
            return { choice: icon.choice };
        }
        // store an icon per object, images within limits
        else {
            return { field: PresentableField.icon, limits: icon };
        }
    },

    /** Tell whether a declared color is stored per object. */
    isStoredColor(color: PresentableOptions["color"]): boolean {
        return color === true || (color !== undefined && "unset" in color);
    },

    /** Resolve a declared color to the field it is read from, or to its conditions. */
    color(color: NonNullable<PresentableOptions["color"]>): Presentation["color"] {
        // store a color chosen per object, none while unset
        if (color === true) {
            return { field: PresentableField.color, unset: "none" };
        }
        // store a color chosen per object, else the hue its id picks
        else if ("unset" in color) {
            return { field: PresentableField.color, unset: color.unset };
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

    /** The field storing an object's icon chosen from an emoji or an icon set, without images. */
    chosenIconField() {
        return field
            .json<Icon>(ChosenIcon)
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

/** The trait that derives DESCRIBE from read on presentable types. */
export const presentableTrait: TraitBehavior<{ readonly reading: string }> = {
    key: "presentable",
    options: (definition) => {
        // find the type's read permission
        const methods = Object.values(definition.methods ?? {});
        const reading =
            methods.find((declared) => declared.kind === "get")?.permission ??
            methods.find((declared) => declared.kind === "list")?.permission;

        return definition.presentable === undefined || reading === undefined
            ? undefined
            : { reading };
    },
    columns: () => ({}),
    constraints: () => [],
    methods: () => ({}),
    // derive DESCRIBE from the read permission
    policy: (options) => ({ permissions: { [DESCRIBE]: permission(options.reading) } }),
};
