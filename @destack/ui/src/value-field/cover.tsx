import { t } from "@destack/locale";
import { Cover, COVER_FOCUS, PresentableField } from "@destack/object";
import type { Upload } from "@destack/object/client";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { radius, space } from "@destack/theme/tokens.stylex";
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
import { Button } from "../button/index.ts";
import { Dropzone } from "../dropzone/index.ts";
import { FileItem } from "../file-item/index.ts";
import { FormContext } from "../form/index.ts";
import { Slider } from "../slider/index.ts";
import { FilesContext } from "./file.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The media types a cover takes: images alone, as a banner shows nothing else (RFC 2046 4.2). */
const COVER_TYPES = ["image/*"];

/** The styles of a cover's input: its image above its position and its removal. */
const styles = style.create({
    input: {
        display: "grid",
        gap: space[2],
    },
    image: {
        display: "block",
        width: "100%",
        aspectRatio: "3 / 1",
        objectFit: "cover",
        borderRadius: radius[2],
    },
    focus: (focus: number) => ({
        objectPosition: `center ${String(focus * 100)}%`,
    }),
    controls: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
});

/** The cover an input shows and the verbs that change it. */
export interface CoverInputState {
    /** The image shown: sent here until its object has it, else the stored one, none without. */
    readonly source: () => string | undefined;
    /** The point the image centres on, from 0 at the top to 1 at the bottom. */
    readonly focus: () => number;
    /** Send an image a person drops, none outside an object being edited. */
    readonly send: ((file: File) => Upload) | undefined;
    /** Centre the image on another point. */
    readonly move: (focus: number) => void;
    /** Remove the cover. */
    readonly remove: () => void;
}

/** Read an object's cover input: the image it shows, and how it takes images and points. */
export function useCoverInput(
    properties: Pick<ValueInputProperties, "value" | "onValueChange">,
): CoverInputState {
    // show a sent image until stored
    const lookup = useContext(ObjectLookupContext);
    const form = useContext(FormContext);
    const files = useContext(FilesContext);
    const [preview, setPreview] = createSignal<string | undefined>(undefined, {
        ownedWrite: true,
    });
    const release = () => {
        // release the previous preview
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
    const cover = (): Cover | undefined =>
        properties.value === undefined || properties.value === null
            ? undefined
            : Cover.parse(properties.value);
    const source = (): string | undefined => {
        // prefer the sent image
        const shown = preview();
        if (cover() === undefined) {
            return undefined;
        } else if (shown !== undefined) {
            return shown;
        } else if (files !== null && files.object !== null && lookup !== null) {
            return lookup.address(files.object, PresentableField.cover);
        }
        // refuse a stored image outside an object
        else {
            throw new TypeError("a stored cover needs a mounted form of the object it is on");
        }
    };
    const focus = () => cover()?.focus ?? COVER_FOCUS;

    // send an image as the cover
    const send = (file: File): Upload => {
        // refuse a send outside an object
        const collection = present(files, "the files of an object being edited").collection;

        // start the upload
        const upload = collection.upload(file, { name: file.name, type: file.type });
        form?.wait(upload.done);
        upload.done.then(
            (stored) => {
                show(URL.createObjectURL(file));
                properties.onValueChange({ file: stored, focus: untrack(focus) });
            },
            () => undefined,
        );

        return upload;
    };
    const move = (next: number) => {
        // centre the image on the point
        const current = present(untrack(cover), "the cover an input moves");
        properties.onValueChange({ ...current, focus: Math.min(Math.max(next, 0), 1) });
    };
    const remove = () => {
        show(undefined);
        properties.onValueChange(undefined);
    };

    return { source, focus, send: files === null ? undefined : send, move, remove };
}

/** A cover image a person dropped, and the upload sending it. */
interface SentCover {
    /** The image. */
    readonly file: File;
    /** The upload sending it. */
    readonly upload: Upload;
}

/** The properties of a cover's upload: a value input's label and state, and where images go. */
export interface CoverInputUploadProperties extends Partial<
    Pick<ValueInputProperties, "disabled" | "aria-label">
> {
    /** Send an image, none outside an object being edited. */
    readonly send: ((file: File) => Upload) | undefined;
    /** Take the end of an upload that arrived. */
    readonly onDone?: () => void;
    /** Extra styles. */
    readonly xstyle?: style.Styles;
}

/** Render a zone taking a cover's image, then its progress until it arrives. */
export function CoverInputUpload(properties: CoverInputUploadProperties): JSX.Element {
    // follow the upload
    const [sent, setSent] = createSignal<SentCover | undefined>(undefined, { ownedWrite: true });
    const send = (file: File) => {
        // send the image
        const sending = present(
            properties.send,
            "an object's files, which a cover's image goes to",
        );
        const upload = sending(file);
        setSent({ file, upload });
        upload.done.then(
            () => {
                setSent(undefined);
                properties.onDone?.();
            },
            () => undefined,
        );
    };

    return (
        <Show
            when={sent()}
            fallback={
                <Dropzone
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    limits={{ accept: COVER_TYPES }}
                    onFiles={([file]) => {
                        if (file !== undefined) {
                            send(file);
                        }
                    }}
                    xstyle={properties.xstyle}
                />
            }
        >
            {(each) => (
                <FileItem
                    file={each().file}
                    source={each().file}
                    upload={each().upload}
                    onRetry={() => send(each().file)}
                    onRemove={() => {
                        each().upload.cancel();
                        setSent(undefined);
                    }}
                    xstyle={properties.xstyle}
                />
            )}
        </Show>
    );
}

/** Render the input of an object's cover: a zone taking an image, then the image and controls. */
export function CoverInput(properties: ValueInputProperties): JSX.Element {
    // read the cover's image and point
    const locale = useLocale();
    const input = useCoverInput(properties);

    return (
        <Show
            when={input.source()}
            fallback={
                <CoverInputUpload
                    send={input.send}
                    disabled={properties.disabled}
                    aria-label={properties["aria-label"]}
                />
            }
        >
            {(source) => (
                <div {...style.attrs(styles.input)}>
                    {/* Image */}
                    <img
                        src={source()}
                        alt=""
                        {...style.attrs(styles.image, styles.focus(input.focus()))}
                    />

                    {/* Position and removal */}
                    <div {...style.attrs(styles.controls)}>
                        <Slider
                            aria-label={locale().render(t.context("label")`Position`)}
                            disabled={properties.disabled}
                            min={0}
                            max={100}
                            value={[Math.round(input.focus() * 100)]}
                            onValueCommitted={([value]) => {
                                if (value !== undefined) {
                                    input.move(value / 100);
                                }
                            }}
                        />
                        <Button
                            variant="ghost"
                            size="sm"
                            disabled={properties.disabled}
                            onClick={() => input.remove()}
                        >
                            {locale().render(t.context("action")`Remove`)}
                        </Button>
                    </div>
                </div>
            )}
        </Show>
    );
}
