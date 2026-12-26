import type { Row } from "@destack/db";
import { type Message, t } from "@destack/locale";
import type { ObjectType } from "@destack/object";
import * as style from "@destack/style";
import { swatches } from "@destack/theme/swatch";
import { color } from "@destack/theme/tokens.stylex";
import { type JSX, omit, Show, useLocale } from "@destack/view";
import { type ElementProperties, renderElement } from "../render/index.ts";

/** The title and color of a removal and of each progress before current. */
const PROGRESS = {
    deleting: { title: t.context("label")`Removing…`, ink: color.mutedForeground },
    waiting: { title: t.context("label")`Setting up…`, ink: color.mutedForeground },
    stalled: { title: t.context("label")`Needs action`, ink: swatches.yellow.text },
    failed: { title: t.context("label")`Failed`, ink: swatches.red.text },
} as const;

/** The styles of an object's progress. */
const styles = style.create({
    ink: (ink: string) => ({ color: ink }),
});

/** The properties of an object's progress. */
export type ObjectConditionProperties = ElementProperties & {
    /** The controlled type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: Row;
    /** The text of each reason, the progress by default. */
    readonly reasons?: Readonly<Record<string, Message>>;
};

/** Render a controlled object's removal or what keeps it from working, nothing once it works. */
export function ObjectCondition(properties: ObjectConditionProperties): JSX.Element {
    // read how far it is, nothing for a hidden status
    const cause = () => properties.object.cause(properties.row);
    const progress = (): keyof typeof PROGRESS | undefined => {
        const current = properties.object.lifecycle.isDeleting(properties.row)
            ? "deleting"
            : (properties.object.progress(properties.row) ?? "current");

        return current === "current" ? undefined : current;
    };

    // read the text of the reason, else of the progress
    const locale = useLocale();
    const title = (shown: keyof typeof PROGRESS) => {
        const reason = shown === "deleting" ? "" : (cause()?.condition?.reason ?? "");

        return locale().render(properties.reasons?.[reason] ?? PROGRESS[shown].title);
    };
    const rest = omit(properties, "object", "row", "reasons");

    return (
        <Show when={progress()}>
            {(shown) =>
                renderElement(
                    "span",
                    "object-condition",
                    rest,
                    () => styles.ink(PROGRESS[shown()].ink),
                    {
                        role: "status",
                        get "data-progress"() {
                            return shown();
                        },
                        get children() {
                            return <>{title(shown())}</>;
                        },
                    },
                )
            }
        </Show>
    );
}
