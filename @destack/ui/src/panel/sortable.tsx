import { t } from "@destack/locale";
import { DeclarationReference } from "@destack/package/declare";
import { present } from "@destack/schema";
import * as style from "@destack/style";
import { space } from "@destack/theme/tokens.stylex";
import {
    type Accessor,
    type JSX,
    children,
    createContext,
    createMemo,
    createSignal,
    For,
    onCleanup,
    Show,
    useContext,
    useLocale,
    useSetting,
    useView,
} from "@destack/view";
import { type Sidebar, sidebars } from "@destack/view/setting";
import {
    ContextMenu,
    ContextMenuCheckboxItem,
    ContextMenuContent,
    ContextMenuLabel,
    ContextMenuTrigger,
} from "../context-menu/index.ts";
import { Sortable, SortableContainer, SortableItem, type SortableMove } from "../sortable/index.ts";
import { useFrame } from "../frame/context.ts";
import { useMenu } from "../menu/index.ts";
import { PanelMenu, PanelMenuItem } from "./panel.tsx";

/** The sidebar of a view nobody changed: every entry as declared. */
export const DECLARED: Sidebar = { order: [], hidden: [], collapsed: [] };

/** The styles of a sortable menu's parts. */
const styles = style.create({
    // stand apart, each with its heading
    entries: {
        gap: space[4],
    },
    // leave the header's row in the item's layout
    header: {
        display: "contents",
    },
});

/** An entry a person orders and hides: its name and its title. */
interface PanelMenuSortableEntry {
    /** The name the person's sidebar stores it under. */
    readonly name: string;
    /** The title its menu shows. */
    readonly title: Accessor<string>;
}

/** The person's order of a menu's entries and the ones they hide, which the entries follow. */
class PanelMenuOrder {
    /** The person's sidebar of the view. */
    readonly #sidebar: Accessor<Sidebar>;
    /** Store the person's sidebar of the view. */
    readonly #store: (sidebar: Sidebar) => void;
    /** The entries in the order they render, as the app declares them. */
    readonly entries: Accessor<readonly PanelMenuSortableEntry[]>;
    /** Set the entries as declared. */
    readonly #setEntries: (
        change: (entries: readonly PanelMenuSortableEntry[]) => PanelMenuSortableEntry[],
    ) => void;
    /** The entries in the person's order, the ones they did not place after as declared. */
    readonly list: Accessor<readonly PanelMenuSortableEntry[]>;

    /** Create the order of a person's sidebar, which entries join as they render. */
    constructor(sidebar: Accessor<Sidebar>, store: (sidebar: Sidebar) => void) {
        // read and store the person's sidebar
        this.#sidebar = sidebar;
        this.#store = store;

        // follow the entries as they render
        const [entries, setEntries] = createSignal<readonly PanelMenuSortableEntry[]>([], {
            ownedWrite: true,
        });
        this.entries = entries;
        this.#setEntries = (change) => void setEntries(change);
        this.list = createMemo(() => {
            // rank the placed ones by the person's order, the rest after them as declared
            const { order } = this.#sidebar();
            const declared = this.entries();
            const rank = (entry: PanelMenuSortableEntry) => {
                const placed = order.indexOf(entry.name);

                return placed === -1 ? order.length + declared.indexOf(entry) : placed;
            };

            return declared.toSorted((left, right) => rank(left) - rank(right));
        });
    }

    /** Add an entry as declared, until its owner ends. */
    add(entry: PanelMenuSortableEntry): void {
        this.#setEntries((entries) => [...entries, entry]);
        onCleanup(() => this.#setEntries((entries) => entries.filter((each) => each !== entry)));
    }

    /** Put the entries' nodes in the person's order, each other node in its declared place. */
    arrange<Node>(nodes: readonly Node[]): Node[] {
        // pair each entry's node with its name, in the person's order
        const named = (node: Node) =>
            node instanceof HTMLElement ? node.dataset["entry"] : undefined;
        const ordered = this.list().map((entry) => entry.name);
        const entries = nodes
            .flatMap((node) => {
                const name = named(node);

                return name === undefined ? [] : [{ node, name }];
            })
            .toSorted((left, right) => ordered.indexOf(left.name) - ordered.indexOf(right.name));

        // put them into the places entries take, each other node where it is
        let next = 0;

        return nodes.map((node) =>
            named(node) === undefined
                ? node
                : present(entries[next++], "a named entry's node").node,
        );
    }

    /** Report whether the person hides an entry. */
    isHidden(name: string): boolean {
        return this.#sidebar().hidden.includes(name);
    }

    /** Store a person's move of an entry, between the entries it lands between. */
    move(move: SortableMove): void {
        // place it after the one before it, else before the one after it, else last
        const names = this.list()
            .map((entry) => entry.name)
            .filter((name) => name !== move.id);
        const index = PanelMenuOrder.#index(names, move);
        const order = names.toSpliced(index, 0, move.id);

        // store the new order
        this.#store({ ...this.#sidebar(), order });
    }

    /** Find where a move lands among the other names. */
    static #index(names: readonly string[], move: SortableMove): number {
        // after the one before it
        if (move.previous !== undefined) {
            return names.indexOf(move.previous) + 1;
        }
        // before the one after it
        else if (move.next !== undefined) {
            return names.indexOf(move.next);
        }
        // last
        else {
            return names.length;
        }
    }

    /** Store whether the person shows an entry. */
    show(name: string, isShown: boolean): void {
        // take it out of the hidden ones, then back in when hidden
        const others = this.#sidebar().hidden.filter((each) => each !== name);

        this.#store({ ...this.#sidebar(), hidden: isShown ? others : [...others, name] });
    }
}

/** The nearest menu whose entries a person orders and hides, null outside one. */
const PanelMenuOrderContext = createContext<PanelMenuOrder | null>(null);

/** Render a menu whose entries the person drags into their order and hides, for every space. */
export function PanelMenuSortable(properties: {
    /** The entries, each a sortable item. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // follow the person's sidebar of the view
    const locale = useLocale();
    const view = useView();
    const [all, store] = useSetting(sidebars);
    const key = DeclarationReference.key(DeclarationReference.of(useFrame()));
    const order = new PanelMenuOrder(
        () => all()[key] ?? DECLARED,
        (sidebar) =>
            void store({ ...all(), [key]: sidebar }, { installation: view().installation.id }),
    );

    return (
        <PanelMenuOrderContext value={order}>
            <ContextMenu>
                {/* Entries, in the person's order */}
                <Sortable onMove={(move) => order.move(move)}>
                    <SortableContainer
                        id={key}
                        label={locale().render(t.context("title")`Sidebar`)}
                        render={(attributes) => (
                            <PanelMenu {...attributes} xstyle={styles.entries} />
                        )}
                    >
                        <PanelMenuEntries>{properties.children}</PanelMenuEntries>
                    </SortableContainer>
                </Sortable>

                {/* A check for each entry, which shows or hides it */}
                <ContextMenuContent>
                    <ContextMenuLabel>
                        {locale().render(t.context("title")`Show in sidebar`)}
                    </ContextMenuLabel>
                    <For each={order.list()}>
                        {(entry) => (
                            <ContextMenuCheckboxItem
                                checked={!order.isHidden(entry.name)}
                                onCheckedChange={(isShown) => order.show(entry.name, isShown)}
                            >
                                {entry.title()}
                            </ContextMenuCheckboxItem>
                        )}
                    </For>
                </ContextMenuContent>
            </ContextMenu>
        </PanelMenuOrderContext>
    );
}

/** Render an entry's header, whose right click opens the sortable menu's list of entries. */
export function PanelMenuSortableHeader(properties: {
    /** The header's row. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // open the entries' menu inside a sortable menu, else stand as the row alone
    const order = useContext(PanelMenuOrderContext);
    if (order === null) {
        return <>{properties.children}</>;
    }

    return (
        <ContextMenuTrigger state={useMenu()} xstyle={styles.header}>
            {properties.children}
        </ContextMenuTrigger>
    );
}

/** Render a sortable menu's entries in the person's order, so reading and tabbing follow it too. */
function PanelMenuEntries(properties: { readonly children?: JSX.Element }): JSX.Element {
    // create the entries inside the menu, then order their nodes
    const order = present(useContext(PanelMenuOrderContext), "the sortable menu around entries");
    const nodes = children(() => properties.children);
    const arranged = createMemo(() => order.arrange(nodes.toArray()));

    return <>{arranged()}</>;
}

/** Render an entry of a menu, which a sortable menu places in the person's order or hides. */
export function PanelMenuSortableItem(properties: {
    /** The name the person's sidebar stores it under. */
    readonly name: string;
    /** The title the menu of entries shows. */
    readonly title: string;
    /** The entry's content. */
    readonly children?: JSX.Element;
}): JSX.Element {
    // join the nearest sortable menu, else stand as a plain entry
    const order = useContext(PanelMenuOrderContext);
    if (order === null) {
        return <PanelMenuItem>{properties.children}</PanelMenuItem>;
    }
    const { name } = properties;
    order.add({ name, title: () => properties.title });

    return (
        <Show when={!order.isHidden(name)}>
            <SortableItem
                id={name}
                label={properties.title}
                activator="item"
                sensors={["pointer"]}
                data-entry={name}
                render={(attributes) => <PanelMenuItem {...attributes} />}
            >
                {properties.children}
            </SortableItem>
        </Show>
    );
}
