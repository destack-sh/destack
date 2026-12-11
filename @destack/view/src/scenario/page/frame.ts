import type { PackageId } from "@destack/package";
import { Scope } from "@destack/sync";
import { principal } from "@destack/access";
import type { ObjectType } from "@destack/object";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { createComponent, createSignal } from "solid-js";
import { type Catalog, Localization, LocaleTag, SOURCE_LOCALE } from "@destack/locale";
import { ActionHost, ActionRegistry } from "../../page/action.ts";
import { ViewRoot } from "../../page/mount.ts";
import { Operation, type PropertiesOf, Scenario } from "@destack/scenario";
import { CallStep } from "@destack/object";
import type { Globals } from "../interaction.ts";
import { View } from "../../declare/view.ts";
import { MemorySpace, MemoryView } from "./memory.ts";
import type { MemoryPort } from "./port.ts";
import { type JsonObject, present, schema } from "@destack/schema";
import {
    Accent,
    Appearance,
    Contrast,
    DEFAULT_DISPLAY,
    Density,
    Motion,
    TextSize,
    Theme,
    type ThemeDescription,
    Typeface,
} from "@destack/theme";
import { destackTheme, THEMES, themeOf } from "@destack/theme/declare";
import { deviceSetting } from "@destack/setting/object";
import type { ObjectReplica } from "@destack/object/client";
import { theme } from "../../setting/display.ts";
import { ViewError } from "../../error/error.ts";
import type { PageDeclarations } from "../../page/view.ts";
import { IconSpriteDocument } from "../../page/sprite.ts";
import { IconLibrary, IconSprite } from "@destack/icon";
import { Presentation } from "../../browser/presentation.ts";
import { Reference } from "@destack/style";

/** The paint of a point's frame, the theme's paint of a page's root in `theme.css`. */
const FRAME_PAINT: Readonly<Record<string, string>> = {
    "background-color": Reference.css("{color.background}"),
    color: Reference.css("{color.foreground}"),
    "font-family": Reference.css("{font.text}"),
    "font-size": Reference.css("{text.base.fontSize}"),
    "line-height": Reference.css("{text.base.lineHeight}"),
    "accent-color": Reference.css("{swatch.accentSolid}"),
};

/** The display the globals set, each choice the person's default when absent. */
export const GlobalsDisplay = schema.object({
    /** The name of one of Destack's themes, or null for the package's own. */
    name: schema
        .enum(THEMES.map(({ name }) => name))
        .nullable()
        .exactOptional(),
    /** The appearance. */
    appearance: Appearance.exactOptional(),
    /** The text size. */
    textSize: TextSize.exactOptional(),
    /** The density, or null for the theme's own. */
    density: Density.nullable().exactOptional(),
    /** The interface typeface, or null for the theme's. */
    typeface: Typeface.nullable().exactOptional(),
    /** The contrast. */
    contrast: Contrast.exactOptional(),
    /** The motion. */
    motion: Motion.exactOptional(),
    /** The accent, or null for the theme's own. */
    accent: Accent.nullable().exactOptional(),
});

/** A scenario rendered in a frame on a page, which unmounts as it is disposed. */
export interface Frame extends Disposable {
    /** The actions of the frame's page. */
    readonly actions: ActionRegistry;
    /** The language the frame renders in. */
    readonly localization: Localization;
    /** Read the memory space the frame's view opened, failing before it opens or without a view. */
    readonly memory: () => MemorySpace;
}

/** What a scenario's frame shows. */
export interface ScenarioFrame<
    Of = unknown,
    Step = unknown,
    Observation = unknown,
    Scope = unknown,
    Instance = JSX.Element,
> {
    /** The scenario. */
    readonly scenario: Scenario<Of, Step, Observation, Scope, Instance>;
    /** The layout, the scenario's own when absent. */
    readonly layout?: Scenario["layout"];
    /** The globals, the host's own when absent. */
    readonly globals?: Globals;
    /** The properties, those its set steps leave when absent. */
    readonly properties?: JsonObject;
    /** The catalogs translating the messages of the scenario's package and its dependencies. */
    readonly catalogs?: readonly Catalog[];
    /** The object types of the packages its view opens, given on a page that builds them. */
    readonly objects?: readonly ObjectType[];
    /** The object types of the fixture apps its scenarios install, by package, none when absent. */
    readonly fixtures?: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** The declarations of the scenario's package, Destack's theme alone when absent. */
    readonly declared?: PageDeclarations;
    /** The framing page's space its view joins, a space of its own when absent. */
    readonly space?: MemoryPort;
}

/** Read the custom properties of a scenario's frame: the theme's variables, then its paint. */
export function frameStyle(globals: Globals, shown: Theme): Readonly<Record<string, string>> {
    const { name: _name, ...display } = GlobalsDisplay.parse(globals.theme ?? {});

    return { ...shown.variables({ ...DEFAULT_DISPLAY, ...display }), ...FRAME_PAINT };
}

/** Read the style of a person's frame: theirs, the globals' appearance as the system's. */
function presentedStyle(globals: Globals, presentation: Presentation): Record<string, string> {
    // take the person's style under the frame's paint
    const style: Record<string, string> = { ...presentation.style, ...FRAME_PAINT };

    // follow the system's appearance the globals give, as a browser follows its system's
    const { appearance } = GlobalsDisplay.parse(globals.theme ?? {});
    if (appearance !== undefined && style["color-scheme"] === "light dark") {
        style["color-scheme"] = appearance === "system" ? "light dark" : appearance;
    }

    return style;
}

/** Place the theme the globals give on the person's device, as the person would choose it. */
async function placeTheme(own: ObjectReplica, globals: Globals): Promise<void> {
    // place nothing without a theme in the globals
    const { name } = GlobalsDisplay.parse(globals.theme ?? {});
    if (name === undefined) {
        return;
    }

    // place the setting's default for Destack's theme or none, else the named theme's definition
    const named =
        name === null
            ? destackTheme
            : present(
                  THEMES.find((each) => each.name === name),
                  `the theme '${name}'`,
              );
    const value = named === destackTheme ? null : named.definition;
    await own.$call(deviceSetting, "set", theme.deviceWrite(value)).predicted;
}

/** Replace a frame's custom properties and color scheme with a style, keeping its layout. */
function restyleFrame(container: HTMLElement, style: Readonly<Record<string, string>>): void {
    // remove the custom properties the style drops
    for (let index = container.style.length - 1; index >= 0; index--) {
        const property = container.style.item(index);
        if (property.startsWith("--") && !(property in style)) {
            container.style.removeProperty(property);
        }
    }

    // set each of the style's properties
    for (const [property, value] of Object.entries(style)) {
        container.style.setProperty(property, value);
    }
}

/** Read the theme of a scenario's frame: the globals', else the package's, else Destack's. */
export function frameTheme(globals: Globals, description: ThemeDescription | undefined): Theme {
    // take the moon theme the globals name, if any
    const { name } = GlobalsDisplay.parse(globals.theme ?? {});

    return THEMES.find((each) => each.name === name) ?? themeOf(description);
}

/** Render a scenario's declaration into an element in a browser environment. */
export function renderScenario<Of, Step, Observation, Scope, Instance>(
    element: HTMLElement,
    frame: ScenarioFrame<Of, Step, Observation, Scope, Instance>,
    environment: BrowserEnvironment,
): Frame {
    // read the locale and theme settings the scenario is given
    const given = frame.globals ?? {};
    const locale = LocaleTag.parse(given.locale ?? SOURCE_LOCALE);

    // frame the declaration in the locale and the direction components read, styled with the theme's variables and the width
    const direction = given.direction === undefined ? {} : { direction: given.direction };
    const { timeZone } = environment;
    const first = Localization.of(locale, frame.catalogs ?? [], { ...direction, timeZone });
    const [localized, setLocalized] = createSignal(first, { ownedWrite: true });

    // follow the language as a page does, so parts that read it once at setup show here
    const localization = Localization.follow(localized);

    // make the frame's element, styled in the locale, direction and theme
    const container = document.createElement("div");
    container.dataset["slot"] = "scenario";
    container.lang = locale;
    container.dir = localization.direction;
    const shown = frameTheme(given, frame.declared?.theme);
    for (const [name, value] of Object.entries(frameStyle(given, shown))) {
        container.style.setProperty(name, value);
    }
    const [components, setComponents] = createSignal(shown.components, { ownedWrite: true });

    // size the frame to the width given
    if (given.width !== undefined) {
        container.style.width = `${given.width}px`;
    }

    // lay out a centred or padded frame
    const layout = frame.layout ?? frame.scenario.layout;
    if (layout === "centered") {
        container.style.display = "grid";
        container.style.gridTemplateColumns = "minmax(0, 1fr)";
        container.style.placeItems = "center";
        container.style.alignContent = "center";
        container.style.minHeight = "100dvh";
        container.style.padding = Reference.css("{space.6}");
        container.style.boxSizing = "border-box";
    } else if (layout === "padded") {
        container.style.minHeight = "100dvh";
        container.style.padding = Reference.css("{space.6}");
        container.style.boxSizing = "border-box";
    }

    // fill the window edge to edge, the page scrolling past it as a document does
    if (layout === "fullscreen") {
        container.style.minHeight = "100dvh";
        container.style.display = "grid";
        container.style.gridTemplateColumns = "minmax(0, 1fr)";
        container.style.gridTemplateRows = "minmax(0, 1fr)";
    }
    element.append(container);

    // run the keys of the actions the declaration handles until it unmounts, binding a view's own keys
    const closing = new AbortController();
    const keys = frame.scenario.of instanceof View ? { keys: frame.scenario.of.keys } : {};
    const actions = new ActionRegistry(keys);
    actions.listen(closing.signal);

    // run a part's actions for the memory space's person in it, as a memory view does
    if (!(frame.scenario.of instanceof View)) {
        const person = principal.user.reference(Scope.universe.id, MemorySpace.user);
        actions.attach(
            {
                open: ActionHost.closed,
                clients: new Map(),
                scope: MemorySpace.space,
                installation: MemorySpace.installation,
                person,
            },
            closing.signal,
        );
    }

    // take the memory space a view opens, for the steps that cut its link or call in it
    let memory: MemorySpace | undefined;
    const opened = (space: MemorySpace) => {
        // keep the space
        memory = space;

        // present the view as its person sees it, again as their settings and profile change
        const page = {
            context: {
                user: space.person,
                space: MemorySpace.space,
                installation: MemorySpace.installation,
            },
            packageId: frame.scenario.package.id,
            theme: shown,
        };
        const own = present(space.clients.get(space.person.id), "the person's own scope");
        const following = Presentation.follow(page, own, space.device.id, closing.signal);

        // place the globals' theme on the person's device, then localize and restyle with each presentation
        void (async () => {
            await placeTheme(own, given);
            for await (const next of following) {
                const tag = given.locale === undefined ? next.locale : locale;
                const options = { ...direction, timeZone: next.timeZone };
                setLocalized(Localization.of(tag, frame.catalogs ?? [], options));
                container.lang = tag;
                restyleFrame(container, presentedStyle(given, next));
                setComponents(next.components);
            }
        })().catch((error: unknown) => {
            if (!closing.signal.aborted) {
                globalThis.reportError(error);
            }
        });
    };

    // render the declaration under its package's root as every page does, removing the frame on unmount
    const dispose = render(
        () =>
            createComponent(ViewRoot, {
                package: frame.scenario.package,
                environment,
                actions,
                localization,
                components,
                sprite: new IconSprite(
                    new IconLibrary(frame.declared?.icons ?? []),
                    new IconSpriteDocument(document),
                ),
                get children() {
                    return renderFrame(frame, opened);
                },
            }),
        container,
    );

    return {
        actions,
        localization,
        memory: () => present(memory, "the memory space of a view's scenario"),
        [Symbol.dispose]: () => {
            closing.abort();
            dispose();
            container.remove();
        },
    };
}

/** Render what a scenario shows: its view, or its declaration with properties. */
function renderFrame<Of, Step, Observation, Scope, Instance>(
    frame: ScenarioFrame<Of, Step, Observation, Scope, Instance>,
    opened: (memory: MemorySpace) => void,
): JSX.Element {
    // read the properties its set steps and a host's controls give, as its declaration takes them
    const { scenario } = frame;
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the properties are JSON its declaration takes
    const properties = (frame.properties ?? Scenario.properties(scenario)) as PropertiesOf<Of>;

    // render a view in a memory space over the calls its scenario makes, or a part of it the scenario renders
    if (scenario.of instanceof View) {
        const part = scenario.render;

        // open the packages' types and the view's own, which a fixture view declares outside them
        const packaged = present(frame.objects, "the object types of the page's packages");
        const objects = [...new Set([...packaged, ...scenario.of.objects])];

        return createComponent(MemoryView, {
            view: scenario.of,
            objects,
            fixtures: frame.fixtures ?? new Map(),
            calls: callsOf(scenario),
            actions: frame.declared?.actions ?? [],
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a view's scenario sets its location as its properties
            location: properties,
            opened,
            space: frame.space ?? null,
            ...(part === undefined ? {} : { render: () => elementOf(part(properties)) }),
        });
    }
    // refuse a scenario of anything else without a render
    else if (scenario.render === undefined) {
        throw ViewError.of(
            "RENDER_REQUIRED",
            `render function or view of scenario '${scenario.name}' is required`,
        );
    }
    // render it with the properties, as an element
    else {
        return elementOf(scenario.render(properties));
    }
}

/** Read what a page's scenario renders as an element. */
function elementOf(rendered: unknown): JSX.Element {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a page's scenario renders an element
    return rendered as JSX.Element;
}

/** List the calls a view makes as it opens: its start's, then its own leading ones. */
function callsOf(scenario: Scenario): CallStep[] {
    // take the calls leading the start's steps and the scenario's own, until a step other than a call or a property
    const steps = [
        ...Scenario.start(scenario),
        ...scenario.when.map((entry) => Operation.step(entry)),
    ];
    const first = steps.findIndex((step) => !("set" in Object(step)) && !("call" in Object(step)));
    const leading = first === -1 ? steps : steps.slice(0, first);

    return leading.flatMap((step) => {
        const call = CallStep.safeParse(step);

        return call.success ? [call.data] : [];
    });
}
