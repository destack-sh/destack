import { t } from "@destack/locale";
import { Choice } from "@destack/object";
import {
    type Bindable,
    FONT_STYLES,
    FONT_WEIGHTS,
    FontFamily,
    FontFeatures,
    FontStyle,
    FontVariations,
    FontWeight,
} from "@destack/style";
import { truncate } from "@destack/theme/text";
import * as style from "@destack/style";
import { createMemo, createSignal, For, type JSX, Show, useLocale } from "@destack/view";
import { present } from "@destack/schema";
import { size, space } from "@destack/theme/tokens.stylex";
import { Button } from "../button/index.ts";
import {
    Command,
    CommandEmpty,
    CommandGroup,
    CommandInput,
    CommandItem,
    CommandList,
    CommandGroupLabel,
} from "../command/index.ts";
import { Icon } from "../icon/index.ts";
import { InputGroup, InputGroupAddon } from "../input-group/index.ts";
import { Popover, PopoverContent, PopoverTrigger } from "../popover/index.ts";
import { TokenBinding } from "./bindable.tsx";
import { choices } from "./group.tsx";
import { TagsInput } from "./tags.tsx";
import { TypefaceCatalog, useTypeface } from "./typeface.ts";
import { ChoiceInput, type InputProperties } from "./input.tsx";
import { inset } from "../position/inset.stylex.ts";

/** The styles of the inputs of fonts. */
const styles = style.create({
    trigger: {
        flex: 1,
        minWidth: 0,
        justifyContent: "space-between",
        paddingInline: space.controlBase,
    },
    name: {
        minWidth: 0,
    },
    menu: {
        width: `calc(8 * ${size[2]})`,
        [inset.size]: "0px",
    },
    face: (family: string) => ({
        fontFamily: family,
    }),
});

/** The fonts an input starts at, the browser's sans serif. */
const START_FAMILY: FontFamily = ["sans-serif"];

/** The weight an input starts at, a regular one. */
const START_WEIGHT: FontWeight = 400;

/** The style an input starts at, an upright one. */
const START_STYLE: FontStyle = "normal";

/** The choices of a font style. */
const STYLE_CHOICES = choices(FontStyle.options, FONT_STYLES);

/** Render the input of a font family, or a reference to a font family token in its place. */
export function FontFamilyInput(properties: InputProperties<Bindable<FontFamily>>): JSX.Element {
    return (
        <TokenBinding
            type="fontFamily"
            label={properties["aria-label"]}
            disabled={properties.disabled}
            value={properties.value ?? START_FAMILY}
            onValueChange={properties.onValueChange}
            detach={(reader, reference) => reader.fontFamily(reference)}
            css={(families) => FontFamily.css(families)}
        >
            {(families, bind) => (
                <FontPicker
                    label={properties["aria-label"]}
                    disabled={properties.disabled}
                    value={families() ?? START_FAMILY}
                    onValueChange={properties.onValueChange}
                >
                    <InputGroupAddon align="inline-end">{bind}</InputGroupAddon>
                </FontPicker>
            )}
        </TokenBinding>
    );
}

/** Render a picker of fonts: the first one in its own face, a searched list of fonts to pick. */
export function FontPicker(properties: {
    /** What the fonts are called. */
    readonly label: string | undefined;
    /** Whether it takes no input. */
    readonly disabled: boolean | undefined;
    /** The fonts, the first one first. */
    readonly value: FontFamily;
    /** The addons inside the field, such as a button to bind a token. */
    readonly children?: JSX.Element;
    /** Handle another font being picked. */
    readonly onValueChange: (value: FontFamily) => void;
}): JSX.Element {
    // pick a typeface, keeping the value's generic families after it, or the fonts a person types
    const locale = useLocale();
    const catalog = new TypefaceCatalog(document);
    const [isOpen, setOpen] = createSignal(false);
    const [typed, setTyped] = createSignal("");
    const first = (): string => present(properties.value[0], "a font family's first font");
    const pick = (fonts: FontFamily): void => {
        properties.onValueChange(fonts);
        setOpen(false);
    };
    const generic = new Set(catalog.generic().map((typeface) => typeface.family));
    const fallbacks = (family: string): FontFamily =>
        generic.has(family)
            ? [family]
            : [family, ...properties.value.filter((name) => generic.has(name))];

    // list the document's typefaces, the device's once asked, then the generic families
    const groups = createMemo(() =>
        isOpen()
            ? [
                  { title: t.context("title")`Document`, typefaces: catalog.document() },
                  { title: t.context("title")`Installed`, typefaces: catalog.local() },
                  { title: t.context("title")`Generic`, typefaces: catalog.generic() },
              ].filter((group) => group.typefaces.length > 0)
            : [],
    );
    const isNew = (): boolean => {
        const text = typed().trim().toLowerCase();

        return (
            text.length > 0 &&
            !groups().some((group) =>
                group.typefaces.some((typeface) => typeface.family.toLowerCase() === text),
            )
        );
    };

    return (
        <InputGroup>
            <Popover open={isOpen()} onOpenChange={(next) => void setOpen(next)}>
                <PopoverTrigger
                    render={(attributes) => (
                        <Button
                            {...attributes}
                            variant="ghost"
                            disabled={properties.disabled}
                            aria-label={properties.label}
                            xstyle={styles.trigger}
                        >
                            <span
                                {...style.attrs(
                                    truncate,
                                    styles.name,
                                    styles.face(FontFamily.css(properties.value)),
                                )}
                            >
                                {first()}
                            </span>
                            <Icon icon="chevron-down" />
                        </Button>
                    )}
                />
                <PopoverContent align="start" xstyle={styles.menu}>
                    <Command aria-label={locale().render(t.context("title")`Fonts`)}>
                        <CommandInput
                            placeholder={locale().render(t.context("label")`Search fonts`)}
                            onValueChange={setTyped}
                        />
                        <CommandList>
                            <CommandEmpty status="complete">
                                {locale().render(t.context("title")`No fonts`)}
                            </CommandEmpty>
                            <For each={groups()}>
                                {(group) => (
                                    <CommandGroup>
                                        <CommandGroupLabel>
                                            {locale().render(group.title)}
                                        </CommandGroupLabel>
                                        <For each={group.typefaces}>
                                            {(typeface) => (
                                                <CommandItem
                                                    value={typeface.family}
                                                    onSelect={() =>
                                                        pick(fallbacks(typeface.family))
                                                    }
                                                >
                                                    <span
                                                        {...style.attrs(
                                                            styles.face(
                                                                FontFamily.css([typeface.family]),
                                                            ),
                                                        )}
                                                    >
                                                        {typeface.family}
                                                    </span>
                                                </CommandItem>
                                            )}
                                        </For>
                                    </CommandGroup>
                                )}
                            </For>
                            <Show when={catalog.isLocalListed && catalog.local().length === 0}>
                                <CommandItem
                                    value={locale().render(
                                        t.context("action")`Show installed fonts`,
                                    )}
                                    onSelect={() => void catalog.listLocal()}
                                >
                                    {locale().render(t.context("action")`Show installed fonts`)}
                                </CommandItem>
                            </Show>
                            <Show when={isNew()}>
                                <CommandItem
                                    value={typed()}
                                    onSelect={() => pick(FontFamily.read(typed()))}
                                >
                                    {locale().render(t.context("action")`Use ${typed().trim()}`)}
                                </CommandItem>
                            </Show>
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
            {properties.children}
        </InputGroup>
    );
}

/** Render the input of a font weight, or a reference to a font weight token in its place. */
export function FontWeightInput(properties: InputProperties<Bindable<FontWeight>>): JSX.Element {
    // list the weights the family around draws, else every named one, and the weight given
    const locale = useLocale();
    const typeface = useTypeface();
    const weights = (weight: FontWeight): Choice[] => {
        // name each weight the family draws
        const drawn = typeface()?.weights("normal");
        const named = Object.values(FONT_WEIGHTS)
            .filter((each) => drawn === undefined || drawn.includes(each.weight))
            .map((each) => Choice.of({ value: each.weight, title: each.title }, locale()));

        // add the weight given where no name fits it
        const isNamed = named.some((each) => each.value === weight);

        return isNamed ? named : [...named, Choice.of({ value: weight }, locale())];
    };

    return (
        <TokenBinding
            type="fontWeight"
            label={properties["aria-label"]}
            disabled={properties.disabled}
            value={properties.value ?? START_WEIGHT}
            onValueChange={properties.onValueChange}
            detach={(reader, reference) => reader.fontWeight(reference)}
        >
            {(weight, bind) => (
                <InputGroup>
                    <ChoiceInput
                        mixed={properties.mixed}
                        aria-label={properties["aria-label"]}
                        required
                        disabled={properties.disabled}
                        choices={weights(weight() ?? START_WEIGHT)}
                        value={weight() ?? START_WEIGHT}
                        onValueChange={(next) => properties.onValueChange(FontWeight.parse(next))}
                    />
                    <InputGroupAddon align="inline-end">{bind}</InputGroupAddon>
                </InputGroup>
            )}
        </TokenBinding>
    );
}

/** Render the input of a font style: upright, italic or oblique. */
export function FontStyleInput(properties: InputProperties<FontStyle>): JSX.Element {
    const locale = useLocale();

    return (
        <ChoiceInput
            mixed={properties.mixed}
            aria-label={properties["aria-label"]}
            required
            disabled={properties.disabled}
            choices={STYLE_CHOICES.map((each) => Choice.of(each, locale()))}
            value={properties.value ?? START_STYLE}
            onValueChange={(next) => properties.onValueChange(FontStyle.parse(next))}
        />
    );
}

/** Render the input of OpenType features: each feature's tag and setting. */
export function FontFeaturesInput(properties: InputProperties<FontFeatures>): JSX.Element {
    return (
        <TagsInput
            mixed={properties.mixed}
            aria-label={properties["aria-label"]}
            disabled={properties.disabled}
            value={properties.value}
            schema={FontFeatures}
            start={1}
            step={1}
            onValueChange={(next) => properties.onValueChange(next)}
        />
    );
}

/** Render the input of variable font axes: each axis's tag and value. */
export function FontVariationsInput(properties: InputProperties<FontVariations>): JSX.Element {
    return (
        <TagsInput
            mixed={properties.mixed}
            aria-label={properties["aria-label"]}
            disabled={properties.disabled}
            value={properties.value}
            schema={FontVariations}
            start={0}
            step={0.1}
            onValueChange={(next) => properties.onValueChange(next)}
        />
    );
}
