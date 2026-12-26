import { SEARCH_SCORE, type Search } from "@destack/db";
import type { TextSpan } from "@destack/object";
import type { ObjectReference } from "@destack/sync";
import {
    type Accessor,
    createMemo,
    createSignal,
    type JSX,
    QueryStatus,
    type Setter,
    useEnvironment,
} from "@destack/view";
import type { PaletteUse } from "@destack/view/setting";
import type { CommandIcon, CommandState } from "../command/index.ts";
import type { Accessory } from "../accessory/index.ts";

/** The recent entries the root page lists while the search is empty. */
const RECENT_SHOWN = 5;

/** The entries of a group a palette lists, as many as a person reads before they search. */
const GROUP_SHOWN = 50;

/** The best entries of a group a search lists, about two screens, as typing on narrows it. */
const SEARCH_SHOWN = 20;

/** The uses a palette remembers, the least frecent dropping out past it. */
const RECENT_KEPT = 50;

/** The time over which a use's weight halves, a week, after Firefox's frecency. */
const HALF_LIFE = 7 * 24 * 60 * 60 * 1000;

/** The most a remembered use lifts an entry above an equal match, under one match step. */
const FRECENCY_WEIGHT = 0.5;

/** The remembered uses of a palette's entries. */
type Uses = readonly PaletteUse[];

/** Something an entry does: the first opens it, the rest in a panel. */
export interface PaletteAction {
    /** The action's id, unique among its entry's. */
    readonly id: string;
    /** The title. */
    readonly title: string;
    /** The icon beside the title, drawn by a function for any other. */
    readonly icon?: CommandIcon;
    /** The key combination that runs it. */
    readonly shortcut?: string;
    /** Whether it removes something, which the palette marks. */
    readonly isDestructive?: boolean;
    /** Whether it cannot run now. */
    readonly isDisabled?: boolean;
    /** Whether the palette stays open after it runs, closing by default. */
    readonly isStayingOpen?: boolean;
    /** Do it. */
    readonly run: () => Promise<void> | void;
}

/** An entry of a palette: what it shows, what it does, and the page it opens. */
export interface PaletteItem {
    /** The entry's id, unique in its palette, which its uses are remembered by. */
    readonly id: string;
    /** The title. */
    readonly title: string;
    /** The line after the title, such as its kind. */
    readonly subtitle?: string;
    /** The object it shows, whose own actions its panel lists too. */
    readonly object?: ObjectReference;
    /** The object it is in. */
    readonly parent?: ObjectReference;
    /** The passage a search matched, with its inline nodes, shown after the title. */
    readonly excerpt?: readonly TextSpan[];
    /** The icon before the title. */
    readonly icon?: CommandIcon;
    /** Further words a search matches. */
    readonly keywords?: readonly string[];
    /** The key combination that runs the entry from anywhere, shown at its end. */
    readonly shortcut?: string;
    /** The details at the entry's end, such as its status or its space. */
    readonly accessories?: readonly Accessory[];
    /** What it does, the first on Enter and the second on Command or Control with Enter. */
    readonly actions: readonly PaletteAction[];
    /** The page an entry without actions opens, such as the people to assign to. */
    readonly page?: () => PalettePage;
    /** Render the entry's detail beside the list. */
    readonly detail?: () => JSX.Element;
}

/** A group of a page's entries under a heading. */
export interface PaletteGroup {
    /** The group's id. */
    readonly id: string;
    /** The heading. */
    readonly title: string;
    /** The entries, in their order before a search ranks them. */
    readonly items: Accessor<readonly PaletteItem[]>;
    /** Who ranks the entries a search finds: the palette by default, or the owner that searched. */
    readonly ranking?: "palette" | "owner";
    /** The text the entries match, which they mark, the typed one when absent. */
    readonly text?: Accessor<string | undefined>;
    /** Whether the entries are whole, "complete" for those that wait for no answer. */
    readonly status: Accessor<QueryStatus>;
}

/** A page of a palette: its groups of entries and its search's placeholder. */
export interface PalettePage {
    /** The page's id. */
    readonly id: string;
    /** The title its chip shows in the search. */
    readonly title: string;
    /** The icon its chip shows before the title, none for a page without one. */
    readonly icon?: CommandIcon;
    /** The text the empty search shows. */
    readonly placeholder?: string;
    /** The groups of entries. */
    readonly groups: readonly PaletteGroup[];
}

/** A group's entries as a search ranks them. */
export interface PaletteResult {
    /** The group. */
    readonly group: PaletteGroup;
    /** Its entries that match, best first. */
    readonly items: readonly PaletteItem[];
}

/** The shown page's entries as a search ranks them: the recent ones, then each group's. */
export interface PaletteResults {
    /** The page's id. */
    readonly page: string;
    /** The typed text. */
    readonly text: string;
    /** The most frecent entries, listed first on an empty root search. */
    readonly recent: readonly PaletteItem[];
    /** Each group with other matching entries or a wait for them, the best title match first. */
    readonly groups: readonly PaletteResult[];
}

/** A palette's pages, ranking, remembered uses and actions panel, over its command's search. */
export class PaletteState {
    /** The command whose search and page stack the palette steers. */
    readonly command: CommandState;
    /** The entry whose actions panel is open, none while it is closed. */
    readonly acting: Accessor<PaletteItem | undefined>;
    /** The remembered uses of the entries. */
    readonly uses: Accessor<Uses>;
    /** Replace the entry whose actions panel is open. */
    readonly #setActing: Setter<PaletteItem | undefined>;
    /** Handle the remembered uses changing. */
    readonly #onUsesChange: (uses: Uses) => void;
    /** The root page. */
    readonly #root: () => PalettePage;
    /** The root pages a person switches between. */
    readonly tabs: Accessor<readonly PalettePage[]>;
    /** Handle a person switching to another root page. */
    readonly #onTabChange: (id: string) => void;
    /** The pages opened over the root, by name. */
    readonly #opened = new Map<string, PalettePage>();
    /** Close the palette. */
    readonly #close: () => void;
    /** Read the time now, in milliseconds since the epoch. */
    readonly #now: () => number;
    /** The shown page's groups with their entries, listed once per change to them. */
    readonly #listed: Accessor<readonly Pick<PaletteResult, "group" | "items">[]>;

    /** Create a palette over a command, its root page and the uses its owner keeps. */
    constructor(options: {
        readonly command: CommandState;
        readonly root: () => PalettePage;
        readonly tabs: Accessor<readonly PalettePage[]>;
        readonly onTabChange: (id: string) => void;
        readonly uses: Accessor<Uses>;
        readonly onUsesChange: (uses: Uses) => void;
        readonly close: () => void;
    }) {
        // start without an open panel
        const [acting, setActing] = createSignal<PaletteItem | undefined>(undefined, {
            ownedWrite: true,
        });
        const environment = useEnvironment();
        this.command = options.command;
        this.acting = acting;
        this.uses = options.uses;
        this.#setActing = setActing;
        this.#onUsesChange = options.onUsesChange;
        this.#root = options.root;
        this.tabs = options.tabs;
        this.#onTabChange = options.onTabChange;
        this.#close = options.close;
        this.#now = () => environment.clock.now();

        // list the entries apart from the search, which ranks them on every key
        this.#listed = createMemo(
            () => this.page().groups.map((group) => ({ group, items: group.items() })),
            { lazy: true },
        );
    }

    /** Read the page shown: the newest opened, else the root. */
    page(): PalettePage {
        // read the root, or the page the command's stack names, which the palette opened
        const name = this.command.page();
        const page = name === undefined ? this.#root() : this.#opened.get(name);
        if (page === undefined) {
            throw new RangeError(
                `palette page '${String(name)}' is invalid: the palette never opened it`,
            );
        }

        return page;
    }

    /** Read the root page's id, the chosen tab. */
    tab(): string {
        return this.#root().id;
    }

    /** Report whether a person can switch the root page: there are several, and none is left. */
    isSwitching(): boolean {
        return this.tabs().length > 1 && this.command.pages().length === 0;
    }

    /** Switch to a root page. */
    select(id: string): void {
        if (id !== this.tab()) {
            this.#onTabChange(id);
        }
    }

    /** Switch to the root page some places after the chosen one, around the ends. */
    step(offset: number): void {
        // find the tab that many places on
        const tabs = this.tabs();
        const index = tabs.findIndex((page) => page.id === this.tab());
        const next = tabs.at((index + offset) % tabs.length);

        // switch to it
        if (next !== undefined) {
            this.select(next.id);
        }
    }

    /** Open an entry's page over the shown one. */
    drill(item: PaletteItem): void {
        // refuse an entry without a page
        const page = item.page?.();
        if (page === undefined) {
            throw new TypeError(`palette entry '${item.id}' is invalid: opens no page`);
        }

        this.open(page);
    }

    /** Open a page over the shown one, which Backspace leaves. */
    open(page: PalettePage): void {
        // forget the pages the command has left, then open the new one
        const stacked = new Set(this.command.pages().map((each) => each.name));
        for (const name of this.#opened.keys()) {
            if (!stacked.has(name)) {
                this.#opened.delete(name);
            }
        }
        this.#opened.set(page.id, page);
        this.command.push({
            name: page.id,
            title: page.title,
            ...(page.icon === undefined ? {} : { icon: page.icon }),
        });
    }

    /** Open or close an entry's actions panel. */
    act(item: PaletteItem | undefined): void {
        this.#setActing(item);
    }

    /** Run an entry's action, its first by default, remembering the use and closing the palette. */
    async run(
        item: PaletteItem,
        action: PaletteAction | undefined = item.actions[0],
    ): Promise<void> {
        // refuse an entry that does nothing
        if (action === undefined) {
            throw new TypeError(`palette entry '${item.id}' is invalid: missing actions`);
        }

        // remember the use, start the action, then close, so a framed palette asks its shell first
        this.#remember(item.id);
        this.#setActing(undefined);
        const running = action.run();
        if (action.isStayingOpen !== true) {
            this.#close();
        }
        await running;
    }

    /**
     * Rank the shown page's entries for the search: the recent first on an empty root search.
     *
     * An entry keeps its place while its title opens with the text or its owner ranks it.
     * One that only contains the text gives way to what an owner finds later.
     */
    results(last?: PaletteResults): PaletteResults {
        // number the entries that a search shows already, by their titles or their owner
        const search = this.command.search.search();
        const text = this.command.search.value();
        const page = this.page().id;
        const isSame = !search.isEmpty && last?.text === text && last.page === page;
        const known = (isSame ? last.groups : []).flatMap(({ group, items }) =>
            items.filter((item) => group.ranking === "owner" || openingScore([item], search) > 0),
        );
        const places = new Map(known.map((item, index) => [item.id, index]));
        const placeOf = (item: PaletteItem) => places.get(item.id) ?? places.size;

        // rank each group's matching entries, lifting the frecent ones
        const ranked = this.#listed().map(({ group, items }) => ({
            group,
            items: group.ranking === "owner" ? items : this.#rank(items, search),
        }));

        // put the recent entries first on the root while the search is empty
        const recent = search.isEmpty && this.command.pages().length === 0 ? this.#recent() : [];
        const shown = new Set(recent.map((item) => item.id));
        const limit = search.isEmpty ? GROUP_SHOWN : SEARCH_SHOWN;
        const groups = ranked
            .map(({ group, items }) => ({
                group,
                items: items
                    .filter((item) => !shown.has(item.id))
                    .toSorted((left, right) =>
                        group.ranking === "owner" ? 0 : placeOf(left) - placeOf(right),
                    )
                    .slice(0, limit),
            }))
            // show a group on the empty search while it waits for its entries
            .filter(
                ({ group, items }) =>
                    items.length > 0 || (search.isEmpty && group.status() === "pending"),
            )
            .map((result) => ({
                result,
                place: Math.min(places.size, ...result.items.map(placeOf)),
                score: openingScore(result.items, search),
            }))
            .toSorted((left, right) => left.place - right.place || right.score - left.score)
            .map(({ result }) => result);

        return { page, text, recent, groups };
    }

    /** Read whether the entries of the shown groups are whole. */
    status(): QueryStatus {
        return QueryStatus.join(this.page().groups.map((group) => group.status()));
    }

    /** Report whether the empty search waits for its first entries. */
    isOpening(): boolean {
        return (
            this.command.search.search().isEmpty &&
            this.status() === "pending" &&
            this.#listed().every(({ items }) => items.length === 0)
        );
    }

    /** List the entries a search matches, the best first, lifting the frecent ones. */
    #rank(items: readonly PaletteItem[], search: Search): PaletteItem[] {
        return items
            .flatMap((item) => {
                const score = search.score(textsOf(item));

                return score === undefined
                    ? []
                    : [{ item, score: score + this.#frecency(item.id) }];
            })
            .toSorted((left, right) => (search.isEmpty ? 0 : right.score - left.score))
            .map(({ item }) => item);
    }

    /** List the page's most frecent entries. */
    #recent(): PaletteItem[] {
        const items = new Map(
            this.#listed()
                .flatMap((listed) => listed.items)
                .map((item) => [item.id, item]),
        );

        return this.uses()
            .toSorted((left, right) => this.#frecency(right.id) - this.#frecency(left.id))
            .flatMap((use) => {
                const item = items.get(use.id);

                return item === undefined ? [] : [item];
            })
            .slice(0, RECENT_SHOWN);
    }

    /** Weigh an entry's uses, each halving in weight every week, as a lift below one match step. */
    #frecency(id: string): number {
        // weigh nothing for an entry never used
        const use = this.uses().find((each) => each.id === id);
        if (use === undefined) {
            return 0;
        }

        // halve the count's weight each week since the last use, and bound the lift
        const weight = use.count * 0.5 ** ((this.#now() - use.last) / HALF_LIFE);

        return FRECENCY_WEIGHT * (1 - 1 / (1 + weight));
    }

    /** Count a use of an entry and hand on the most frecent uses. */
    #remember(id: string): void {
        // put the entry's use first with one more count, then the others by frecency up to the limit
        const now = this.#now();
        const known = this.uses().find((use) => use.id === id);
        const others = this.uses()
            .filter((use) => use.id !== id)
            .toSorted((left, right) => this.#frecency(right.id) - this.#frecency(left.id));
        const next = [{ id, count: (known?.count ?? 0) + 1, last: now }, ...others].slice(
            0,
            RECENT_KEPT,
        );
        this.#onUsesChange(next);
    }
}

/** Score the best title a search is or opens, 0 for an empty search or no such title. */
function openingScore(items: readonly PaletteItem[], search: Search): number {
    // keep the groups in their order without words
    if (search.isEmpty) {
        return 0;
    }
    const best = Math.max(0, ...items.map(({ title }) => search.score([title]) ?? 0));

    return best >= SEARCH_SCORE.opening ? best : 0;
}

/** List what a search finds an entry by: its title, its other words, and its subtitle. */
function textsOf(item: PaletteItem): string[] {
    return [
        item.title,
        ...(item.keywords ?? []),
        ...(item.subtitle === undefined ? [] : [item.subtitle]),
        ...(item.excerpt ?? []).flatMap((span) => ("text" in span ? [span.text] : [])),
    ];
}
