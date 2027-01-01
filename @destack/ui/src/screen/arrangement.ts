import {
    type FindResult,
    Screen,
    screen,
    ScreenWidgets,
    ScreenArea,
    type ScreenGround,
    type ScreenPlace,
    type ScreenSize,
    type ScreenStep,
    type ScreenWidget,
} from "@destack/object";
import type { Submission } from "@destack/object/client";
import { DeclarationReference } from "@destack/package/declare";
import { MergePatch, Uuid } from "@destack/schema";
import {
    type Accessor,
    createDeferred,
    createMemo,
    type LocationScreen,
    untrack,
    useAction,
    useClient,
    useEnvironment,
    useLocationState,
    useSetting,
} from "@destack/view";
import type { Widget } from "@destack/view/declare";
import { screenArrangements } from "@destack/view/setting";

/** The size of an area without one drawn: room for a list. */
const DRAFT: ScreenSize = { columns: 6, rows: 6 };

/** A screen of a space, as the space stores it. */
export type ScreenRow = FindResult<typeof screen, typeof screen>;

/** A screen on a page, and how a person arranges it. */
export interface ScreenArrangement {
    /** The screen with the person's changes. */
    readonly shown: Accessor<Screen>;
    /** Whether the person changed the screen. */
    readonly isChanged: Accessor<boolean>;
    /** Whether the person may change the screen. */
    readonly isEditable: Accessor<boolean>;
    /** Whether the screen has no widget, which the person edits without a start. */
    readonly isEmpty: Accessor<boolean>;
    /** Whether the person edits the screen now. */
    readonly isEditing: Accessor<boolean>;
    /** The ids of the selected widgets. */
    readonly selected: Accessor<readonly string[]>;
    /** The area the person picks a widget for, with the one they point at, undefined for none. */
    readonly draft: Accessor<LocationScreen["draft"]>;
    /** Pick a widget for an area, by default one with room for a list. */
    readonly draw: (area?: ScreenArea) => void;
    /** Show a widget in the area, or the empty area without one. */
    readonly preview: (widget: Omit<ScreenWidget, "place"> | undefined) => void;
    /** Start to edit the screen, or select other widgets, without an area to fill. */
    readonly select: (widgets: readonly string[]) => void;
    /** Stop editing the screen. */
    readonly finish: () => void;
    /** Add a widget at a place, by default where there is room, and select the widget. */
    readonly add: (entry: Omit<ScreenWidget, "place">, place?: ScreenPlace) => void;
    /** Set the places of the widgets, settled once the screen shows them. */
    readonly arrange: (places: ReadonlyMap<string, ScreenPlace>) => Promise<unknown>;
    /** Move widgets together by one step. */
    readonly move: (ids: readonly string[], step: ScreenStep) => void;
    /** Set widgets on a card or on the page itself. */
    readonly ground: (ids: readonly string[], ground: ScreenGround) => void;
    /** Give a widget another area. */
    readonly resize: (id: string, area: ScreenArea) => void;
    /** Change the properties of widgets together. */
    readonly configure: (
        ids: readonly string[],
        change: (properties: ScreenWidget["properties"]) => ScreenWidget["properties"],
    ) => void;
    /** Remove widgets. */
    readonly remove: (ids: readonly string[]) => void;
    /** Return to the screen of the code. */
    readonly reset: () => void;
}

/** Where a screen's changes go. */
interface ScreenSource extends Pick<
    ScreenArrangement,
    "shown" | "isChanged" | "isEditable" | "reset"
> {
    /** The name that the entry refers to the screen by. */
    readonly name: string;
    /** Store the next screen. */
    readonly save: (next: Screen) => Submission<unknown>;
}

/** Follow how the person arranged a screen of an app. */
export function useScreenArrangement(declared: Screen): ScreenArrangement {
    // show the person's arrangement, else the declared one
    const [arranged, setArranged] = useSetting(screenArrangements);
    const own = () => arranged()[declared.name];

    return useArrangement({
        name: declared.name,
        shown: createMemo(() => own() ?? declared),
        isChanged: () => own() !== undefined,
        isEditable: () => true,
        save: (next) => setArranged({ ...arranged(), [declared.name]: next }),
        reset: () => {
            // drop the person's arrangement
            const others = Object.entries(arranged()).filter(([name]) => name !== declared.name);
            void setArranged(Object.fromEntries(others));
        },
    });
}

/** Follow a screen of the space, which everyone with access to the space shares. */
export function useSpaceScreen(row: Accessor<ScreenRow>): ScreenArrangement {
    // edit only with the permission to change the screen
    const updating = useAction(() => ({
        action: screen.action("update"),
        given: { [screen.name]: screen.reference(row().scope, row().id) },
        isFollowed: false,
    }));
    const isEditable = createDeferred(() => updating.isPermitted() === true, {
        loadingValue: false,
    });

    // store the changed widgets in the space
    const client = useClient({ screen });

    return useArrangement({
        name: untrack(row).id,
        shown: () => ({ ...row(), name: row().id }),
        isChanged: () => false,
        isEditable,
        save: (next) =>
            client.screen.update({
                id: untrack(row).id,
                widgets: MergePatch.diff(ScreenWidgets, untrack(row).widgets, next.widgets),
            }),
        reset: () => undefined,
    });
}

/** Read and change the arrangement of a source. */
function useArrangement({ name, save, reset, ...source }: ScreenSource): ScreenArrangement {
    // read the screen, and the source of new ids
    const { shown } = source;
    const isEmpty = () => Object.keys(shown().widgets).length === 0;
    const environment = useEnvironment();

    // read what the person sets up from the entry, which the inspector reads too
    const { state, change } = useLocationState();
    const editing = () => {
        const { screen: arranged } = state();

        return arranged?.name === name ? arranged : undefined;
    };
    const select = (widgets: readonly string[]) =>
        change({ screen: { name, selected: [...widgets] } });

    return {
        ...source,
        isEmpty,
        isEditing: () => source.isEditable() && (isEmpty() || editing() !== undefined),
        selected: () => editing()?.selected ?? [],
        draft: () => editing()?.draft,
        draw: (area) => {
            const areas = Screen.list(shown()).map(({ place, size }) => ({ ...place, ...size }));
            const free = () => ({
                ...ScreenArea.place(areas, DRAFT),
                ...DRAFT,
            });
            change({ screen: { name, selected: [], draft: { area: area ?? free() } } });
        },
        preview: (widget) => {
            // leave a screen without an area alone
            const draft = editing()?.draft;
            if (draft !== undefined) {
                const next = { area: draft.area, ...(widget === undefined ? {} : { widget }) };
                change({ screen: { name, selected: [], draft: next } });
            }
        },
        select,
        finish: () => change({ screen: null }),
        add: (entry, place) => {
            const id = Uuid.v7(environment);
            void save(Screen.add(shown(), id, entry, place));
            select([id]);
        },
        arrange: (places) => save(Screen.arrange(shown(), places)).predicted,
        move: (ids, step) => void save(Screen.move(shown(), ids, step)),
        ground: (ids, ground) => void save(Screen.ground(shown(), ids, ground)),
        resize: (id, area) => void save(Screen.resize(shown(), id, area)),
        configure: (ids, update) => {
            // change each widget that the screen still shows, then save once
            const next = ids.reduce((current, id) => {
                const entry = current.widgets[id];

                return entry === undefined
                    ? current
                    : Screen.configure(current, id, update(entry.properties));
            }, shown());
            void save(next);
        },
        remove: (ids) => {
            void save(Screen.remove(shown(), ids));
            select([]);
        },
        reset: () => {
            reset();
            select([]);
        },
    };
}

/** Find the widget that an entry of a screen shows, undefined for one that is not declared. */
export function findWidget(
    widgets: readonly Widget[],
    { widget }: Pick<ScreenWidget, "widget">,
): Widget | undefined {
    const key = DeclarationReference.key(widget);

    return widgets.find((each) => DeclarationReference.key(DeclarationReference.of(each)) === key);
}
