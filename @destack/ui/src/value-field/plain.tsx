import type { IconName } from "@destack/icon";
import * as style from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { color, radius, space, stroke } from "@destack/theme/tokens.stylex";
import { t } from "@destack/locale";
import { type JSX, omit, useContext, useLocale } from "@destack/view";
import { useFieldSize } from "../field/field.tsx";
import { Icon } from "../icon/index.ts";
import { Input } from "../input/index.ts";
import {
    InputGroup,
    InputGroupAddon,
    InputGroupInput,
    type InputGroupInputProperties,
} from "../input-group/index.ts";
import { ValueMarkContext } from "./state.tsx";

/** The styles of a text's input in a dense panel. */
const styles = style.create({
    // draw it as a property's pill
    pill: {
        width: "auto",
        marginInlineStart: `calc(-1 * ${space[2]})`,
        borderRadius: radius.full,
        backgroundColor: {
            default: "transparent",
            ":hover": { default: null, [media.hover]: color.muted },
            ":focus-within": "transparent",
        },
    },
    icon: {
        paddingInlineStart: `calc(${space[2]} - ${stroke.border})`,
    },
    input: {
        paddingInlineStart: space[2],
    },
});

/** The properties of a text's input. */
export type PlainTextProperties = InputGroupInputProperties & {
    /** The icon by default. */
    readonly icon: IconName;
};

/** Render the input of a text. */
export function PlainText(properties: PlainTextProperties): JSX.Element {
    // read the field's icon
    const locale = useLocale();
    const mark = useContext(ValueMarkContext);
    const rest = omit(properties, "icon");

    // draw the standard input in a roomy form
    if (useFieldSize() === "default") {
        return <Input {...rest} />;
    }

    // draw a compact field as those beside it, with its title where it is empty
    const isCompact = () => mark?.hint !== undefined;
    const placeholder = () => mark?.hint ?? locale().render(t.context("action")`Set`);

    return (
        <InputGroup xstyle={!isCompact() && styles.pill}>
            <InputGroupAddon align="inline-start" xstyle={!isCompact() && styles.icon}>
                <Icon icon={mark?.icon ?? properties.icon} />
            </InputGroupAddon>
            <InputGroupInput
                {...rest}
                placeholder={properties.placeholder ?? placeholder()}
                xstyle={!isCompact() && styles.input}
            />
        </InputGroup>
    );
}
