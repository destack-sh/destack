import { t } from "@destack/locale";
import type { Hue } from "@destack/style";
import { Icon, PresentableField } from "@destack/object";
import { LocalReference } from "@destack/schema";
import type { Upload } from "@destack/object/client";
import {
    createSignal,
    type JSX,
    ObjectLookupContext,
    onCleanup,
    Show,
    untrack,
    useContext,
    useLocale,
} from "@destack/view";
import {
    EmojiPickerCategories,
    EmojiPickerContent,
    EmojiPickerSearch,
    EmojiPickerSkinToneSelector,
} from "../emoji-picker/index.ts";
import type { GlyphValue } from "../glyph/index.ts";
import {
    GlyphPicker,
    GlyphPickerColor,
    GlyphPickerColorContent,
    GlyphPickerColorTrigger,
    GlyphPickerContent,
    GlyphPickerEmojis,
    GlyphPickerHeader,
    GlyphPickerIcons,
    GlyphPickerRemove,
    GlyphPickerSearch,
    GlyphPickerTrigger,
    GlyphPickerUpload,
} from "../glyph-picker/index.ts";
import { IconPickerCategories, IconPickerContent, IconPickerSearch } from "../icon-picker/index.ts";
import { Popover } from "../popover/index.ts";
import { Tabs, TabsContent, TabsList, TabsTitle, TabsTrigger } from "../tabs/index.ts";
import { FormContext } from "../form/index.ts";
import { FilesContext, type FormFiles } from "./file.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The media types of an icon's file, which is an image. */
const IMAGE_TYPES = ["image/*"];

/** The properties of an icon's input, with the color of its icons where it offers one. */
export interface GlyphInputProperties extends ValueInputProperties {
    /** The color its icons are tinted by, none for none. */
    readonly color?: Hue | undefined;
    /** Take the color a person picks, which offers the colors. */
    readonly onColorChange?: ((color: Hue) => void) | undefined;
}

/** Render the input of an object's icon: an emoji, an icon, or an image a form sends. */
export function GlyphInput(properties: GlyphInputProperties): JSX.Element {
    // read the icon, and show an image sent here from its bytes until its object has it
    const locale = useLocale();
    const lookup = useContext(ObjectLookupContext);
    const form = useContext(FormContext);
    const files = useContext(FilesContext);
    const { type } = properties;
    const isImage = type.kind === "json" && LocalReference.root(type.schema) === "object.icon";
    const [preview, setPreview] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const show = (source: string | undefined) => {
        // let the bytes of the image shown before go
        const before = untrack(preview);
        if (before !== undefined) {
            URL.revokeObjectURL(before);
        }
        setPreview(source);
    };
    onCleanup(() => show(undefined));
    const icon = (): Icon | undefined =>
        properties.value === undefined ? undefined : Icon.parse(properties.value);
    const glyph = (): GlyphValue | undefined => {
        // show a chosen icon, else the image sent here, else the one its object stores
        const chosen = icon();
        const shown = preview();
        if (chosen === undefined || !("file" in chosen)) {
            return chosen;
        } else if (shown !== undefined) {
            return { source: shown };
        } else if (files !== null && files.object !== null && lookup !== null) {
            return { source: lookup.address(files.object, PresentableField.icon) };
        }
        // refuse a stored image outside a mounted form of the object it is on
        else {
            throw new TypeError(
                "an icon's stored image needs a mounted form of the object it is on",
            );
        }
    };

    // send an image, holding the form until it arrives as the icon, shown from its bytes
    const send = (collection: FormFiles["collection"], file: File): Upload => {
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

    return (
        <GlyphPicker
            glyph={glyph()}
            color={properties.color}
            onGlyphChange={pick}
            onColorChange={properties.onColorChange}
            onImage={
                files === null || !isImage ? undefined : (file) => send(files.collection, file)
            }
        >
            <Popover>
                <GlyphPickerTrigger />
                <GlyphPickerContent>
                    <Tabs
                        defaultValue={isEmoji(glyph()) ? "emoji" : "icons"}
                        activationMode="manual"
                    >
                        {/* Tabs and removing the icon */}
                        <GlyphPickerHeader>
                            <TabsList
                                variant="line"
                                aria-label={locale.render(t.context("label")`Icon`)}
                            >
                                <TabsTrigger value="emoji">
                                    <TabsTitle>
                                        {locale.render(t.context("title")`Emoji`)}
                                    </TabsTitle>
                                </TabsTrigger>
                                <TabsTrigger value="icons">
                                    <TabsTitle>
                                        {locale.render(t.context("title")`Icons`)}
                                    </TabsTitle>
                                </TabsTrigger>
                                <Show when={files !== null && isImage}>
                                    <TabsTrigger value="upload">
                                        <TabsTitle>
                                            {locale.render(t.context("title")`Upload`)}
                                        </TabsTitle>
                                    </TabsTrigger>
                                </Show>
                            </TabsList>
                            <GlyphPickerRemove />
                        </GlyphPickerHeader>

                        {/* Emoji */}
                        <TabsContent value="emoji">
                            <GlyphPickerEmojis>
                                <GlyphPickerSearch>
                                    <EmojiPickerSearch autofocus />
                                    <EmojiPickerSkinToneSelector />
                                </GlyphPickerSearch>
                                <EmojiPickerContent />
                                <EmojiPickerCategories />
                            </GlyphPickerEmojis>
                        </TabsContent>

                        {/* Icons */}
                        <TabsContent value="icons">
                            <GlyphPickerIcons>
                                <GlyphPickerSearch>
                                    <IconPickerSearch autofocus />
                                    <GlyphPickerColor>
                                        <GlyphPickerColorTrigger />
                                        <GlyphPickerColorContent />
                                    </GlyphPickerColor>
                                </GlyphPickerSearch>
                                <IconPickerContent />
                                <IconPickerCategories />
                            </GlyphPickerIcons>
                        </TabsContent>

                        {/* Image */}
                        <TabsContent value="upload">
                            <GlyphPickerUpload limits={{ accept: IMAGE_TYPES }} />
                        </TabsContent>
                    </Tabs>
                </GlyphPickerContent>
            </Popover>
        </GlyphPicker>
    );
}

/** Report whether a glyph is an emoji. */
function isEmoji(glyph: GlyphValue | undefined): boolean {
    return glyph !== undefined && "emoji" in glyph;
}
