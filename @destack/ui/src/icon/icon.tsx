import { field } from "@destack/object";
import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { createMemo, type JSX, Loading, useContext } from "@destack/view";
import { IconDrawing, type IconName, type IconWeight, type PhosphorIconName } from "@destack/icon";
import { IconLibraryContext } from "@destack/view/declare";
import {
    type ComponentProperties,
    defineComponent,
    type RenderProperties,
} from "@destack/view/declare";

/** The weights an icon draws in, from thinnest to filled. */
const ICON_WEIGHTS = {
    thin: { title: t.context("option")`Thin` },
    light: { title: t.context("option")`Light` },
    regular: { title: t.context("option")`Regular` },
    bold: { title: t.context("option")`Bold` },
    fill: { title: t.context("option")`Fill` },
    duotone: { title: t.context("option")`Duotone` },
} satisfies Record<IconWeight, { readonly title: Message }>;

/** The properties people change in an icon's controls and inspector. */
const ICON_PROPERTIES = {
    weight: field
        .enum(ICON_WEIGHTS)
        .labeled(t.context("label")`Weight`)
        .described(t`How heavy the icon's strokes are, or whether it is filled.`)
        .default("regular"),
};

/** The properties of an icon besides its declared ones: what it draws, its size and label. */
export interface IconAttributes {
    /** The bodies to draw, imported from `@destack/icon/phosphor/<name>`. */
    readonly icon: IconDrawing;
    /** The width and height as a CSS length or user units, 1em by default. */
    readonly size?: number | string;
    /** The accessible name, which exposes the icon as an image instead of hiding it. */
    readonly label?: string;
    /** The StyleX styles applied to the icon, such as its size or margins. */
    readonly xstyle?: style.Styles;
}

/** The styles of an icon: a fixed-size graphic that a flex container never shrinks. */
const styles = style.create({
    icon: { flexShrink: 0 },
});

/** Draw a Phosphor icon inline in the current text color. */
export const Icon = defineComponent({
    name: "icon",
    properties: ICON_PROPERTIES,
    render(properties: RenderProperties<IconAttributes, typeof ICON_PROPERTIES>): JSX.Element {
        return (
            <svg
                viewBox="0 0 256 256"
                fill="currentColor"
                width={properties.size ?? "1em"}
                height={properties.size ?? "1em"}
                role={properties.label === undefined ? undefined : "img"}
                aria-label={properties.label}
                aria-hidden={properties.label === undefined ? "true" : undefined}
                data-slot="icon"
                innerHTML={properties.icon[properties.weight]}
                {...style.attrs(styles.icon, properties.xstyle)}
            />
        );
    },
});

/** The properties of an icon, what it draws included. */
export type IconProperties = ComponentProperties<typeof Icon>;

/** The drawing of an icon whose module has not arrived yet. */
const EMPTY: IconDrawing = { thin: "", light: "", regular: "", bold: "", fill: "", duotone: "" };

/** The properties of an icon chosen at run time. */
export interface LazyIconProperties extends Omit<IconProperties, "icon"> {
    /** The icon to draw: a Phosphor icon, or one a package of the page declares. */
    readonly name: IconName;
}

/** Draw an icon chosen at run time, empty at its final size until a Phosphor module loads. */
export function LazyIcon(properties: LazyIconProperties): JSX.Element {
    // read a declared icon from the page, else load the Phosphor module, which a server render
    //  waits for, and start empty again for another name
    const library = useContext(IconLibraryContext);
    const drawing = createMemo(() => {
        const { name } = properties;

        return typeof name === "string" ? load(name) : library.get(name);
    });

    return (
        <Loading on={properties.name} fallback={<Icon {...properties} icon={EMPTY} />}>
            <Icon {...properties} icon={drawing()} />
        </Loading>
    );
}

/** Load a Phosphor icon, reporting a module the page cannot load now and drawing it empty. */
async function load(name: PhosphorIconName): Promise<IconDrawing> {
    try {
        return await IconDrawing.load(name);
    } catch (error) {
        // keep the page as a broken image does, as an offline page cannot load the module
        globalThis.reportError(error);

        return EMPTY;
    }
}
