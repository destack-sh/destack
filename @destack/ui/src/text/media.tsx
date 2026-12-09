import { TextValue } from "@destack/object";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useContext } from "@destack/view";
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

/** Render an embedded object by its type. */
export function TextEmbedBlock(properties: TextBlockProperties): JSX.Element {
    const embed = () => TextValue.embed.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <div {...style.attrs(styles.card)}>
                <ObjectChip reference={embed().object}>
                    <ObjectChipTrigger>
                        <ObjectChipIcon />
                        <ObjectChipTitle />
                    </ObjectChipTrigger>
                    <ObjectChipPreview />
                </ObjectChip>
            </div>
        </TextVoid>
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
