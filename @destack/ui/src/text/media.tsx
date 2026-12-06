import { TextValue } from "@destack/object";
import * as style from "@destack/style";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { type JSX, Show, useContext } from "@destack/view";
import { type TextBlockProperties, TextContext } from "./context.ts";
import { TextVoid } from "./flow.tsx";
import { LinkView, MentionView } from "./span.tsx";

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
export function ImageView(properties: TextBlockProperties): JSX.Element {
    const { allowsImage } = useContext(TextContext);
    const image = () => TextValue.image.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <Show
                when={allowsImage(image().source)}
                fallback={
                    <p>
                        <LinkView href={image().source}>
                            {image().alternative === "" ? image().source : image().alternative}
                        </LinkView>
                    </p>
                }
            >
                <img src={image().source} alt={image().alternative} />
            </Show>
        </TextVoid>
    );
}

/** Render an embedded object by its type. */
export function EmbedView(properties: TextBlockProperties): JSX.Element {
    const embed = () => TextValue.embed.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <div {...style.attrs(styles.card)}>
                <MentionView subject={embed().object} />
            </div>
        </TextVoid>
    );
}

/** Render a bookmark card with its address. */
export function BookmarkView(properties: TextBlockProperties): JSX.Element {
    const bookmark = () => TextValue.bookmark.parse(properties.block.value);

    return (
        <TextVoid block={properties.block}>
            <div {...style.attrs(styles.card)}>
                <LinkView href={bookmark().href}>{new URL(bookmark().href).host}</LinkView>
            </div>
        </TextVoid>
    );
}
