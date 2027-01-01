import type { Message } from "@destack/locale";
import {
    Action,
    ActionInput,
    definePlaceKey,
    type ObjectAppearance,
    type ScreenGround,
    ScreenSize,
    type ScreenWidget,
} from "@destack/object";
import { DeclarationName, ModuleMetadata, type PackageVersion } from "@destack/package";
import { type Declaration, DeclarationReference } from "@destack/package/declare";
import { type JsonObject, schema } from "@destack/schema";
import type { Accessor, Component } from "solid-js";
import { type ComponentFields, type DeclaredProperties, defaultsOf } from "./component.ts";
import { type LazyComponent, lazyModule, loadModule } from "./lazy.ts";

/** The widgets of a screen that an action changes, by id. */
export const screenWidgets = definePlaceKey({
    name: "widgets",
    schema: schema.array(schema.string().min(1)),
});

/** The sizes a widget draws well at. */
export interface WidgetSizes {
    /** The size at first. */
    readonly default: ScreenSize;
    /** The smallest size. */
    readonly smallest: ScreenSize;
    /** The largest size. */
    readonly largest: ScreenSize;
}

/** A widget with some of the properties set, as a person adds one. */
export interface WidgetPreset {
    /** The title, the widget's by default. */
    readonly title?: Message | string;
    /** The title of the presets that a gallery shows together, such as Tasks, none by default. */
    readonly group?: string;
    /** The app or the type whose objects show, which a gallery filters by, none by default. */
    readonly source?: Pick<ObjectAppearance, "title" | "icon" | "color">;
    /** The words that a search also finds, such as Chart, none by default. */
    readonly keywords?: readonly (Message | string)[];
    /** The size, the widget's by default. */
    readonly size?: ScreenSize;
    /** The properties to set, none by default. */
    readonly properties?: ScreenWidget["properties"];
}

/** Follow the presets of a widget in a component. */
export type WidgetPresetsHook = () => Accessor<readonly WidgetPreset[]>;

/** The properties of a component that sets up a widget. */
export interface WidgetSettingsProperties {
    /** What the person set, by property. */
    readonly values: ScreenWidget["properties"];
    /** Handle the person setting others. */
    readonly onValuesChange: (values: ScreenWidget["properties"]) => unknown;
}

/** How a package declares a widget. */
export interface WidgetDefinition<Fields extends ComponentFields = ComponentFields> {
    /** The name, unique among the package's widgets. */
    readonly name: string;
    /** The title, as people read it in the gallery and on the widget. */
    readonly title: Message;
    /** The sizes. */
    readonly sizes: WidgetSizes;
    /** Whether the widget draws on a card, or on the screen's ground as an app's icon does. */
    readonly ground: ScreenGround;
    /** The properties a person sets, such as a view. */
    readonly properties: Fields;
    /** Load the module whose default export sets up the hidden properties, none by default. */
    readonly settings?: () => Promise<{ readonly default: Component<WidgetSettingsProperties> }>;
    /** Load the module whose default export follows what a person adds, by default the widget. */
    readonly presets?: () => Promise<{ readonly default: WidgetPresetsHook }>;
    /** Load the module whose default export draws the widget. */
    readonly component: () => Promise<{ readonly default: Component<DeclaredProperties<Fields>> }>;
}

/** A part of a screen that a package draws and people place, such as what is up next. */
export class Widget implements Declaration {
    /** The declaring package. */
    readonly package: PackageVersion;
    /** The name, unique among the package's widgets. */
    readonly name: string;
    /** The title. */
    readonly title: Message;
    /** The sizes. */
    readonly sizes: WidgetSizes;
    /** Whether the widget draws on a card, or on the screen's ground. */
    readonly ground: ScreenGround;
    /** The properties a person sets. */
    readonly properties: ComponentFields;
    /** The actions that set the shown properties, by property, as the widget's menu lists them. */
    readonly actions: ReadonlyMap<string, Action>;
    /** The component that sets up the hidden properties, undefined for none. */
    readonly settings: LazyComponent<WidgetSettingsProperties> | undefined;
    /** Load the hook that follows what a person adds, undefined for the widget alone. */
    readonly presets: (() => Promise<WidgetPresetsHook>) | undefined;
    /** The component, loaded at the first draw. */
    readonly component: LazyComponent<DeclaredProperties<ComponentFields>>;

    /** Create a widget from a package and a definition. */
    constructor(owner: PackageVersion, definition: WidgetDefinition) {
        // copy the definition
        this.package = owner;
        this.name = DeclarationName.parse(definition.name);
        this.title = definition.title;
        this.sizes = definition.sizes;
        this.ground = definition.ground;
        this.properties = definition.properties;
        this.settings =
            definition.settings === undefined ? undefined : lazyModule(definition.settings);
        const { presets } = definition;
        this.presets =
            presets === undefined ? undefined : async () => (await loadModule(presets)).default;
        this.component = lazyModule(definition.component);

        // turn a boolean property on or off, and pick the value of any other
        this.actions = new Map(
            Object.entries(this.properties)
                .map(([name, field]) => field.actionInput(name, "required"))
                .filter(({ isHidden }) => !isHidden)
                .map((input) => [input.name, settingOf(this, input)]),
        );

        // refuse sizes out of order
        const { smallest, default: size, largest } = this.sizes;
        const isOrdered =
            fits(ScreenSize.parse(smallest), ScreenSize.parse(size)) &&
            fits(size, ScreenSize.parse(largest));
        if (!isOrdered) {
            throw new TypeError(
                `widget '${this.name}' is invalid: its default size lies outside its smallest and largest`,
            );
        }
    }

    /** Create the entry of a screen that shows a preset, as near to a size as the widget fits. */
    entry(
        { size = this.sizes.default, properties = {} }: WidgetPreset,
        near: ScreenSize = size,
    ): Omit<ScreenWidget, "place"> {
        const { smallest, largest } = this.sizes;

        return {
            widget: DeclarationReference.of(this),
            size: {
                columns: Math.min(largest.columns, Math.max(smallest.columns, near.columns)),
                rows: Math.min(largest.rows, Math.max(smallest.rows, near.rows)),
            },
            ground: this.ground,
            properties,
        };
    }

    /** Fill in what a person set with the defaults, refusing a value a property does not take. */
    values(given: JsonObject): DeclaredProperties<ComponentFields> {
        // leave out what the widget no longer declares
        const values = Object.fromEntries(
            Object.entries(given).filter(([name]) => name in this.properties),
        );

        // refuse a value that the field refuses
        for (const [name, value] of Object.entries(values)) {
            const issues = this.properties[name]?.issues(value, [name]) ?? [];
            if (issues.length > 0) {
                throw new TypeError(`property '${name}' of widget '${this.name}' is invalid`);
            }
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- each value passed its own field
        return { ...defaultsOf(this.properties), ...values } as DeclaredProperties<ComponentFields>;
    }
}

/** Declare a widget that people place on screens. */
export function defineWidget<Fields extends ComponentFields>(
    definition: WidgetDefinition<Fields>,
    module?: ModuleMetadata,
): Widget {
    const { package: owner } = ModuleMetadata.require(module, "defineWidget");

    return new Widget(owner, definition);
}

/** Create the action that sets a property of a widget. */
function settingOf(widget: Widget, input: ActionInput): Action {
    // refuse a property that a menu cannot title
    const { icon, label, name, type } = input;
    if (label === undefined || typeof label === "string") {
        throw new TypeError(
            `property '${name}' of widget '${widget.name}' is invalid: must have a label`,
        );
    }
    // refuse a property that a menu lists without an icon
    else if (icon === undefined) {
        throw new TypeError(
            `property '${name}' of widget '${widget.name}' is invalid: must have an icon`,
        );
    }

    return new Action(
        widget.package,
        { name: `widget.${widget.name}.${name}`, title: label, icon },
        undefined,
        [ActionInput.of("widgets", screenWidgets), ...(type.kind === "boolean" ? [] : [input])],
    );
}

/** Report whether a size fits into another. */
function fits(inner: ScreenSize, outer: ScreenSize): boolean {
    return inner.columns <= outer.columns && inner.rows <= outer.rows;
}
