import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { IconSpriteContext } from "../declare/icon.ts";
import { computeAccessibleName } from "dom-accessibility-api";
import type { BrowserEnvironment } from "@destack/environment/browser";
import { setContext } from "@solidjs/signals";
import { createComponent, createRoot, flush } from "solid-js";
import { ActionRegistry } from "../page/action.ts";
import { PageEntry, PageEntryContext } from "../page/entry.ts";
import {
    ActionRegistryContext,
    EnvironmentContext,
    TelemetryContext,
    ViewErroredContext,
    ViewLoadingContext,
} from "../page/context.ts";
import { TelemetryScope } from "@destack/telemetry";
import { ViewState } from "../declare/state.ts";
import { PageRoot } from "../page/root.ts";
import { onTestFinished } from "@destack/test";
import type { JSX } from "@solidjs/web";
import * as web from "@solidjs/web";
import type { Scenario } from "@destack/scenario";
import { present } from "@destack/schema";
import { renderScenario } from "../scenario/page/frame.ts";
import { testBrowser, testWorld } from "./browser.ts";
import { IconSpriteDocument } from "../page/sprite.ts";
import { TEST_DECLARED, TestErrored, TestLoading, TestStates } from "./declared.tsx";

/** The class attributes StyleX writes, whose names hash the styles. */
const CLASS_ATTRIBUTE = / class="[^"]*"/gu;

/** The comments Solid places around inserted content: empty, and hydration's open and close. */
const MARKER = /<!--[$/]?-->/gu;

/** The bodies of inline icons, which load on their own schedule. */
const ICON_BODY = /(<svg[^>]*>).*?(<\/svg>)/gu;

/** The ids Solid generates, numbered across every render in a test file. */
const GENERATED_ID = /cl-\d+/gu;

/** How `render` mounts. */
export interface RenderOptions {
    /** The element to render into, a new one in the document by default. */
    readonly container?: HTMLElement;
    /** Hydrate the server's HTML the container holds instead of rendering anew. */
    readonly hydrate?: boolean;
    /** The id of the server root hydrated, such as an island's, the page's when absent. */
    readonly renderId?: string;
    /** The environment an element renders in, the test's simulated tab by default. */
    readonly environment?: BrowserEnvironment;
    /** The actions the components handle, a registry of its own by default. */
    readonly actions?: ActionRegistry;
}

/** A rendered element: its container, and how to unmount it before the test ends. */
export interface RenderResult {
    /** The element rendered into. */
    readonly container: HTMLElement;
    /** Unmount the element, which happens after the test otherwise. */
    readonly unmount: () => void;
}

/** The bootstrap the document's hydration script installs before a page hydrates. */
interface HydrationBootstrap {
    /** The events replayed once their elements hydrate. */
    readonly events: unknown[];
    /** The elements already hydrated. */
    readonly completed: WeakSet<object>;
    /** The resources the server streamed. */
    readonly r: Record<string, unknown>;
    /** Mark a hydration step. */
    readonly fe: () => void;
}

/** Install the bootstrap of a document's hydration script, then run a server root's scripts. */
export function installHydration(root: HTMLElement): () => void {
    // keep Solid's hydration bootstrap
    if (!Reflect.has(globalThis, "_$HY")) {
        const bootstrap: HydrationBootstrap = {
            events: [],
            completed: new WeakSet(),
            r: {},
            fe() {},
        };
        Reflect.set(globalThis, "_$HY", bootstrap);
    }

    // run the root's inline scripts before the page's script
    for (const script of root.querySelectorAll("script:not([src]):not([type])")) {
        // oxlint-disable-next-line typescript/no-implied-eval, typescript/no-unsafe-call -- happy-dom runs no scripts
        new Function(script.textContent)();
    }

    return () => {
        Reflect.deleteProperty(globalThis, "_$HY");
    };
}

/** Render an element, or a scenario's declaration as hosts do, into a container in the document. */
export function render<Of, Step, Observation, Scope>(
    ui: (() => JSX.Element) | Scenario<Of, Step, Observation, Scope, JSX.Element>,
    options: RenderOptions = {},
): RenderResult {
    // take the given container, or a new one in the document
    const container = options.container ?? document.createElement("div");
    if (!container.isConnected) {
        document.body.append(container);
    }

    // render an element under the given environment, the test's simulated tab by default
    const environment = options.environment ?? testBrowser();
    const closing = new AbortController();
    const actions = options.actions ?? new ActionRegistry();
    actions.listen(closing.signal);
    const telemetry = TelemetryScope.of(import.meta.destack.package, environment.telemetry);
    const onError = ViewState.recorder(telemetry, () => false);
    const element =
        typeof ui !== "function"
            ? ui
            : () =>
                  createComponent(PageRoot, {
                      environment,
                      telemetry,
                      actions,
                      sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                      get children() {
                          return createComponent(TestStates, {
                              get children() {
                                  return ui();
                              },
                          });
                      },
                  });

    // hydrate the server's HTML under the bootstrap its document installs, or render anew
    let dispose: () => void;
    if (options.hydrate === true) {
        if (typeof element !== "function") {
            throw new TypeError("a scenario renders anew, so it cannot hydrate");
        }
        const uninstall = installHydration(container);
        const disposeHydration = web.hydrate(
            element,
            container,
            options.renderId === undefined ? { onError } : { onError, renderId: options.renderId },
        );
        dispose = () => {
            disposeHydration();
            uninstall();
        };
    } else if (typeof element === "function") {
        dispose = web.render(element, container, undefined, { onError });
    } else {
        const rendered = renderScenario(
            container,
            { declared: TEST_DECLARED, scenario: element },
            environment,
        );
        dispose = () => rendered[Symbol.dispose]();
    }

    // settle the first render's effects, as the page does before a person acts
    flush();

    // unmount and remove once, by hand or after the test
    let isMounted = true;
    const unmount = (): void => {
        if (isMounted) {
            isMounted = false;
            closing.abort();
            dispose();
            container.remove();
        }
    };
    onTestFinished(unmount);

    return { container, unmount };
}

/** A hook run under an environment, as Solid Testing Library's `renderHook` answers it. */
export interface HookResult<Result> {
    /** What the hook returned. */
    readonly result: Result;
    /** Dispose the hook's owner, which happens after the test otherwise. */
    readonly cleanup: () => void;
}

/** Run a hook under an environment, the DOM's browser by default, disposing it after the test. */
export function renderHook<Result>(
    hook: () => Result,
    options: Pick<RenderOptions, "environment"> = {},
): HookResult<Result> {
    // run the hook in a page root of its own
    const { result, dispose } = createPageRoot(
        (disposeRoot) => ({ result: hook(), dispose: disposeRoot }),
        options.environment,
    );

    // dispose once, by hand or after the test
    let isRunning = true;
    const cleanup = (): void => {
        if (isRunning) {
            isRunning = false;
            dispose();
        }
    };
    onTestFinished(cleanup);

    return { result, cleanup };
}

/** Run a function in a root under an environment, as Solid's `createRoot` does. */
export function createPageRoot<Result>(
    run: (dispose: () => void) => Result,
    environment: BrowserEnvironment = testBrowser(),
): Result {
    return createRoot((dispose) => {
        // provide the environment, the telemetry, the actions and the icons' sprite a page root provides
        setContext(EnvironmentContext, environment);
        setContext(PageEntryContext, new PageEntry(environment.navigation));
        setContext(
            TelemetryContext,
            TelemetryScope.of(import.meta.destack.package, environment.telemetry),
        );
        setContext(ActionRegistryContext, new ActionRegistry());
        setContext(
            IconSpriteContext,
            new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
        );
        setContext(ViewLoadingContext, TestLoading);
        setContext(ViewErroredContext, TestErrored);

        return run(dispose);
    });
}

/** Press a key on the focused element, or on the body when nothing has the focus. */
export function press(key: string): void {
    const target = document.activeElement ?? document.body;
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
}

/** Return the text of the focused element. */
export function focused(): string {
    return document.activeElement?.textContent ?? "";
}

/** Return a container's markup without the comments Solid places around inserted content. */
export function unmarked(container: Element): string {
    return container.innerHTML.replaceAll(MARKER, "");
}

/** Return a container's markup without classes, markers and icon bodies. */
export function markup(container: Element): string {
    // drop markers, classes and icon bodies
    const html = unmarked(container).replaceAll(CLASS_ATTRIBUTE, "").replaceAll(ICON_BODY, "$1$2");

    // number each generated id by its first use
    const ids = new Map<string, string>();

    return html.replaceAll(GENERATED_ID, (id) => {
        const numbered = ids.get(id) ?? `id-${ids.size + 1}`;
        ids.set(id, numbered);

        return numbered;
    });
}

/** Return the class attribute of each child of a container, in order. */
export function classes(container: Element): string[] {
    return [...container.children].map((child) => child.className);
}

/** Show and hide popovers by a `data-popover-open` attribute, which `:popover-open` matches. */
export function stubPopovers(): void {
    // keep the prototype's own members to restore
    const prototype = HTMLElement.prototype;
    const show = Object.getOwnPropertyDescriptor(prototype, "showPopover");
    const hide = Object.getOwnPropertyDescriptor(prototype, "hidePopover");
    const matches = Object.getOwnPropertyDescriptor(Element.prototype, "matches");
    const closest = Object.getOwnPropertyDescriptor(Element.prototype, "closest");
    const original: unknown = matches?.value;
    if (typeof original !== "function") {
        throw new TypeError("element matches method is missing");
    }
    const match = (element: Element, selectors: string): boolean =>
        Boolean(Reflect.apply(original, element, [selectors]));

    // mark a shown popover with the slot of the element it anchors to, firing its toggle
    Object.defineProperty(prototype, "showPopover", {
        configurable: true,
        value(this: HTMLElement, options?: ShowPopoverOptions) {
            // refuse a popover out of the document, as the platform does
            if (!this.isConnected) {
                throw new DOMException(
                    "Failed to execute 'showPopover' on 'HTMLElement': Invalid on disconnected popover elements.",
                    "InvalidStateError",
                );
            }

            // mark it shown
            if (!this.hasAttribute("data-popover-open")) {
                this.setAttribute("data-popover-open", String(options?.source?.dataset["slot"]));
                toggle(this, "open");
            }
        },
    });
    Object.defineProperty(prototype, "hidePopover", {
        configurable: true,
        value(this: HTMLElement) {
            if (this.hasAttribute("data-popover-open")) {
                this.removeAttribute("data-popover-open");
                toggle(this, "closed");
            }
        },
    });

    // match a shown popover as the platform's open popover
    Object.defineProperty(Element.prototype, "matches", {
        configurable: true,
        value(this: Element, selectors: string) {
            return match(this, selectors.replaceAll(":popover-open", "[data-popover-open]"));
        },
    });
    Object.defineProperty(Element.prototype, "closest", {
        configurable: true,
        value(this: Element, selectors: string): Element | null {
            return this.matches(selectors)
                ? this
                : (this.parentElement?.closest(selectors) ?? null);
        },
    });

    // toggle the popover a clicked button targets, as its default action
    document.addEventListener("click", toggleTarget);

    // restore the prototypes and the document after the test
    onTestFinished(() => {
        // restore the popover verbs and the match
        restore(prototype, "showPopover", show);
        restore(prototype, "hidePopover", hide);
        restore(Element.prototype, "matches", matches);
        restore(Element.prototype, "closest", closest);

        // stop toggling targets
        document.removeEventListener("click", toggleTarget);
    });
}

/** Toggle the popover a clicked button targets, unless a handler prevented the click. */
function toggleTarget(event: Event): void {
    const button = event.target instanceof Element ? event.target.closest("[popovertarget]") : null;
    const popover = document.getElementById(button?.getAttribute("popovertarget") ?? "");
    if (event.defaultPrevented || !(button instanceof HTMLElement) || popover === null) {
        return;
    } else if (popover.hasAttribute("data-popover-open")) {
        popover.hidePopover();
    } else {
        popover.showPopover({ source: button });
    }
}

/** Fire the toggle event a popover fires as it opens or closes. */
function toggle(popover: HTMLElement, newState: "open" | "closed"): void {
    const event = new Event("toggle");
    Object.assign(event, { oldState: newState === "open" ? "closed" : "open", newState });
    popover.dispatchEvent(event);
}

/** Put back a member of a prototype, or remove it when the prototype had none. */
function restore(
    prototype: object,
    name: string,
    descriptor: PropertyDescriptor | undefined,
): void {
    if (descriptor === undefined) {
        Reflect.deleteProperty(prototype, name);
    } else {
        Object.defineProperty(prototype, name, descriptor);
    }
}

/** Wait until a check passes after a change within an element. */
export async function changed(
    element: Element,
    check: () => boolean,
    milliseconds: number,
): Promise<void> {
    // answer a check that passes already
    if (check()) {
        return;
    }

    // watch the element in its own window
    const view = present(element.ownerDocument.defaultView, "the element's window");
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const observer = new view.MutationObserver(() => {
        if (check()) {
            resolve();
        }
    });
    observer.observe(element, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
    });

    // give up once the time passes on the test's clock, moving time until either happens
    const { simulation, tab } = testWorld();
    const { clock } = tab;
    const timer = clock.setTimeout(() => {
        const { textContent } = element;
        reject(
            new TypeError(`element is invalid after ${milliseconds} ms: shows '${textContent}'`),
        );
    }, milliseconds);
    try {
        await simulation.wait(promise);
    } finally {
        observer.disconnect();
        clock.clearTimeout(timer);
    }
}

/** Move the test's clock to the tab's next frame, running what the frame starts. */
export async function frame(): Promise<void> {
    const { simulation, tab } = testWorld();
    await simulation.wait(tab.display.frame());
}

/** Move the test's clock on, running the timers due meanwhile, such as a popover's open delay. */
export async function wait(milliseconds: number): Promise<void> {
    const { simulation } = testWorld();
    await simulation.sleep(milliseconds);
}

/** Read the name a screen reader says of an element, empty for none. */
export function accessibleName(element: Element): string {
    return computeAccessibleName(element);
}
