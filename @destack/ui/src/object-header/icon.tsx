import { ObjectAppearance, type ObjectRow, type ObjectType } from "@destack/object";
import { type JsonValue, present } from "@destack/schema";
import { Hue } from "@destack/style";
import { type JSX, Show, untrack, useActions, useClient, useLocale } from "@destack/view";
import { ObjectRowIcon } from "../avatar/index.ts";
import { GlyphPicker, GlyphPickerContent, GlyphPickerTabs } from "../glyph-picker/index.ts";
import { Popover } from "../popover/index.ts";
import {
    FilesContext,
    type GlyphInputProperties,
    type ObjectFiles,
    useGlyphInput,
} from "../value-field/index.ts";
import { isSettable, useWritable } from "./writable.ts";

/** The properties of an object's icon input. */
export interface ObjectIconInputProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The button that opens the picker. */
    readonly children: JSX.Element;
}

/** Render an object's stored icon, with the picker that sets it where people can. */
export function ObjectIconInput(properties: ObjectIconInputProperties): JSX.Element {
    // find the field of the icon
    const object = untrack(() => properties.object);
    const { icon: glyph } = object.presentation;
    const field = glyph !== undefined && "field" in glyph ? glyph.field : undefined;
    const isStored = () => field !== undefined && isSettable(object, field, properties.row);

    return (
        <Show when={isStored()} fallback={<ObjectRowIcon object={object} row={properties.row} />}>
            <ObjectIconEditor object={object} row={properties.row}>
                {properties.children}
            </ObjectIconEditor>
        </Show>
    );
}

/** Render the picker of an object's stored icon, tinted by its color, around its button. */
function ObjectIconEditor(properties: ObjectIconInputProperties): JSX.Element {
    // read the type and the field of the icon
    const object = untrack(() => properties.object);
    const { icon: glyph, color: tint } = object.presentation;
    const field = present(
        glyph !== undefined && "field" in glyph ? glyph.field : undefined,
        `the icon field of '${object.name}'`,
    );
    const locale = useLocale();
    const objects = useClient({ type: object }, { scope: () => properties.row.scope });
    const isWritable = useWritable(() => ({ object, row: properties.row, field }));

    // send images to the collection of the shown object
    const hasImages = glyph !== undefined && "limits" in glyph && glyph.limits !== undefined;
    const files: ObjectFiles | null = hasImages
        ? {
              collection: objects.type,
              get object() {
                  return { type: object, row: properties.row };
              },
          }
        : null;

    // set a field of the object through its action
    const actions = useActions();
    const set = (name: string, value: JsonValue | undefined) => {
        const target = object.reference(properties.row.scope, properties.row.id);
        const setter = object.setter(name);
        actions.start(setter, null, { ...setter.on([target]), [name]: value ?? null });
    };

    // tint icons by the object's color where it has one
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
                disabled={!isWritable()}
                value={properties.row[field] ?? undefined}
                onValueChange={(value) => set(field, value)}
                color={hue()}
                isPortrait={ObjectAppearance.isPortrait(object, properties.row)}
                onColorChange={
                    colorField === undefined || !object.isSettable(colorField)
                        ? undefined
                        : (picked) => set(colorField, picked)
                }
            >
                {properties.children}
            </ObjectIconPicker>
        </FilesContext>
    );
}

/** Render an icon's picker around the button that opens it. */
function ObjectIconPicker(
    properties: GlyphInputProperties & {
        /** Whether the icon is a portrait. */
        readonly isPortrait: boolean;
        /** The button that opens the picker. */
        readonly children: JSX.Element;
    },
): JSX.Element {
    const input = useGlyphInput(properties);

    return (
        <GlyphPicker
            glyph={input.glyph()}
            color={properties.color}
            isPortrait={properties.isPortrait}
            onGlyphChange={input.pick}
            onColorChange={properties.onColorChange}
            onImage={input.image}
            disabled={properties.disabled}
        >
            <Popover>
                {properties.children}
                <GlyphPickerContent>
                    <GlyphPickerTabs />
                </GlyphPickerContent>
            </Popover>
        </GlyphPicker>
    );
}
