import type { Message } from "@destack/locale";
import { Screen, type ScreenGround, type ScreenSize, type ScreenWidget } from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import type { Widget } from "./widget.ts";

/** A widget that code places on a screen. */
export interface ScreenEntry {
    /** The widget. */
    readonly widget: Widget;
    /** The size in cells, the widget's default when absent. */
    readonly size?: ScreenSize;
    /** What the widget stands on, the widget's own ground when absent. */
    readonly ground?: ScreenGround;
    /** The values of the properties, the defaults when absent. */
    readonly properties?: ScreenWidget["properties"];
}

/** How code writes a screen. */
export interface ScreenDefinition {
    /** The name, unique among the package's screens. */
    readonly name: string;
    /** The title, as people read it in a sidebar. */
    readonly title: Message;
    /** The widgets by id, each at the first place with enough room. */
    readonly widgets: Readonly<Record<string, ScreenEntry>>;
}

/** Define a screen of widgets, which each person arranges. */
export function defineScreen({ widgets, ...definition }: ScreenDefinition): Screen {
    // set each widget at the first place with enough room
    const empty = Screen.parse({ ...definition, widgets: {} });

    return Object.entries(widgets).reduce(
        (screen, [id, { widget, size, ground, properties = {} }]) => {
            widget.values(properties);

            return Screen.add(screen, id, {
                widget: DeclarationReference.of(widget),
                size: size ?? widget.sizes.default,
                ground: ground ?? widget.ground,
                properties,
            });
        },
        empty,
    );
}
