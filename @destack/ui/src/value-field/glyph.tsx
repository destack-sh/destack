import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { color } from "@destack/theme/tokens.stylex";
import { Icon, PresentableField } from "@destack/object";
import { SchemaReference } from "@destack/schema";
import type { Upload } from "@destack/object/client";
import {
    createSignal,
    type JSX,
    ObjectLookupContext,
    onCleanup,
    untrack,
    useContext,
} from "@destack/view";
import type { GlyphValue } from "../glyph/index.ts";
import {
    GlyphPicker,
    GlyphPickerContent,
    GlyphPickerTabs,
    GlyphPickerTrigger,
    type GlyphPickerTriggerSize,
} from "../glyph-picker/index.ts";
import { Popover } from "../popover/index.ts";
import { FormContext } from "../form/index.ts";
import { FilesContext, type ObjectFiles } from "./file.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The styles of an icon's input. */
const styles = style.create({
    tile: {
        backgroundColor: {
            default: color.muted,
            ":hover": { default: null, [media.hover]: color.hover },
        },
    },
    tint: (fill: string) => ({
        backgroundColor: fill,
    }),
});

/** The properties of an icon's input, with the color of its icons where it offers one. */
export interface GlyphInputProperties extends ValueInputProperties {
    /** The color its icons are tinted by, none for none. */
    readonly color?: Hue | undefined;
    /** Take the color a person picks, which offers the colors. */
    readonly onColorChange?: ((color: Hue) => void) | undefined;
    /** How large its tile draws, the default beside a form's other inputs. */
    readonly size?: GlyphPickerTriggerSize | undefined;
}

/** The icon an input shows and the handlers its picker takes. */
export interface GlyphInputState {
    /** The icon shown: chosen, or an image sent here until its object has it. */
    readonly glyph: () => GlyphValue | undefined;
    /** Take an icon a person picks, none to remove it. */
    readonly pick: (picked: GlyphValue | undefined) => void;
    /** Send an image a person drops, none where the input takes no images. */
    readonly image: ((file: File) => Upload) | undefined;
}

/** Read an object's icon input: the icon it shows, and how it takes picks and images. */
export function useGlyphInput(properties: GlyphInputProperties): GlyphInputState {
    // read the icon, and show an image sent here from its bytes until its object has it
    const lookup = useContext(ObjectLookupContext);
    const form = useContext(FormContext);
    const files = useContext(FilesContext);
    const type = untrack(() => properties.type);
    const isImage = type.kind === "json" && SchemaReference.root(type.schema) === "object.icon";
    const [preview, setPreview] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const release = () => {
        // let the bytes of the image shown before go
        const before = untrack(preview);
        if (before !== undefined) {
            URL.revokeObjectURL(before);
        }
    };
    const show = (source: string | undefined) => {
        release();
        setPreview(source);
    };
    onCleanup(release);
    const icon = (): Icon | undefined =>
        properties.value === undefined ? undefined : Icon.parse(properties.value);
    const glyph = (): GlyphValue | undefined => {
        // show a glyph, else the image sent here, else the one its object stores
        const chosen = icon();
        const shown = preview();
        if (chosen === undefined || !("file" in chosen)) {
            return chosen;
        } else if (shown !== undefined) {
            return { source: shown };
        } else if (files !== null && files.object !== null && lookup !== null) {
            return { source: lookup.address(files.object, PresentableField.icon, chosen.file) };
        }
        // refuse a stored image outside a mounted form of the object it is on
        else {
            throw new TypeError(
                "an icon's stored image needs a mounted form of the object it is on",
            );
        }
    };

    // send an image, holding the form until it arrives as the icon, shown from its bytes
    const send = (collection: ObjectFiles["collection"], file: File): Upload => {
        // start it, leaving its progress and a failure to the picker
        const upload = collection.upload(file, { name: file.name, type: file.type });
        form?.wait(upload.done);
        upload.done.then(
            (stored) => {
                show(URL.createObjectURL(file));
                properties.onValueChange({ file: stored });
            },
            () => undefined,
        );

        return upload;
    };
    const pick = (picked: GlyphValue | undefined) => {
        show(undefined);
        properties.onValueChange(picked);
    };

    return {
        glyph,
        pick,
        image: files === null || !isImage ? undefined : (file) => send(files.collection, file),
    };
}

/** Render the input of an object's icon: an emoji, an icon, or an image a form sends. */
export function GlyphInput(properties: GlyphInputProperties): JSX.Element {
    // tint the tile of an icon with a color
    const input = useGlyphInput(properties);
    const tile = () => {
        const glyph = input.glyph();
        const hue = glyph !== undefined && "emoji" in glyph ? undefined : properties.color;

        return hue === undefined ? styles.tile : styles.tint(swatches[hue].tint);
    };

    return (
        <GlyphPicker
            glyph={input.glyph()}
            color={properties.color}
            onGlyphChange={input.pick}
            onColorChange={properties.onColorChange}
            onImage={input.image}
        >
            <Popover>
                <GlyphPickerTrigger size={properties.size} xstyle={tile()} />
                <GlyphPickerContent>
                    <GlyphPickerTabs />
                </GlyphPickerContent>
            </Popover>
        </GlyphPicker>
    );
}
