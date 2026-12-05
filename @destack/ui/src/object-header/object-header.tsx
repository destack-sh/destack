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
    // read where the object's fields show, and set each through its action where the header is
    const actions = useActions();
    const appearance = useAppearance(properties.object);
    const presentation = () => properties.object.presentation;
    const reference = () => properties.object.reference(properties.row.scope, properties.row.id);
    const [header, setHeader] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const set = (field: string, value: JsonValue | undefined) =>
        actions.start(properties.object.setter(field), header() ?? null, { [field]: value });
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
            <Show when={presentation().cover}>
                {(cover) => (
                    <ObjectCover
                        reference={reference()}
                        row={properties.row}
                        field={cover().field}
                    />
                )}
            </Show>

            {/* Icon */}
            <Show when={presentation().icon}>
                {(icon) => (
                    <PageIcon>
                        <ObjectIcon
                            object={properties.object}
                            row={properties.row}
                            set={set}
                            icon={icon()}
                        />
                    </PageIcon>
                )}
            </Show>

            {/* Title */}
            <PageTitle>
                <Show when={presentation().title} fallback={appearance(properties.row).title}>
                    {(field) => (
                        <Editable
                            required
                            value={schema.string().parse(properties.row[field()])}
                            onValueCommitted={(title) => set(field(), title)}
                        />
                    )}
                </Show>
            </PageTitle>

            {/* Description */}
            <Show when={presentation().subtitle}>
                {(field) => (
                    <PageDescription>
                        <ObjectDescription
                            object={properties.object}
                            row={properties.row}
                            field={field()}
                            set={set}
                        />
                    </PageDescription>
                )}
            </Show>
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

/** Render an object's icon: the type's own, else its stored one in a picker that changes it. */
function ObjectIcon(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The icon's field, or the icon of every object of the type. */
    readonly icon: NonNullable<ObjectType["presentation"]["icon"]>;
    /** Set a field through its action. */
    readonly set: (field: string, value: JsonValue | undefined) => void;
}): JSX.Element {
    // show the type's fixed icon as it is
    const locale = useLocale();
    const { icon } = properties;
    if ("fixed" in icon) {
        return <Glyph glyph={{ icon: icon.fixed }} size="lg" />;
    }

    // send images to the object's collection where its icons take images
    const files =
        icon.limits === undefined
            ? null
            : {
                  collection: useClient({ type: properties.object }).type,
                  object: properties.object.reference(properties.row.scope, properties.row.id),
              };

    // set the icon through its action, tinting icons by the object's color where it has one
    const setter = properties.object.setter(icon.field);
    const input = present(
        setter.inputs.find(({ name }) => name === icon.field),
        `the input of '${setter.name}'`,
    );
    const color = properties.object.presentation.color;
    const colorField = color !== undefined && "field" in color ? color.field : undefined;
    const hue = () => {
        const stored = colorField === undefined ? undefined : properties.row[colorField];

        return stored === undefined || stored === null ? undefined : Hue.parse(stored);
    };

    return (
        <FilesContext value={files}>
            <GlyphInput
                type={input.value}
                aria-label={locale.render(setter.title)}
                required={false}
                disabled={false}
                size="xl"
                value={properties.row[icon.field] ?? undefined}
                onValueChange={(value) => properties.set(icon.field, value)}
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

/** Render an object's description, its text changed in place. */
function ObjectDescription(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The field storing the description. */
    readonly field: string;
    /** Set a field through its action. */
    readonly set: (field: string, value: JsonValue | undefined) => void;
}): JSX.Element {
    // follow a text field live, else set the field's string through its action
    const locale = useLocale();
    const placeholder = () => locale.render(t.context("label")`Add a description…`);
    const isText = properties.object.fields[properties.field]?.type === "text";

    // edit a text field as one change of its whole value
    if (isText) {
        const text = useText(properties.object, properties.row.id, properties.field, {
            scope: () => properties.row.scope,
        });

        return (
            <Editable
                multiline
                placeholder={placeholder()}
                value={text.text()}
                onValueCommitted={(value) => void text.replace(value)}
            />
        );
    }

    return (
        <Editable
            multiline
            placeholder={placeholder()}
            value={schema.string().nullish().parse(properties.row[properties.field]) ?? ""}
            onValueCommitted={(value) => properties.set(properties.field, value)}
        />
    );
}
