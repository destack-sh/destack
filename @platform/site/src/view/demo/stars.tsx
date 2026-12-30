import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { Icon } from "@destack/ui/icon";
import { For } from "@destack/view";

/** The stars a book can have. */
const STARS = [1, 2, 3, 4, 5] as const;

/** Draw a rating in stars, clickable given a handler. */
export function Stars(properties: {
    readonly rating: number;
    readonly onRate?: (rating: number) => void;
}) {
    return (
        <span {...style.attrs(styles.stars(swatches.yellow.mark))}>
            <For each={STARS}>
                {(star) => (
                    <span
                        onClick={() => properties.onRate?.(star)}
                        {...style.attrs(properties.onRate !== undefined && styles.rated)}
                    >
                        <Icon icon={star <= properties.rating ? "fill/star" : "star"} size={14} />
                    </span>
                )}
            </For>
        </span>
    );
}

/** The styles of the stars. */
const styles = style.create({
    stars: (color: string) => ({ color, display: "inline-flex" }),
    rated: { cursor: "pointer" },
});
