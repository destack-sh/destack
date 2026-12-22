import type { IconDrawing, IconName } from "@destack/icon";
import { type JsonObject, SchemaReference } from "@destack/schema";
import { type JSX, omit } from "@destack/view";
import { Icon, type IconProperties } from "../icon/index.ts";
import type { ValueKind } from "./value-field.tsx";

/** The icon of each kind of value, by its name, loaded on first use. */
const ICONS: Readonly<Record<ValueKind, IconName>> = {
    text: "case-sensitive",
    number: "hash",
    boolean: "square-check",
    time: "clock",
    duration: "timer",
    date: "calendar",
    choice: "circle-chevron-down",
    person: "user",
    message: "languages",
    language: "speech",
    zone: "earth",
    url: "link",
    email: "at-sign",
    phone: "phone",
    object: "box",
    json: "braces",
    struct: "list-tree",
    variant: "shapes",
    fields: "list",
};

/** The icon of each named schema, such as a color's, in place of the JSON kind's, by name. */
const NAMED_ICONS: Readonly<Partial<Record<string, IconName>>> = {
    "style.color": "palette",
    "style.palette": "swatch-book",
    "style.gradient": "gradient",
    "style.paint": "paint-bucket",
    "style.fillStack": "layers",
    "style.dimension": "ruler",
    "style.cubicBezier": "spline",
    "style.fontFamily": "pen",
    "style.fontWeight": "letter-b",
    "style.fontStyle": "italic",
    "style.fontFeatures": "superscript",
    "style.fontVariations": "sliders-horizontal",
    "style.corners": "scan",
    "style.boxSides": "square-padding",
    "style.size": "scaling",
    "style.position": "crosshair",
    "style.opacity": "circle-half",
    "style.overflow": "crop",
    "style.stroke": "square-dashed",
    "style.shadow": "shadow",
    "style.shadowStack": "copy",
    "style.filter": "funnel",
    "style.filterStack": "sliders-vertical",
    "style.typography": "type",
    "style.textFormat": "text-align-start",
    "style.textStroke": "strikethrough",
    "style.transform": "rotate-cw",
    "style.layout": "rows-3",
    "style.transition": "timer",
    "schema.duration": "hourglass",
    "schema.dateRange": "calendar-range",
    "schema.recurrence": "repeat",
    "schema.money": "coins",
    "schema.rating": "star",
    "schema.url": "link",
    "object.icon": "face-slightly-smiling",
    "object.glyph": "face-slightly-smiling",
    "object.file": "paperclip",
    "object.cover": "image",
};

/** The properties of a value's icon, with its icon's own. */
export type ValueIconProperties = Omit<IconProperties, "icon"> & {
    /** The icon in place of its kind's. */
    readonly icon?: IconDrawing | IconName | undefined;
    /** What the value is: its kind, and the schema JSON of it meets. */
    readonly type:
        | { readonly kind: Exclude<ValueKind, "json"> }
        | { readonly kind: "json"; readonly schema: JsonObject };
};

/** Render the icon of a kind of value, another where it is given. */
export function ValueIcon(properties: ValueIconProperties): JSX.Element {
    // take the given icon, else the type's
    const icon = () => properties.icon ?? valueIcon(properties.type);
    const rest = omit(properties, "type", "icon");

    return <Icon {...rest} icon={icon()} />;
}

/** Read the icon of a kind of value: its schema's, else its kind's. */
export function valueIcon(type: ValueIconProperties["type"]): IconName {
    const schema = type.kind === "json" ? SchemaReference.root(type.schema) : null;

    return (schema === null ? undefined : NAMED_ICONS[schema]) ?? ICONS[type.kind];
}
