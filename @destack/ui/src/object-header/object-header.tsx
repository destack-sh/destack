import { t } from "@destack/locale";
import { Cover, type ObjectRow, type ObjectType, Place } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import { type JsonValue, present, schema } from "@destack/schema";
import * as style from "@destack/style";
import { transition } from "@destack/theme/motion";
import { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, icon, size, space } from "@destack/theme/tokens.stylex";
import {
    ActionRegistry,
    createSignal,
    type JSX,
    ObjectLookupContext,
    omit,
    place,
    Show,
    untrack,
    useActions,
    useAppearance,
    useClient,
    useContext,
    useEnvironment,
    useLocale,
} from "@destack/view";
import { Editable } from "../editable/index.ts";
import { Glyph } from "../glyph/index.ts";
import { ObjectText } from "./text.tsx";
import { ObjectTitleInput } from "./title.tsx";
import {
    PageCover,
    PageDescription,
    PageHeader,
    PageIcon,
    PageTitle,
    type PageElementProperties,
} from "../page/index.ts";
import { Button } from "../button/index.ts";
import {
    GlyphPicker,
    GlyphPickerContent,
    GlyphPickerTabs,
    GlyphPickerTrigger,
} from "../glyph-picker/index.ts";
import { Icon } from "../icon/index.ts";
import { Popover, PopoverTrigger } from "../popover/index.ts";
import {
    FilesContext,
    type GlyphInputProperties,
    type ObjectFiles,
    useGlyphInput,
} from "../value-field/index.ts";
import { headerMarker } from "./marker.stylex.ts";

/** The state of a header with a cover, whose button adding an icon then sits below it. */
const COVERED = ":has(> [data-slot=page-cover])";

/** The styles of an object's page header: its icon, and the button adding one, shown on hover. */
const styles = style.create({
    // place the button adding an icon over the page's padding above the header
    header: {
        position: "relative",
    },
    // take no room without an icon, its button then placed above the header, else below its cover
    slot: {
        display: {
            default: null,
            ":has([data-slot=object-icon-add])": {
                default: "contents",
                [style.when.ancestor(COVERED, headerMarker)]: "flex",
            },
        },
    },
    // set the icon bare on the page, as a document's, its glyph in the title's column
    icon: {
        marginInlineStart: `calc((${icon.xl} - ${size[3]}) / 2)`,
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    add: {
        position: { default: "absolute", [style.when.ancestor(COVERED, headerMarker)]: "static" },
        insetBlockEnd: "100%",
        insetInlineStart: 0,
        marginInlineStart: `calc(-1 * ${space[2]})`,
        marginBlockEnd: space[1],
        color: color.mutedForeground,
        opacity: {
            default: 0,
            ":focus-visible": 1,
            ":is([aria-expanded=true])": 1,
            [style.when.ancestor(":hover", headerMarker)]: { default: 0, [media.hover]: 1 },
        },
    },
});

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
    const appearance = useAppearance(object);
    const { subtitle, icon: glyph, cover } = object.presentation;
    const locale = useLocale();

    // set each field through its action where the header is, the object's place
    const actions = useActions();
    const reference = () => object.reference(properties.row.scope, properties.row.id);
    const [header, setHeader] = createSignal<HTMLElement | undefined>(undefined, {
        ownedWrite: true,
    });
    const set = (field: string, value: JsonValue | undefined) =>
        actions.start(object.setter(field), header() ?? null, { [field]: value });

    // write a text field, and report a failed write as a failed change
    const write = async (field: string, value: JsonValue | undefined): Promise<void> => {
        const setter = object.setter(field);
        await actions
            .run(setter, header() ?? null, { [field]: value })
            .catch((error: unknown) =>
                actions.fail(
                    ActionRegistry.change(setter, { [field]: value ?? null }, null),
                    error,
                ),
            );
    };
    const current = place(() => Place.current(reference()));

    // lock every field while the object's phase refuses changes, as in the trash
    const { clock } = useEnvironment();
    const isLocked = () => object.lifecycle.isLocked(properties.row, clock.now());

    return (
        <PageHeader
            {...omit(properties, "object", "row", "xstyle")}
            xstyle={[headerMarker, styles.header, properties.xstyle]}
            ref={(element: HTMLElement) => {
                current(element);
                setHeader(element);
            }}
        >
            {/* Cover */}
            {cover !== undefined && (
                <ObjectCover reference={reference()} row={properties.row} field={cover.field} />
            )}

            {/* Icon: the object's own in a picker, else the type's; a choice's shows with its field */}
            {glyph !== undefined && !("choice" in glyph) && (
                <PageIcon xstyle={styles.slot}>
                    {"fixed" in glyph ? (
                        <Glyph glyph={{ icon: glyph.fixed }} size="lg" />
                    ) : (
                        <ObjectIcon
                            object={object}
                            row={properties.row}
                            field={glyph.field}
                            isLocked={isLocked()}
                            set={set}
                        />
                    )}
                </PageIcon>
            )}

            {/* Title, read only while locked */}
            <PageTitle>
                <Show
                    when={!isLocked()}
                    fallback={<ObjectTitleInput object={object} row={properties.row} readonly />}
                >
                    <ObjectTitleInput
                        object={object}
                        row={properties.row}
                        autofocus={untrack(() => appearance(properties.row).isUntitled)}
                    />
                </Show>
            </PageTitle>

            {/* Description: a text field's characters, else a string */}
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
                                    placeholder={locale().render(
                                        t.context("label")`Add a description…`,
                                    )}
                                    readonly={isLocked()}
                                />
                            )}
                        </Show>
                    ) : (
                        <Editable
                            multiline
                            disabled={isLocked()}
                            placeholder={locale().render(t.context("label")`Add a description…`)}
                            value={schema.string().nullish().parse(properties.row[subtitle]) ?? ""}
                            onValueCommitted={(value) => write(subtitle, value)}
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
    /** Whether the object refuses changes, which leaves the icon as it is. */
    readonly isLocked: boolean;
    /** Set a field through its action. */
    readonly set: (field: string, value: JsonValue | undefined) => void;
}): JSX.Element {
    // read the type and the icon's field, which stay for the picker's lifetime
    const { object, field } = untrack(() => ({
        object: properties.object,
        field: properties.field,
    }));
    const { icon: glyph, color: tint } = object.presentation;
    const locale = useLocale();
    const objects = useClient({ type: object });

    // send images to the collection of the object shown now, where its icons take images
    const hasImages = glyph !== undefined && "limits" in glyph && glyph.limits !== undefined;
    const files: ObjectFiles | null = hasImages
        ? {
              collection: objects.type,
              get object() {
                  return object.reference(properties.row.scope, properties.row.id);
              },
          }
        : null;

    // set the icon through its action, tinting icons by the object's color where it has one
    const setter = object.setter(field);
    const input = present(
        setter.inputs.find(({ name }) => name === field),
        `the input of '${setter.name}'`,
    );
    const colorField = tint !== undefined && "field" in tint ? tint.field : undefined;
    const hue = () => {
        const stored = colorField === undefined ? undefined : properties.row[colorField];

        return stored === undefined || stored === null ? undefined : Hue.parse(stored);
    };

    return (
        <FilesContext value={files}>
            <ObjectIconPicker
                mixed={false}
                type={input.type}
                aria-label={locale().render(setter.title)}
                required={false}
                disabled={properties.isLocked}
                size="lg"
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

/** Render the picker of an object's icon: its tile, or a button adding one while it has none. */
function ObjectIconPicker(properties: GlyphInputProperties): JSX.Element {
    const locale = useLocale();
    const input = useGlyphInput(properties);

    return (
        <GlyphPicker
            glyph={input.glyph()}
            color={properties.color}
            onGlyphChange={input.pick}
            onColorChange={properties.onColorChange}
            onImage={input.image}
        >
            <Popover>
                <Show
                    when={input.glyph() !== undefined}
                    fallback={
                        <PopoverTrigger
                            render={(attributes) => (
                                <Button
                                    {...attributes}
                                    data-slot="object-icon-add"
                                    variant="ghost"
                                    size="sm"
                                    xstyle={[styles.add, transition.reveal]}
                                />
                            )}
                        >
                            <Icon icon="face-slightly-smiling" />
                            {locale().render(t.context("action")`Add icon`)}
                        </PopoverTrigger>
                    }
                >
                    <GlyphPickerTrigger size={properties.size} xstyle={styles.icon} />
                </Show>
                <GlyphPickerContent>
                    <GlyphPickerTabs />
                </GlyphPickerContent>
            </Popover>
        </GlyphPicker>
    );
}
