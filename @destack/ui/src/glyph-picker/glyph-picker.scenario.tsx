import type { Upload, UploadStatus } from "@destack/object/client";
import { defineScenario } from "@destack/scenario";
import type { Hue } from "@destack/style";
import { createSignal, type JSX } from "@destack/view";
import {
    EmojiPickerCategories,
    EmojiPickerContent,
    EmojiPickerSearch,
    EmojiPickerSkinToneSelector,
} from "../emoji-picker/index.ts";
import type { GlyphValue } from "../glyph/index.ts";
import { IconPickerCategories, IconPickerContent, IconPickerSearch } from "../icon-picker/index.ts";
import { Popover } from "../popover/index.ts";
import { Tabs, TabsContent, TabsList, TabsPanels, TabsTitle, TabsTrigger } from "../tabs/index.ts";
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
} from "./glyph-picker.tsx";
import { viewInteraction } from "@destack/view/scenario";

/** A project's rocket in orange, its picker open, its uploads ending as given. */
function ProjectPicker(properties: { readonly status: UploadStatus }): JSX.Element {
    // keep the glyph and color as the person picks them
    const [glyph, setGlyph] = createSignal<GlyphValue | undefined>({ icon: "rocket" });
    const [hue, setHue] = createSignal<Hue>("orange");
    const send = (file: File): Upload => {
        // take a sent image at once, as a store nearby does
        if (properties.status === "done") {
            setGlyph({ source: URL.createObjectURL(file) });
        }

        return {
            input: { name: file.name, type: file.type },
            status: properties.status,
            reason: properties.status === "failed" ? "connection" : undefined,
            error: undefined,
            loaded: properties.status === "sending" ? file.size / 3 : file.size,
            size: file.size,
            done: Promise.resolve({
                parts: [],
                size: file.size,
                name: file.name,
                type: file.type,
                image: null,
                signature: "",
            }),
            pause: () => undefined,
            resume: () => undefined,
            cancel: () => undefined,
            watch: () => () => undefined,
        };
    };

    return (
        <GlyphPicker
            glyph={glyph()}
            color={hue()}
            onGlyphChange={setGlyph}
            onColorChange={setHue}
            onImage={send}
        >
            <Popover defaultOpen>
                <GlyphPickerTrigger />
                <GlyphPickerContent>
                    <Tabs defaultValue="icons" activationMode="manual">
                        <GlyphPickerHeader>
                            <TabsList variant="line" aria-label="Icon">
                                <TabsTrigger value="emoji">
                                    <TabsTitle>Emoji</TabsTitle>
                                </TabsTrigger>
                                <TabsTrigger value="icons">
                                    <TabsTitle>Icons</TabsTitle>
                                </TabsTrigger>
                                <TabsTrigger value="upload">
                                    <TabsTitle>Upload</TabsTitle>
                                </TabsTrigger>
                            </TabsList>
                            <GlyphPickerRemove />
                        </GlyphPickerHeader>
                        {/* Panels, at the tallest one's size */}
                        <TabsPanels>
                            <TabsContent value="emoji">
                                <Emojis />
                            </TabsContent>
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
                            <TabsContent value="upload">
                                <GlyphPickerUpload limits={{ accept: ["image/*"] }} />
                            </TabsContent>
                        </TabsPanels>
                    </Tabs>
                </GlyphPickerContent>
            </Popover>
        </GlyphPicker>
    );
}

/** A project's rocket in orange, its picker open. */
export const glyphPickerProject = defineScenario({
    of: GlyphPicker,
    name: "project",
    render: () => <ProjectPicker status="done" />,
});

/** A page's emoji, picked from the emoji alone. */
export const glyphPickerPage = defineScenario({
    of: GlyphPicker,
    name: "page",
    render: () => {
        const [glyph, setGlyph] = createSignal<GlyphValue | undefined>();

        return (
            <GlyphPicker glyph={glyph()} onGlyphChange={setGlyph}>
                <Popover>
                    <GlyphPickerTrigger />
                    <GlyphPickerContent>
                        <Emojis />
                    </GlyphPickerContent>
                </Popover>
            </GlyphPicker>
        );
    },
});

/** Render the emoji with their search, skin tone and categories. */
function Emojis(): JSX.Element {
    return (
        <GlyphPickerEmojis>
            <GlyphPickerSearch>
                <EmojiPickerSearch autofocus />
                <EmojiPickerSkinToneSelector />
            </GlyphPickerSearch>
            <EmojiPickerContent />
            <EmojiPickerCategories />
        </GlyphPickerEmojis>
    );
}

/** The tile that opens the picker. */
const trigger = { role: "button", name: "Change icon" };

/** Change a project's color, then its icon, which closes the picker, then open the emoji. */
export const glyphPickerPick = defineScenario({
    of: GlyphPicker,
    interaction: viewInteraction,
    name: "pick",
    from: glyphPickerProject,
    parameters: {},
    when: [
        { click: { role: "button", name: "Color" } },
        {
            click: { role: "option", name: "blue" },
        },
        { press: "Escape" },
        {
            fill: { role: "combobox", name: "Search icons" },
            value: "star",
        },
        {
            click: { role: "gridcell", name: "star" },
        },
        {
            click: trigger,
        },
        {
            click: { role: "tab", name: "Emoji" },
        },
    ],
});

/** A small square image, as a person drops one. */
const SQUARE =
    "iVBORw0KGgoAAAANSUhEUgAAADAAAAAwCAIAAADYYG7QAAAAOklEQVR42u3OQQ0AAAgEoAtmMBObwxbOBxsByHS9EiEhISEhISEhISEhISEhISEhISEhISEhISGhOwuBTmrTsUFXjQAAAABJRU5ErkJggg==";

/** Drop an image on the upload tab. */
const DROP = [
    { click: { role: "tab", name: "Upload" } },
    {
        drop: { css: "[data-slot=dropzone]" },
        files: [{ name: "rocket.png", type: "image/png", base64: SQUARE }],
    },
] as const;

/** Drop an image on the upload tab, which shows it on its way. */
export const glyphPickerUploadSending = defineScenario({
    of: GlyphPicker,
    interaction: viewInteraction,
    name: "uploadSending",
    parameters: {},
    render: () => <ProjectPicker status="sending" />,
    when: [...DROP],
    then: [{ count: { text: "rocket.png" }, is: 1 }],
});

/** Drop an image on the upload tab, which shows why it was not sent. */
export const glyphPickerUploadFailed = defineScenario({
    of: GlyphPicker,
    interaction: viewInteraction,
    name: "uploadFailed",
    parameters: {},
    render: () => <ProjectPicker status="failed" />,
    when: [...DROP],
    then: [{ count: { text: "Connection lost" }, is: 1 }],
});
