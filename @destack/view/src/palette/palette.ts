import { HOME_INSTALLATION } from "@destack/account/object";
import type { SpaceAddress } from "@destack/account/address";
import { DeclarationReference } from "@destack/package/declare";
import { PALETTE_VIEW, ViewAddress } from "../declare/address.ts";
import { ACTION_PARAMETER, FOCUS_PARAMETER } from "../declare/context.ts";
import { nth, present } from "@destack/schema";
import { type Action, type Address, Keybinding } from "@destack/object";
import type { ActionDeclaration } from "./declaration.ts";
import {
    type ActionEntry,
    type PaletteEntry,
    PaletteFocus,
    type PaletteSource,
    type PaletteSources,
} from "./entry.ts";
import { Search } from "@destack/db";
import type { Identifier } from "@destack/schema";
import type { ActionRegistry } from "../page/action.ts";
import { palette, redo, undo } from "../declare/action.ts";
import type { FrameResult } from "../frame/method.ts";
import { Keyboard, type Localization } from "@destack/locale";
import { type Accessor, createSignal, untrack } from "../solid/reactive.ts";
import { createContext, useContext } from "../solid/context.ts";

/** The event a standard action the desktop's Edit menu chooses arrives as, its name the detail. */
const ACTION_EVENT = "destack:action";

/** The standard actions the desktop's Edit menu runs, which a focused field runs itself. */
const EDIT_ACTIONS = [undo, redo];

/** Where a person opened the palette, and the action they asked for. */
export interface PaletteOpening {
    /** The element the person was at, null for the page itself. */
    readonly focus: Element | null;
    /** The action the palette opens at, null for its list. */
    readonly action: DeclarationReference | null;
}

/** How much higher an entry ranks for the focused window. */
const BOOSTS = { space: 0.25, installation: 0.5, object: 1 } as const;

/** The command palette over a page, and the one place the page's key combinations run. */
export class Palette {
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
    /** The early keys waiting for the palette's window. */
    #typed = "";
    /** The palette window's writer. */
    #typing: ((text: string) => void) | null = null;

    /** Serve the palette over a page with its handled actions and its package's declared ones. */
    constructor(options: {
        readonly actions: ActionRegistry;
        readonly declared: readonly ActionDeclaration[];
        readonly localization: () => Localization;
    }) {
        // set the handled and declared actions, closed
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
            // leave the keys to the open palette
            if (this.opening() !== null) {
                // take the early keys
                if (Keyboard.isPrintable(event) && !Palette.#isField(event.target)) {
                    event.preventDefault();
                    this.type(event.key);
                }

                return;
            }

            // run the view's action for the keys, else open the palette at it
            const focus = this.#actions.target(event);
            const isField = Palette.#isField(event.target);
            const bindings = this.keybindings(focus).filter(
                ({ focus: allowed }) => allowed === "any" || !isField,
            );
            this.#actions.nearest(focus).type(event, bindings, undefined, (binding) => {
                const bound = this.#find(binding.action, focus);
                if (bound?.actions.has(bound.action, focus) === true) {
                    bound.actions.start(bound.action, focus, binding.input);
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
            else if (Palette.#isField(focus)) {
                Palette.#edit(action.name);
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
        // bind each handled action, and each declared one while offered
        const overrides = this.#actions.shortcuts();
        const isOffered = this.#actions.isOffered();
        const actions = distinct(
            this.#around(focus).map((around) =>
                around.actions(focus).map((action) => ({ action, around })),
            ),
        ).flatMap(({ action, around }) => around.keybindings(action));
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

    /** Handle the action opening the palette, until the returned function runs. */
    handle(): () => void {
        return this.#actions.handle(palette, { run: (event) => this.open(event.element) });
    }

    /** Open the palette over a focus, at an action when one is asked for. */
    open(focus: Element | null, action?: DeclarationReference): void {
        this.#typed = "";
        this.#setOpening({ focus, action: action ?? null });
    }

    /** Send text to the open palette's window, else keep it until the window follows. */
    type(text: string): void {
        // drop text while the palette is closed
        if (untrack(this.opening) === null) {
            return;
        }

        // send it to the window, else wait
        if (this.#typing !== null) {
            this.#typing(text);
        } else {
            this.#typed += text;
        }
    }

    /** Send the early keys and later text to a window until stopped. */
    follow(write: (text: string) => void): () => void {
        // send the early keys
        if (this.#typed !== "") {
            write(this.#typed);
            this.#typed = "";
        }
        this.#typing = write;

        return () => {
            if (this.#typing === write) {
                this.#typing = null;
            }
        };
    }

    /** Address the palette view of a space's Home, over no location. */
    static view(space: SpaceAddress): Address {
        return ViewAddress.of({
            space,
            installation: HOME_INSTALLATION,
            path: `/${PALETTE_VIEW}`,
        });
    }

    /** Address the palette view of a space's Home over a location, at the open palette's action. */
    address(space: SpaceAddress, location: string): Address {
        // ask for the location, and the action where the palette opened at one
        const opening = present(this.opening(), "the palette's opening");
        const query = new URLSearchParams({ [FOCUS_PARAMETER]: location });
        if (opening.action !== null) {
            query.set(ACTION_PARAMETER, DeclarationReference.key(opening.action));
        }

        return ViewAddress.of({
            space,
            installation: HOME_INSTALLATION,
            path: `/${PALETTE_VIEW}?${query.toString()}`,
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
        const found = present(this.#find(reference, focus), `the action ${reference.name}`);
        found.actions.start(found.action, focus);
    }

    /** Read the actions handled at a focus, and the objects selected there. */
    async actions(focus: Element | null): Promise<FrameResult<"actions.read">> {
        return {
            actions: await this.#entries(focus),
            objects: [...this.#actions.nearest(focus).selection(focus)],
        };
    }

    /** Rank the entries that match a query. */
    rank(entries: readonly PaletteEntry[], query: string, focus: PaletteFocus): PaletteEntry[] {
        const search = Search.of(query);
        const scored = entries.flatMap((entry) => {
            const match = this.match(entry, search);

            return match === undefined ? [] : [{ entry, score: match + this.boost(entry, focus) }];
        });

        return scored
            .toSorted(
                (left, right) =>
                    right.score - left.score || left.entry.title.localeCompare(right.entry.title),
            )
            .map(({ entry }) => entry);
    }

    /** Score how an entry's words match a search, undefined where they do not. */
    match(entry: PaletteEntry, search: Search): number | undefined {
        const installation = "installation" in entry ? entry.installation : "";
        const category = "category" in entry ? (entry.category ?? "") : "";

        return search.score([entry.title, installation, category]);
    }

    /** Score how an entry relates to the focused window. */
    boost(entry: PaletteEntry, focus: PaletteFocus): number {
        // read the entry's space and installation against the focus
        const space = this.space(entry);
        const installation =
            entry.kind === "view"
                ? entry.installation
                : entry.kind === "action"
                  ? entry.call?.installation
                  : undefined;
        const isSpace = space !== undefined && space === focus.space;
        const isInstallation = isSpace && installation === focus.installation;

        // read whether an action's call acts on the focused objects' type
        const call = entry.kind === "action" ? entry.call : null;
        const isObject = call !== null && PaletteFocus.ids(focus, call).length > 0;

        return (
            (isSpace ? BOOSTS.space : 0) +
            (isInstallation ? BOOSTS.installation : 0) +
            (isObject ? BOOSTS.object : 0)
        );
    }

    /** Read the space an entry belongs to, absent for a window or an action of the page. */
    space(entry: PaletteEntry): Identifier<"space"> | undefined {
        if (entry.kind === "window") {
            return undefined;
        } else if (entry.kind === "action") {
            return entry.call?.space;
        } else if (entry.kind === "space") {
            return entry.id;
        }

        return entry.space;
    }

    /** Read the source an entry comes from: its kind's, or the package declaring it. */
    source(entry: PaletteEntry): PaletteSource {
        const sources = { window: "windows", space: "spaces", object: "recent" } as const;

        return entry.kind === "view" || entry.kind === "action"
            ? entry.packageId
            : sources[entry.kind];
    }

    /** Report whether the person's sources offer an entry: every source but those turned off. */
    isOffered(entry: PaletteEntry, sources: PaletteSources): boolean {
        return sources[this.source(entry)] !== false;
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

    /** List whose actions run at a focus: the view mounted there, then the page around it. */
    #around(focus: Element | null): readonly ActionRegistry[] {
        const nearest = this.#actions.nearest(focus);

        return nearest === this.#actions ? [nearest] : [nearest, this.#actions];
    }

    /** Find an action at a focus, and the nearest that has it. */
    #find(
        reference: DeclarationReference,
        focus: Element | null,
    ): { readonly action: Action; readonly actions: ActionRegistry } | undefined {
        return this.#around(focus)
            .flatMap((actions) => {
                const action = actions.find(reference);

                return action === undefined ? [] : [{ action, actions }];
            })
            .at(0);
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
        const allowed = await Promise.all(
            this.#around(focus).map(async (around) =>
                (await around.at(focus)).map((action) => ({ action })),
            ),
        );

        return distinct(allowed)
            .filter(({ action }) => action !== palette)
            .map(({ action }) => ({
                kind: "action",
                packageId: action.package.id,
                name: action.reference.name,
                title: localization.render(action.title),
                icon: action.icon,
                category:
                    action.category === undefined ? null : localization.render(action.category),
                keybinding: bound.get(DeclarationReference.key(action.reference)) ?? null,
                call: null,
                creates:
                    action.call?.isCreation === true &&
                    action.call.object.definition.presentable !== undefined
                        ? action.call.object.typeReference
                        : null,
            }));
    }
}

/** List the entries of several lists, each action by its first. */
function distinct<Entry extends { readonly action: Action }>(
    lists: readonly (readonly Entry[])[],
): Entry[] {
    // take the first of each action, the lists in order
    const byKey = Map.groupBy(lists.flat(), ({ action }) =>
        DeclarationReference.key(action.reference),
    );

    return [...byKey.values()].map((entries) => nth(entries, 0));
}

/** The palette over the page, null for a page without one. */
export const PaletteContext = createContext<Palette | null>(null);

/** Read the palette over the page, failing outside a page with one. */
export function usePalette(): Palette {
    return present(useContext(PaletteContext), "the palette over the page");
}
