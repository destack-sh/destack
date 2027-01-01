import type { PackageId } from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { Scope } from "@destack/sync";
import { principal } from "@destack/access";
import type { BrowserEnvironment } from "@destack/environment/browser";
import type { JSX } from "@solidjs/web";
import { render } from "@solidjs/web";
import { type Accessor, createComponent } from "solid-js";
import { PaletteContext, Palette } from "../../palette/palette.ts";
import { type Catalog, Localization, LocaleTag } from "@destack/locale";
import { ActionHost, ActionRegistry } from "../../page/action.ts";
import { ViewRoot } from "../../page/mount.ts";
import { useEnvironment, ViewMountContext } from "../../page/context.ts";
import { ViewState } from "../../declare/state.ts";
import { Errored } from "../../solid/flow.ts";
import { type PropertiesOf, Scenario, type ScenarioLayout } from "@destack/scenario";
import { CallStep, type ObjectType } from "@destack/object";
import type { Globals } from "../interaction.ts";
import { View } from "../../declare/view.ts";
import { MemorySpace, MemoryView, type MemoryViewProperties } from "./memory.ts";
import type { MemoryPort } from "./port.ts";
import { type JsonObject, present, schema } from "@destack/schema";
import {
    Accent,
    Appearance,
    Contrast,
    DEFAULT_DISPLAY,
    Density,
    Display,
    Motion,
    SURFACE_GROUND,
    TextSize,
    Theme,
    type ThemeDescription,
} from "@destack/theme";
import { destackTheme, THEMES, themeOf } from "@destack/theme/declare";
import { setting } from "@destack/setting/object";
import type { ObjectReplica } from "@destack/object/client";
import {
    accent,
    contrast,
    density,
    motion,
    textSize,
    theme,
    typeface,
} from "../../setting/display.ts";
import { loadIcons } from "../../scope/description.ts";
import { ViewError } from "../../error/error.ts";
import type { PageDeclarations } from "../../page/view.ts";
import { IconSpriteDocument } from "../../page/sprite.ts";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { Reference } from "@destack/style";

/** The paint of a scenario frame, the same as a page's root. */
const FRAME_PAINT: Readonly<Record<string, string>> = {
    "background-color": Reference.css("{color.background}"),
    [SURFACE_GROUND]: Reference.css("{color.background}"),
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
    typeface: Display.shape.typeface.exactOptional(),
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
    /** The language the frame renders in now. */
    readonly localization: Accessor<Localization>;
    /** Read the memory space the frame's view opened, failing before it opens or without a view. */
    readonly memory: () => MemorySpace;
    /**
     * Report whether the frame's memory space is cut from a home, never without a space.
     *
     * A page framed by another does not know a cut of the framing page.
     */
    readonly isCut: () => boolean;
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
    readonly layout?: ScenarioLayout;
    /** The globals, the host's own when absent. */
    readonly globals?: Globals;
    /** The properties, those its set steps leave when absent. */
    readonly properties?: JsonObject;
    /** The catalogs translating the messages of the scenario's package and its dependencies. */
    readonly catalogs?: readonly Catalog[];
    /** The object types of the packages its view opens, given on a page that builds them. */
    readonly objects?: readonly ObjectType[];
    /** The object types of the fixture apps that the scenarios install, by package. */
    readonly fixtures?: ReadonlyMap<PackageId, readonly ObjectType[]>;
    /** The builds of the page's image, which a view's memory space reads dependencies from. */
    readonly dependencies?: () => Promise<readonly BuildReader[]>;
    /** The declarations of the scenario's package. */
    readonly declared: PageDeclarations;
    /** The port to the space of the framing page, which the view joins. */
    readonly space?: MemoryPort;
}

/** Read where the frame goes: its own layout, else its scenario's, else a view across the page. */
export function frameLayout<Of, Step, Observation, Scope, Instance>(
    frame: ScenarioFrame<Of, Step, Observation, Scope, Instance>,
): ScenarioLayout {
    return (
        frame.layout ??
        frame.scenario.layout ??
        (frame.scenario.of instanceof View ? "fullscreen" : "centered")
    );
}

/** Read the variables of a scenario's theme in the globals' display. */
export function frameVariables(globals: Globals, shown: Theme): Readonly<Record<string, string>> {
    const { name: _name, ...display } = GlobalsDisplay.parse(globals.theme ?? {});

    return shown.variables({ ...DEFAULT_DISPLAY, ...display });
}

/** Read the custom properties of a scenario's frame: the theme's variables, then its paint. */
export function frameStyle(globals: Globals, shown: Theme): Readonly<Record<string, string>> {
    return { ...frameVariables(globals, shown), ...FRAME_PAINT };
}

/** Read the style of a person's frame: their theme and display, in the globals' appearance. */
function personStyle(globals: Globals, shown: Theme, display: Display): Record<string, string> {
    // follow the globals' appearance where the person follows the system's
    const { appearance } = GlobalsDisplay.parse(globals.theme ?? {});
    const current =
        appearance !== undefined && display.appearance === "system"
            ? { ...display, appearance }
            : display;

    return { ...shown.variables(current), ...FRAME_PAINT };
}

/** Set the globals' theme and display as the person's settings. */
async function placeTheme(own: ObjectReplica, globals: Globals): Promise<void> {
    // read the named theme, else the default
    const { name, ...display } = GlobalsDisplay.parse(globals.theme ?? {});
    const named =
        name === undefined || name === null
            ? destackTheme
            : present(
                  THEMES.find((each) => each.name === name),
                  `the theme '${name}'`,
              );
    const value = named === destackTheme ? null : named.definition;

    // read a write for each setting the globals give
    const writes = [
        name === undefined ? undefined : theme.write(value, {}),
        display.accent === undefined ? undefined : accent.write(display.accent, {}),
        display.contrast === undefined ? undefined : contrast.write(display.contrast, {}),
        display.density === undefined ? undefined : density.write(display.density, {}),
        display.motion === undefined ? undefined : motion.write(display.motion, {}),
        display.textSize === undefined ? undefined : textSize.write(display.textSize, {}),
        display.typeface === undefined ? undefined : typeface.write(display.typeface, {}),
    ];

    // write each setting the globals give
    for (const write of writes.filter((each) => each !== undefined)) {
        await own.$call(setting, "set", write).predicted;
    }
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
    // read the scenario's locale and theme settings
    const given = frame.globals ?? {};
    const locale = LocaleTag.parse(given.locale ?? MemorySpace.locale);

    // frame the declaration in the locale and the direction components read, styled with the theme's variables and the width
    const direction = given.direction === undefined ? {} : { direction: given.direction };
    const { timeZone } = environment;
    const localized = Localization.of(locale, frame.catalogs ?? [], { ...direction, timeZone });
    const localization = () => localized;

    // localize a view in the person's language and time zone, the globals' language over theirs
    const localize: MemoryViewProperties["localize"] = (profile) =>
        Localization.of(
            given.locale === undefined ? profile.locale : locale,
            frame.catalogs ?? [],
            { ...direction, timeZone: profile.timeZone },
        );

    // make the frame's element, styled in the locale, direction and theme
    const container = document.createElement("div");
    container.dataset["slot"] = "scenario";
    container.lang = locale;
    container.dir = localization().direction;
    const shown = frameTheme(given, frame.declared.theme);
    for (const [name, value] of Object.entries(frameStyle(given, shown))) {
        container.style.setProperty(name, value);
    }

    // size the frame to the width given, unless a framing page sizes it
    if (given.width !== undefined && frame.space === undefined) {
        container.style.width = `${given.width}px`;
    }

    // lay out a centred or padded frame
    const layout = frameLayout(frame);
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
    const { of } = frame.scenario;
    const actions = new ActionRegistry(
        of instanceof View ? { keys: of.keys, errors: of.errors, environment } : { environment },
    );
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
    const opening = Promise.withResolvers<MemorySpace>();
    const opened = (space: MemorySpace) => {
        // take the space, and place the globals' theme as the person's
        memory = space;
        opening.resolve(space);
        const own = present(space.clients.get(space.person.id), "the person's own scope");
        placeTheme(own, given).catch((error: unknown) => {
            if (!closing.signal.aborted) {
                globalThis.reportError(error);
            }
        });
    };

    // restyle the frame in the person's theme and display
    const restyle = (next: Theme, display: Display) =>
        restyleFrame(container, personStyle(given, next, display));

    // read the icons of other packages from the memory space
    const mount = {
        describe: async (scope: string = MemorySpace.space) =>
            await (await opening.promise).describe(scope),
        signal: closing.signal,
    };

    // render the declaration under its package's root and the palette
    const palette = new Palette({
        actions,
        declared: frame.declared.actions,
        localization,
        navigation: environment.navigation,
    });
    const dispose = render(
        () =>
            createComponent(PaletteContext, {
                value: palette,
                get children() {
                    return createComponent(ViewRoot, {
                        releases: () => [],
                        package: frame.scenario.package,
                        environment,
                        actions,
                        localization,
                        theme: shown,
                        sprite: new IconSprite(
                            new IconLibrary(frame.declared.icons, (owner) =>
                                loadIcons(owner, mount, environment),
                            ),
                            new IconSpriteDocument(document),
                        ),
                        get children() {
                            // draw nothing in place of a failure, which the root reports
                            return createComponent(Errored, {
                                fallback: (_thrown: () => unknown) => null,
                                get children() {
                                    return renderFrame(
                                        frame,
                                        opened,
                                        restyle,
                                        localize,
                                        closing.signal,
                                    );
                                },
                            });
                        },
                    });
                },
            }),
        container,
        undefined,
        // report each failure, which fails a play
        { onError: (error: unknown) => void ViewState.report(error) },
    );

    return {
        actions,
        localization,
        memory: () => present(memory, "the memory space of a view's scenario"),
        isCut: () => memory?.machine.isCut === true,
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
    restyle: (theme: Theme, display: Display) => void,
    localize: MemoryViewProperties["localize"],
    signal: AbortSignal,
): JSX.Element {
    // read the properties its set steps and a host's controls give, as its declaration takes them
    const { scenario } = frame;
    const membership = frame.globals?.membership;
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- the properties are JSON its declaration takes
    const properties = (frame.properties ?? Scenario.properties(scenario)) as PropertiesOf<Of>;

    // render a view in a memory space over the calls its scenario makes, or a part of it the scenario renders
    if (scenario.of instanceof View) {
        const part = scenario.render;

        // open the packages' types, keeping the view's own code of each method without any
        const own = scenario.of.objects;
        const declared = present(frame.objects, "the object types of the page's packages");
        const packaged = declared.map((object) => {
            // find code of the view that the package lacks
            const given = own.find((each) => each.same(object));
            const isCoded = Object.keys(given?.phases ?? {}).some(
                (name) => !(name in object.phases),
            );
            if (given === undefined || !isCoded) {
                return object;
            }

            // implement the view's type with the package's handlers
            const methods = Object.entries(object.methods).flatMap(([name, { phases }]) =>
                phases === undefined ? [] : [[name, phases] as const],
            );

            return given.implement({ methods: Object.fromEntries(methods) });
        });

        // add the view's other types, which a fixture view declares outside the packages
        const others = own.filter((object) => !declared.some((each) => each.same(object)));
        const objects = [...packaged, ...others];

        return createComponent(MemoryView, {
            view: scenario.of,
            objects,
            fixtures: frame.fixtures ?? new Map(),
            dependencies: present(frame.dependencies, "the builds of the page's image"),
            calls: callsOf(scenario),
            actions: frame.declared.actions,
            package: frame.declared.package,
            // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a view's scenario sets its location as its properties
            location: properties,
            membership,
            opened,
            restyle,
            space: frame.space ?? null,
            localize,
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
    // render the part in the memory space
    else {
        const part = scenario.render;
        const mount = MemorySpace.mount(membership, useEnvironment(), signal);

        return createComponent(ViewMountContext, {
            value: () => mount,
            get children() {
                return elementOf(part(properties));
            },
        });
    }
}

/** Read what a page's scenario renders as an element. */
function elementOf(rendered: unknown): JSX.Element {
    // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- a page's scenario renders an element
    return rendered as JSX.Element;
}

/** List the calls a view makes as it opens: its start's, then its own leading ones. */
function callsOf(scenario: Scenario): CallStep[] {
    // take the calls leading the scenario's steps, until a step other than a call or a property
    const steps = Scenario.steps(scenario);
    const first = steps.findIndex((step) => !("set" in Object(step)) && !("call" in Object(step)));
    const leading = first === -1 ? steps : steps.slice(0, first);

    return leading.flatMap((step) => {
        const call = CallStep.safeParse(step);

        return call.success ? [call.data] : [];
    });
}
