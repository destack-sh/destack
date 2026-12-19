import { type ObjectRow, type ObjectType, Presentation, TextValue } from "@destack/object";
import { t } from "@destack/locale";
import { present } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import {
    ActionRegistry,
    type JSX,
    Show,
    useActions,
    useContext,
    useLocale,
    useLookup,
    useObject,
} from "@destack/view";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextVoid } from "./flow.tsx";
import {
    ObjectChip,
    ObjectChipIcon,
    ObjectChipPreview,
    ObjectChipTitle,
    ObjectChipTrigger,
} from "../object-chip/index.ts";
import { TextLinkMark } from "./span.tsx";
import { useObjectAppearance } from "../avatar/index.ts";

/** The styles of media blocks. */
const styles = style.create({
    // a card for a single-block embed
    card: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
        paddingBlock: space[2],
        paddingInline: space[3],
        borderWidth: stroke.border,
        borderStyle: "solid",
        borderColor: color.border,
        borderRadius: radius[3],
        userSelect: "none",
    },
    // an object's picture, as wide as the text at most, with its caption under it
    figure: {
        display: "flex",
        flexDirection: "column",
        gap: space[2],
        margin: 0,
        userSelect: "none",
    },
    picture: {
        display: "block",
        maxWidth: "100%",
        height: "auto",
        borderRadius: radius[2],
    },
    caption: {
        color: color.mutedForeground,
    },
    // a caption input, read as the caption until focused
    captionInput: {
        width: "100%",
        padding: 0,
        borderWidth: 0,
        backgroundColor: "transparent",
        color: color.mutedForeground,
        font: "inherit",
        outline: "none",
        "::placeholder": {
            color: color.mutedForeground,
            opacity: 0.6,
        },
    },
});

/** Render an image if it may load, else a link with its alt text. */
export function TextImageBlock(properties: TextBlockProperties): JSX.Element {
    const { allowsImage } = useContext(TextContext);
    const image = () => TextValue.image.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <Show
                when={allowsImage(image().source)}
                fallback={
                    <p>
                        <TextLinkMark href={image().source}>
                            {image().alternative === "" ? image().source : image().alternative}
                        </TextLinkMark>
                    </p>
                }
            >
                <img src={image().source} alt={image().alternative} />
            </Show>
        </TextVoid>
    );
}

/** Render an embedded object: its cover as a picture with its subtitle, else a card. */
export function TextEmbedBlock(properties: TextBlockProperties): JSX.Element {
    // read the object, and its cover where its type has one
    const embed = () => TextValue.embed.parse(properties.block.value);
    const lookup = useLookup();
    const { editing } = useContext(TextContext);
    const found = useObject(() => embed().object);
    const appearance = useObjectAppearance(() => embed().object);
    const picture = () => {
        // show the cover once the object and its appearance load
        const object = found();
        const presented = appearance();
        const cover = object?.type.presentation.cover;
        if (object === undefined || presented === undefined || cover === undefined) {
            return undefined;
        }
        if (Presentation.cover(object.type.presentation, object.row) === undefined) {
            return undefined;
        }

        // describe it by its caption, else its title
        const caption = Presentation.subtitle(object.type.presentation, object.row);

        return {
            object,
            source: lookup.address(embed().object, cover.field),
            caption,
            alternative: caption ?? presented.title,
        };
    };

    return (
        <TextVoid block={properties.block}>
            <Show when={picture()} fallback={<TextEmbedCard object={embed().object} />}>
                {(shown) => (
                    <figure {...style.attrs(styles.figure)}>
                        <img
                            src={shown().source}
                            alt={shown().alternative}
                            loading="lazy"
                            decoding="async"
                            {...style.attrs(styles.picture)}
                        />
                        {/* Caption input while editing, else the caption */}
                        <Show
                            when={editing.isEditing && shown().object.type.presentation.subtitle}
                            fallback={
                                <Show when={shown().caption}>
                                    {(caption) => (
                                        <figcaption {...style.attrs(styles.caption)}>
                                            {caption()}
                                        </figcaption>
                                    )}
                                </Show>
                            }
                        >
                            {(field) => (
                                <figcaption {...style.attrs(styles.caption)}>
                                    <TextEmbedCaption
                                        type={shown().object.type}
                                        row={shown().object.row}
                                        field={field()}
                                    />
                                </figcaption>
                            )}
                        </Show>
                    </figure>
                )}
            </Show>
        </TextVoid>
    );
}

/** Edit an embedded object's caption field in one line, written as the focus leaves. */
function TextEmbedCaption(properties: {
    /** The object's type. */
    readonly type: ObjectType;
    /** The object's row. */
    readonly row: ObjectRow;
    /** The text field that captions it. */
    readonly field: string;
}): JSX.Element {
    // read the stored caption, empty while it has none
    const actions = useActions();
    const locale = useLocale();
    const stored = () => {
        const value = properties.row[properties.field];

        return typeof value === "string" ? value : "";
    };

    // write a changed caption through the field's setter, and report a failed write
    const commit = (element: HTMLInputElement): void => {
        // skip a caption left as it was
        const value = element.value.trim();
        if (value === stored()) {
            return;
        }

        // run the setter on this object, which the text around it does not give
        const setter = properties.type.setter(properties.field);
        const target = present(setter.call?.target, `the target of '${setter.name}'`);
        const reference = properties.type.reference(properties.row.scope, properties.row.id);
        const input = { [target]: reference, [properties.field]: value };
        actions
            .run(setter, element, input)
            .catch((error: unknown) =>
                actions.fail(ActionRegistry.change(setter, input, null), error),
            );
    };

    return (
        <input
            {...style.attrs(styles.captionInput)}
            value={stored()}
            placeholder={locale().render(t.context("label")`Add a caption…`)}
            aria-label={locale().render(t.context("label")`Caption`)}
            onBlur={(event) => commit(event.currentTarget)}
            onKeyDown={(event) => {
                // commit on Enter
                if (event.key === "Enter") {
                    event.currentTarget.blur();
                }
                // put back the stored caption on Escape, which steps back nowhere else
                else if (event.key === "Escape") {
                    event.stopPropagation();
                    event.currentTarget.value = stored();
                    event.currentTarget.blur();
                }
            }}
        />
    );
}

/** Render an embedded object as a card of its icon and title. */
function TextEmbedCard(properties: {
    /** The object. */
    readonly object: ObjectReference;
}): JSX.Element {
    return (
        <div {...style.attrs(styles.card)}>
            <ObjectChip reference={properties.object}>
                <ObjectChipTrigger>
                    <ObjectChipIcon />
                    <ObjectChipTitle />
                </ObjectChipTrigger>
                <ObjectChipPreview />
            </ObjectChip>
        </div>
    );
}

/** Render a bookmark card with its address. */
export function TextBookmarkBlock(properties: TextBlockProperties): JSX.Element {
    const bookmark = () => TextValue.bookmark.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <div {...style.attrs(styles.card)}>
                <TextLinkMark href={bookmark().href}>{new URL(bookmark().href).host}</TextLinkMark>
            </div>
        </TextVoid>
    );
}
