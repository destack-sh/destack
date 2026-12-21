import { Icon } from "../icon/index.ts";
import { Choice } from "@destack/object";
import { Button } from "../button/index.ts";
import { t } from "@destack/locale";
import { schema } from "@destack/schema";
import { type Bindable, Dimension, Shadow } from "@destack/style";
import * as style from "@destack/style";
import { width } from "@destack/theme/tokens.stylex";
import { For, type JSX, useLocale } from "@destack/view";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { Label } from "../label/index.ts";
import { Switch } from "../switch/index.ts";
import { ValueStack, ValueSet, ValueSetActions, valueStyles, choices } from "./group.tsx";
import { DimensionInput } from "./dimension.tsx";
import { ColorInput } from "./color.tsx";
import { ChoiceInput, type InputProperties } from "./input.tsx";
import { TokenBinding } from "./bindable.tsx";
import { InputGroup } from "../input-group/index.ts";

/** Whether a shadow falls outside its box or inside it, as design tools name the two. */
const ShadowKind = schema.enum(["drop", "inner"]);

/** The choices of the value's parts. */
const CHOICES = {
    kind: choices(ShadowKind.options, {
        drop: { title: t.context("option")`Drop shadow` },
        inner: { title: t.context("option")`Inner shadow` },
    }),
};

/** The styles of a shadow's popover. */
const styles = style.create({
    popover: {
        width: width.popover,
    },
});

/** The shadow an input adds, a soft drop below the box. */
const START_SHADOW: Shadow = {
    color: "#00000033",
    offsetX: Dimension.zero,
    offsetY: { value: 4, unit: "px" },
    blur: { value: 12, unit: "px" },
    spread: Dimension.zero,
    inset: false,
};

/** The lengths of a shadow an input shows, with what each is called. */
const SHADOW_LENGTHS = [
    ["offsetX", t.context("label")`Across`],
    ["offsetY", t.context("label")`Down`],
    ["blur", t.context("label")`Blur`],
    ["spread", t.context("label")`Spread`],
] as const;

/** Render the input of a shadow: its color, whether it falls inside, and its four lengths. */
export function ShadowInput(properties: InputProperties<Shadow>): JSX.Element {
    // read the shadow, a soft drop where none is given
    const locale = useLocale();
    const shadow = (): Shadow => properties.value ?? START_SHADOW;
    const change = (next: Partial<Shadow>): void =>
        properties.onValueChange({ ...shadow(), ...next });

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            {/* Color, and whether it falls inside */}
            <div {...style.attrs(valueStyles.row)}>
                <ColorInput
                    mixed={properties.mixed}
                    aria-label={locale().render(t.context("label")`Color`)}
                    disabled={properties.disabled}
                    value={shadow().color}
                    onValueChange={(color) => change({ color })}
                />
                <Label>
                    <Switch
                        disabled={properties.disabled}
                        checked={shadow().inset}
                        onCheckedChange={(inset) => change({ inset })}
                    />
                    {locale().render(t.context("label")`Inside`)}
                </Label>
            </div>

            {/* Offset, blur and spread */}
            <div {...style.attrs(valueStyles.grid)}>
                <For each={SHADOW_LENGTHS}>
                    {([key, label]) => (
                        <DimensionInput
                            mixed={properties.mixed}
                            aria-label={locale().render(label)}
                            units={["px", "rem"]}
                            disabled={properties.disabled === true}
                            value={shadow()[key]}
                            onValueChange={(length) => change({ [key]: length })}
                        />
                    )}
                </For>
            </div>
        </ValueSet>
    );
}

/** Render the input of shadows, or a reference to a shadow token in their place. */
export function ShadowStackInput(properties: InputProperties<Bindable<Shadow[]>>): JSX.Element {
    return (
        <TokenBinding
            type="shadow"
            label={properties["aria-label"] ?? properties.label}
            disabled={properties.disabled}
            value={properties.value ?? []}
            onValueChange={properties.onValueChange}
            detach={(reader, reference) => reader.shadow(reference)}
            bound={(token, unbind) => (
                <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
                    <ValueSetActions>{unbind}</ValueSetActions>
                    <InputGroup>{token}</InputGroup>
                </ValueSet>
            )}
        >
            {(shadows, bind) => (
                <ShadowList
                    mixed={properties.mixed}
                    label={properties.label}
                    aria-label={properties["aria-label"]}
                    disabled={properties.disabled}
                    value={shadows()}
                    bind={bind}
                    onValueChange={properties.onValueChange}
                />
            )}
        </TokenBinding>
    );
}

/** Render a list of shadows, first on top, with a button to add one and the token menu. */
function ShadowList(
    properties: InputProperties<Shadow[]> & {
        /** The menu to bind the shadows to a token. */
        readonly bind: JSX.Element;
    },
): JSX.Element {
    // read the shadows, none where none are given
    const locale = useLocale();
    const shadows = (): readonly Shadow[] => properties.value ?? [];
    const write = (next: readonly Shadow[]): void => properties.onValueChange([...next]);

    return (
        <ValueSet label={properties.label} aria-label={properties["aria-label"]}>
            <ValueSetActions>
                <>
                    <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={locale().render(t.context("action")`Add shadow`)}
                        disabled={properties.disabled}
                        onClick={() => write([START_SHADOW, ...shadows()])}
                    >
                        <Icon icon="plus" />
                    </Button>
                    {properties.bind}
                </>
            </ValueSetActions>
            {/* Shadows, first on top */}
            <ValueStack
                items={shadows()}
                label={(index) => locale().render(t.context("label")`Shadow ${index + 1}`)}
                disabled={properties.disabled}
                onValueChange={write}
            >
                {(shadow, index) => {
                    const label = () => locale().render(t.context("label")`Shadow ${index + 1}`);
                    const change = (next: Partial<Shadow>): void =>
                        write(shadows().with(index, { ...shadow(), ...next }));

                    return (
                        <>
                            {/* Its fields, in a popover */}
                            <Popover>
                                <PopoverTrigger
                                    render={(attributes) => (
                                        <Button
                                            {...attributes}
                                            variant="ghost"
                                            size="sm"
                                            isIconOnly
                                            aria-label={label()}
                                            disabled={properties.disabled}
                                        >
                                            <Icon icon="sliders-horizontal" />
                                        </Button>
                                    )}
                                />
                                <PopoverContent aria-label={label()} xstyle={styles.popover}>
                                    <ShadowInput
                                        mixed={properties.mixed}
                                        aria-label={locale().render(
                                            t.context("label")`Shadow ${index + 1}`,
                                        )}
                                        disabled={properties.disabled}
                                        value={shadow()}
                                        onValueChange={(changed) =>
                                            write(shadows().with(index, changed))
                                        }
                                    />
                                </PopoverContent>
                            </Popover>

                            {/* Outside the box, or inside it */}
                            <ChoiceInput
                                mixed={properties.mixed}
                                aria-label={locale().render(t.context("label")`Kind`)}
                                required
                                disabled={properties.disabled}
                                choices={CHOICES.kind.map((each) => Choice.of(each, locale()))}
                                value={shadow().inset ? "inner" : "drop"}
                                onValueChange={(next) =>
                                    change({ inset: ShadowKind.parse(next) === "inner" })
                                }
                            />
                        </>
                    );
                }}
            </ValueStack>
        </ValueSet>
    );
}
