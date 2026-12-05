import { t } from "@destack/locale";
import { Cover, type ObjectRow, type ObjectType, Place } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type JsonValue, present, schema } from "@destack/schema";
import { Hue } from "@destack/style";
import {
    createSignal,
    type JSX,
    ObjectLookupContext,
    omit,
    provide,
    Show,
    untrack,
    useActions,
    useAppearance,
    useClient,
    useContext,
    useLocale,
    useText,
} from "@destack/view";
import { Editable } from "../editable/index.ts";
import { Glyph } from "../glyph/index.ts";
import {
    PageCover,
    PageDescription,
    PageHeader,
    PageIcon,
    PageTitle,
    type PageElementProperties,
} from "../page/index.ts";
import { FilesContext, GlyphInput } from "../value-field/index.ts";

/** The properties of an object's page header. */
export type ObjectHeaderProperties = PageElementProperties & {
    /** The object's type, whose presentation says which fields the header shows. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
};

/** Render an object's page header: its cover, icon, title and description, each set in place. */
export function ObjectHeader(properties: ObjectHeaderProperties): JSX.Element {
    // read how the type presents its objects, which stays for the header's lifetime
    const object = untrack(() => properties.object);
    const { title, subtitle, icon, cover } = object.presentation;
    const locale = useLocale();
    const appearance = useAppearance(object);

    // set each field through its action where the header is, the object's place
    const actions = useActions();
    const reference = () => object.reference(properties.row.scope, properties.row.id);
    const [header, setHeader] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const set = (field: string, value: JsonValue | undefined) =>
        actions.start(object.setter(field), header() ?? null, { [field]: value });
    const place = provide(() => Place.current(reference()));

    return (
        <PageHeader
            {...omit(properties, "object", "row")}
            ref={(element: HTMLElement) => {
                place(element);
                setHeader(element);
            }}
        >
            {/* Cover */}
            {cover !== undefined && (
                <ObjectCover reference={reference()} row={properties.row} field={cover.field} />
            )}

            {/* Icon: the object's own in a picker, else the type's; a choice's shows with its field */}
            {icon !== undefined && !("choice" in icon) && (
                <PageIcon>
                    {"fixed" in icon ? (
                        <Glyph glyph={{ icon: icon.fixed }} size="lg" />
                    ) : (
                        <ObjectIcon
                            object={object}
                            row={properties.row}
                            field={icon.field}
                            set={set}
                        />
                    )}
                </PageIcon>
            )}

            {/* Title */}
            <PageTitle>
                {title === undefined ? (
                    appearance(properties.row).title
                ) : (
                    <Editable
                        required
                        value={schema.string().parse(properties.row[title])}
                        onValueCommitted={(value) => set(title, value)}
                    />
                )}
            </PageTitle>

            {/* Description: rich text as it reads, which its own editor changes, else a string */}
            {subtitle !== undefined && (
                <PageDescription>
                    {object.fields[subtitle]?.type === "text" ? (
                        <Show when={properties.row.id} keyed>
                            {(id) => (
                                <ObjectText
                                    object={object}
                                    scope={properties.row.scope}
                                    id={id}
                                    field={subtitle}
                                />
                            )}
                        </Show>
                    ) : (
                        <Editable
                            multiline
                            placeholder={locale.render(t.context("label")`Add a description…`)}
                            value={schema.string().nullish().parse(properties.row[subtitle]) ?? ""}
                            onValueCommitted={(value) => set(subtitle, value)}
                        />
                    )}
                </PageDescription>
            )}
        </PageHeader>
    );
}

/** Render an object's cover from its stored image, nothing without one. */
function ObjectCover(properties: {
    /** The object's reference. */
    readonly reference: ObjectReference;
    /** The object. */
    readonly row: ObjectRow;
    /** The field storing the cover. */
    readonly field: string;
}): JSX.Element {
    // address the image below the page's origin
    const lookup = present(useContext(ObjectLookupContext), "the object lookup of a mounted view");
    const cover = () => {
        const stored = properties.row[properties.field];

        return stored === undefined || stored === null ? undefined : Cover.parse(stored);
    };

    return (
        <Show when={cover()}>
            {(shown) => (
                <PageCover
                    source={lookup.address(properties.reference, properties.field)}
                    focus={shown().focus}
                />
            )}
        </Show>
    );
}

/** Render an object's stored icon in a picker that changes it, tinted by its color. */
function ObjectIcon(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field storing the icon. */
    readonly field: string;
    /** Set a field through its action. */
    readonly set: (field: string, value: JsonValue | undefined) => void;
}): JSX.Element {
    // read the type and the icon's field, which stay for the picker's lifetime
    const { object, field } = untrack(() => ({
        object: properties.object,
        field: properties.field,
    }));
    const { icon, color } = object.presentation;
    const locale = useLocale();
    const objects = useClient({ type: object });

    // send images to the object's collection where its icons take images
    const hasImages = icon !== undefined && "limits" in icon && icon.limits !== undefined;
    const files = () =>
        hasImages
            ? {
                  collection: objects.type,
                  object: object.reference(properties.row.scope, properties.row.id),
              }
            : null;

    // set the icon through its action, tinting icons by the object's color where it has one
    const setter = object.setter(field);
    const input = present(
        setter.inputs.find(({ name }) => name === field),
        `the input of '${setter.name}'`,
    );
    const colorField = color !== undefined && "field" in color ? color.field : undefined;
    const hue = () => {
        const stored = colorField === undefined ? undefined : properties.row[colorField];

        return stored === undefined || stored === null ? undefined : Hue.parse(stored);
    };

    return (
        <FilesContext value={files()}>
            <GlyphInput
                type={input.value}
                aria-label={locale.render(setter.title)}
                required={false}
                disabled={false}
                size="xl"
                value={properties.row[field] ?? undefined}
                onValueChange={(value) => properties.set(field, value)}
                color={hue()}
                onColorChange={
                    colorField === undefined
                        ? undefined
                        : (picked) => properties.set(colorField, picked)
                }
            />
        </FilesContext>
    );
}

/** Render an object's rich text as it reads, following it live. */
function ObjectText(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object's scope. */
    readonly scope: string;
    /** The object's identifier. */
    readonly id: string;
    /** The field storing the text. */
    readonly field: string;
}): JSX.Element {
    // follow the one object's text, which a new object renders anew
    const { object, id, field } = untrack(() => ({
        object: properties.object,
        id: properties.id,
        field: properties.field,
    }));
    const text = useText(object, id, field, { scope: () => properties.scope });

    return <>{text.text()}</>;
}
