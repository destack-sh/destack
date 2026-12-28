import type { ObjectRow, ObjectType } from "@destack/object";
import { type JsonValue, present } from "@destack/schema";
import { Hue } from "@destack/style";
import { type JSX, untrack, useActions, useClient, useLocale } from "@destack/view";
import { GlyphPicker, GlyphPickerContent, GlyphPickerTabs } from "../glyph-picker/index.ts";
import { Popover } from "../popover/index.ts";
import {
    FilesContext,
    type GlyphInputProperties,
    type ObjectFiles,
    useGlyphInput,
} from "../value-field/index.ts";
import { useWritable } from "./writable.ts";

/** Render the picker of an object's stored icon, tinted by its color, around its button. */
export function ObjectIconInput(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
    /** The button that opens the picker. */
    readonly children: JSX.Element;
}): JSX.Element {
    // read the type and the field of the icon
    const object = untrack(() => properties.object);
    const { icon: glyph, color: tint } = object.presentation;
    const field = present(
        glyph !== undefined && "field" in glyph ? glyph.field : undefined,
        `the icon field of '${object.name}'`,
    );
    const locale = useLocale();
    const objects = useClient({ type: object }, { scope: () => properties.row.scope });
    const isWritable = useWritable(properties, field);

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
                onColorChange={
                    colorField === undefined ? undefined : (picked) => set(colorField, picked)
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
        /** The button that opens the picker. */
        readonly children: JSX.Element;
    },
): JSX.Element {
    const input = useGlyphInput(properties);

    return (
        <GlyphPicker
            glyph={input.glyph()}
            color={properties.color}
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
