import { argument, t } from "@destack/locale";
import type { ObjectRow } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color } from "@destack/theme/tokens.stylex";
import { type JSX, useLocale } from "@destack/view";
import { RelativeTime } from "../relative-time/index.ts";

/** The styles of an object's last edit. */
const styles = style.create({
    edited: {
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
});

/** The properties of an object's last edit. */
export interface ObjectEditedProperties {
    /** The object, with the moment of its last change. */
    readonly row: ObjectRow & { readonly updatedAt: number };
}

/** Render when an object last changed, as "Edited 5 minutes ago". */
export function ObjectEdited(properties: ObjectEditedProperties): JSX.Element {
    const locale = useLocale();

    return (
        <span {...style.attrs(text.chrome, styles.edited)}>
            <RelativeTime value={properties.row.updatedAt} length="short">
                {(when) =>
                    locale().render(t.context("label")`Edited ${argument("when")}`, { when })
                }
            </RelativeTime>
        </span>
    );
}
