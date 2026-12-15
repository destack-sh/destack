import { HOME_INSTALLATION } from "@destack/account/object";
import type { SpaceAddress } from "@destack/account/address";
import { DeclarationReference } from "@destack/package/declare";
import { PALETTE_VIEW, ViewAddress } from "../declare/address.ts";
import { ACTION_PARAMETER, FOCUS_PARAMETER } from "../declare/context.ts";
import { present } from "@destack/schema";
import { type Address, Keybinding } from "@destack/object";
import type { ActionDeclaration } from "./declaration.ts";
import type { ActionEntry } from "./entry.ts";
import { type ActionRegistry, palette, redo, undo } from "../page/action.ts";
import type { FrameReading } from "../frame/method.ts";
import { Keyboard, type Localization } from "@destack/locale";
import { type Accessor, createSignal } from "../solid/reactive.ts";
import { createContext, useContext } from "../solid/context.ts";

/** The event a standard action the desktop's Edit menu chooses arrives as, its name the detail. */
const ACTION_EVENT = "destack:action";

/** The standard actions the desktop's Edit menu runs, which a focused field runs itself. */
const EDIT_ACTIONS = [undo, redo];

/** Where a person opened the palette, and the action they asked for there, null for none. */
export interface PaletteOpening {
    /** The element the person was at, null for the page itself. */
    readonly focus: Element | null;
    /** The action the palette opens at, null for its list. */
    readonly action: DeclarationReference | null;
}

/** The command palette over a page, and the one place the page's key combinations run. */
export class PaletteOverlay {
    /** Where the palette is open, null while closed. */
    readonly opening: Accessor<PaletteOpening | null>;
    /** The actions the page's components handle. */
    readonly #actions: ActionRegistry;
    /** The method actions the page's package declares, with their declared key combinations. */
    readonly #declared: readonly ActionDeclaration[];
    /** Read the page's localization now. */
    readonly #localization: () => Localization;
    /** Set where the palette is open. */
    readonly #setOpening: (opening: PaletteOpening | null) => void;

    /** Serve the palette over a page with its handled actions and its package's declared ones. */
    constructor(options: {
        readonly actions: ActionRegistry;
        readonly declared: readonly ActionDeclaration[];
        readonly localization: () => Localization;
    }) {
        // set the handled and declared actions and what the page reads now, closed
        this.#actions = options.actions;
        this.#declared = options.declared;
        this.#localization = options.localization;
        const [opening, setOpening] = createSignal<PaletteOpening | null>(null, {
            ownedWrite: true,
        });
        this.opening = opening;
        this.#setOpening = setOpening;
    }

    /** Run what the person's keys bind until aborted: a handled action, else the palette at it. */
    listen(signal: AbortSignal): void {
        // read the person's keyboard, and run each press their key combinations bind
        this.#actions.setKeyboard(Keyboard.of(navigator.userAgent));
        this.#actions.track(signal);
        const listener = (event: KeyboardEvent) => {
            // run the view's action for the keys, else open the palette at it
            const focus = this.#actions.target(event);
            const actions = this.#actions.nearest(focus);
            const isField = PaletteOverlay.#isField(event.target);
            const bindings = this.keybindings(focus).filter(
                ({ focus: allowed }) => allowed === "any" || !isField,
            );
            actions.type(event, bindings, undefined, (binding) => {
                const bound = actions.find(binding.action);
                if (bound !== undefined && actions.has(bound, focus)) {
                    actions.start(bound, focus, binding.input);
                } else {
                    this.open(focus, binding.action);
                }
            });
        };
        window.addEventListener("keydown", listener, { signal });

        // run undo and redo from the desktop's Edit menu
        const perform = (event: Event) => {
            // find the chosen action and the focused view
            const focus = document.activeElement;
            const actions = this.#actions.nearest(focus);
            const action = EDIT_ACTIONS.find(
                (each) => event instanceof CustomEvent && each.name === event.detail,
            );
            // refuse an action outside the Edit menu
            if (action === undefined) {
                throw new TypeError("the desktop chose an action outside the Edit menu");
            }
            // run a field's own
            else if (PaletteOverlay.#isField(focus)) {
                PaletteOverlay.#edit(action.name);
            }
            // else run the view's, if it has one
            else if (actions.has(action, focus)) {
                void actions
                    .run(action, focus)
                    .catch((error: unknown) => globalThis.reportError(error));
            }
        };
        window.addEventListener(ACTION_EVENT, perform, { signal });
    }

    /** List the key combinations at a focus: its handled actions', then the package's offered. */
    keybindings(focus: Element | null): Keybinding[] {
        // bind each handled action by its view's keys, and each declared one while the person offers them
        const overrides = this.#actions.shortcuts();
        const isOffered = this.#actions.isOffered();
        const nearest = this.#actions.nearest(focus);
        const actions = nearest.actions(focus).flatMap((action) => nearest.keybindings(action));
        const declared = isOffered
            ? this.#declared.flatMap((action) => {
                  // bind them outside fields alone, since they open the palette
                  const { keybindings = [] } = action.description;
                  const outside = keybindings.map((each) => ({ ...each, focus: "page" as const }));

                  return Keybinding.choose(action, "page", outside, overrides);
              })
            : [];

        return [...actions, ...declared];
    }

    /** Open the palette over a focus, at an action when one is asked for. */
    open(focus: Element | null, action?: DeclarationReference): void {
        this.#setOpening({ focus, action: action ?? null });
    }

    /** Address the palette view of a space's Home over a location, at an opening's action. */
    static address(space: SpaceAddress, location: string, opening: PaletteOpening): Address {
        // ask for the location, and the action where the opening has one
        const query = new URLSearchParams({ [FOCUS_PARAMETER]: location });
        if (opening.action !== null) {
            query.set(ACTION_PARAMETER, DeclarationReference.key(opening.action));
        }

        return ViewAddress.of({
            space,
            installation: HOME_INSTALLATION,
            view: PALETTE_VIEW,
            path: `/?${query.toString()}`,
        });
    }

    /** Close the palette. */
    close(): void {
        this.#setOpening(null);
    }

    /** Start an action at a focus, closing the palette first. */
    start(reference: DeclarationReference, focus: Element | null): void {
        // close the palette, then start the action at the focus
        this.close();
        const actions = this.#actions.nearest(focus);
        const action = present(actions.find(reference), `the action ${reference.name}`);
        actions.start(action, focus);
    }

    /** Read the actions handled at a focus, and the objects selected there. */
    async read(focus: Element | null): Promise<FrameReading> {
        return {
            actions: await this.#entries(focus),
            selection: [...this.#actions.nearest(focus).selection(focus)],
        };
    }

    /** Report whether a target is a field, which handles keys such as undo itself. */
    static #isField(target: EventTarget | null): boolean {
        return (
            target instanceof HTMLInputElement ||
            target instanceof HTMLTextAreaElement ||
            target instanceof HTMLSelectElement ||
            (target instanceof HTMLElement && target.isContentEditable)
        );
    }

    /** Run an editing command, such as undo, in the focused field. */
    static #edit(command: string): void {
        // oxlint-disable-next-line typescript/no-deprecated -- the editing command is the platform's only way to run a field's undo
        document.execCommand(command);
    }

    /** List the actions handled at a focus as the palette offers them, with their keys. */
    async #entries(focus: Element | null): Promise<ActionEntry[]> {
        // find the keys there
        const localization = this.#localization();
        const bindings = this.keybindings(focus);
        const keyboard = this.#actions.keyboard();

        // offer each by the first of its keys without input values
        const bound = new Map(
            bindings
                .filter((each) => Keybinding.isFor(each, {}))
                .toReversed()
                .map((each) => [
                    DeclarationReference.key(each.action),
                    Keybinding.on(each, keyboard)[0],
                ]),
        );

        // offer what the rows there allow, leaving out the palette itself
        const allowed = await this.#actions.nearest(focus).at(focus);

        return allowed
            .filter((action) => action !== palette)
            .map((action) => ({
                kind: "action",
                packageId: action.package.id,
                name: action.reference.name,
                title: localization.render(action.title),
                category:
                    action.category === undefined ? null : localization.render(action.category),
                keybinding: bound.get(DeclarationReference.key(action.reference)) ?? null,
                call: null,
            }));
    }
}

/** The palette over the page, null for a page without one. */
export const PaletteContext = createContext<PaletteOverlay | null>(null);

/** Read the palette over the page, failing outside a page with one. */
export function usePalette(): PaletteOverlay {
    return present(useContext(PaletteContext), "the palette over the page");
}
