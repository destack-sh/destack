import { plural, t } from "@destack/locale";
import { Rating } from "@destack/schema";
import * as style from "@destack/style";
import { swatch } from "@destack/theme/tokens.stylex";
import { For, type JSX, useLocale } from "@destack/view";
import { Icon } from "../icon/index.ts";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group/index.ts";
import type { InputProperties } from "./input.tsx";

/** The styles of a rating. */
const styles = style.create({
    // color a given star
    star: { color: swatch.yellowMark },
});

/** The most stars a rating shows by default, as rating widgets show five. */
const STARS = 5;

/** Render the input of a rating: a row of stars, pressing the one given again clearing it. */
export function RatingInput(
    properties: InputProperties<Rating> & {
        /** The most stars, five by default. */
        readonly most?: number | undefined;
    },
): JSX.Element {
    // read the rating and the most stars its schema allows
    const locale = useLocale();
    const rating = (): number => properties.value ?? 0;
    const most = (): number => properties.most ?? STARS;
    const stars = (): readonly number[] => Array.from({ length: most() }, (_, index) => index + 1);

    return (
        <ToggleGroup
            size="sm"
            aria-label={properties["aria-label"]}
            disabled={properties.disabled}
            value={rating() === 0 ? undefined : String(rating())}
            onValueChange={(key) => properties.onValueChange(key === undefined ? 0 : Number(key))}
        >
            <For each={stars()}>
                {(star) => (
                    <ToggleGroupItem
                        value={String(star)}
                        aria-label={locale().render(
                            t.context(
                                "option",
                            )`${plural(star, { one: "# star", other: "# stars" })}`,
                        )}
                    >
                        <Icon
                            icon={star <= rating() ? "fill/star" : "star"}
                            xstyle={star <= rating() && styles.star}
                        />
                    </ToggleGroupItem>
                )}
            </For>
        </ToggleGroup>
    );
}
