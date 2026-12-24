import { t } from "@destack/locale";
import { customizable, type ObjectRow, type ObjectType } from "@destack/object";
import { JsonValue } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import { createSignal, type JSX, Show, useLocale } from "@destack/view";
import { Button } from "../button/index.ts";
import { FieldSizeContext } from "../field/index.ts";
import { Icon } from "../icon/index.ts";
import { touch } from "../position/index.ts";
import { VisuallyHidden } from "../visually-hidden/index.ts";
import {
    ObjectCustomProperties,
    ObjectProperties,
    ObjectPropertiesTitle,
    ObjectPropertiesValues,
    ObjectPropertyAdd,
    ObjectPropertyLines,
} from "./object-properties.tsx";

/** The styles of the details. */
const styles = style.create({
    // set the details apart from the text below
    details: {
        paddingBlockEnd: space[4],
    },
    // align the icon with the labels
    whole: {
        alignSelf: "flex-start",
        marginInlineStart: `calc(-1 * ${space.controlBase})`,
    },
});

/** Render an object's details on its page. */
export function ObjectDetails(properties: {
    /** The details. */
    readonly children: JSX.Element;
}): JSX.Element {
    const locale = useLocale();

    return (
        <FieldSizeContext value="sm">
            <ObjectProperties data-slot="object-details" xstyle={[touch, styles.details]}>
                <VisuallyHidden>
                    <ObjectPropertiesTitle>
                        {locale().render(t.context("title")`Details`)}
                    </ObjectPropertiesTitle>
                </VisuallyHidden>
                {properties.children}
            </ObjectProperties>
        </FieldSizeContext>
    );
}

/** Render an object's set properties, and a button for the others. */
export function ObjectDetailLines(properties: {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}): JSX.Element {
    // choose the shown properties
    const locale = useLocale();
    const [isWhole, setWhole] = createSignal(false);
    const custom = () => JsonValue.object(properties.row["properties"] ?? {});
    const isKept = (value: JsonValue | undefined) => isWhole() || isGiven(value);

    return (
        <>
            {/* Declared properties */}
            <ObjectPropertiesValues>
                <ObjectPropertyLines
                    object={properties.object}
                    rows={[properties.row]}
                    filter={(name) => isKept(properties.row[name])}
                />
            </ObjectPropertiesValues>

            {/* Custom properties */}
            <Show when={properties.object.has(customizable)}>
                <ObjectCustomProperties
                    object={properties.object}
                    filter={(key) => isKept(custom()[key])}
                />
            </Show>

            {/* Button for the other properties */}
            <Show
                when={isWhole()}
                fallback={
                    <Button variant="quiet" xstyle={styles.whole} onClick={() => setWhole(true)}>
                        <Icon icon="chevron-down" />
                        {locale().render(t.context("action")`All properties`)}
                    </Button>
                }
            >
                <Show when={properties.object.has(customizable)}>
                    <ObjectPropertyAdd object={properties.object} />
                </Show>
            </Show>
        </>
    );
}

/** Report whether a value is set. */
function isGiven(value: JsonValue | undefined): boolean {
    return (
        value !== undefined &&
        value !== null &&
        value !== "" &&
        !(Array.isArray(value) && value.length === 0)
    );
}
