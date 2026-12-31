import { t } from "@destack/locale";
import type { Action, ObjectType } from "@destack/object";
import { present } from "@destack/schema";
import { ObjectReference } from "@destack/sync";
import {
    createEffect,
    createMemo,
    createSignal,
    type JSX,
    onCleanup,
    palette,
    useActions,
    useLocale,
    useSearch,
    useContext,
} from "@destack/view";
import type { PaletteUse } from "@destack/view/setting";
import {
    clearSelection,
    moveItems,
    nextItem,
    openMenu,
    previousItem,
    selectAll,
    toggleSelection,
} from "./action.ts";
import { useCommandCopy } from "../copy-button/index.ts";
import { ChoiceIcon } from "../choice-icon/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectNavigationContext } from "../object-chip/index.ts";
import type { PaletteAction, PaletteGroup, PaletteItem, PalettePage } from "../palette/index.ts";
import { CommandPalette } from "../palette/index.ts";

/** The list of no entries, the same each time. */
const NONE: readonly PaletteItem[] = [];

/** The most objects it finds, as many as a person reads. */
const FOUND = 20;

/** The actions that step through a list, which people run by their keys. */
const STEPS: ReadonlySet<Action> = new Set<Action>([
    nextItem,
    previousItem,
    toggleSelection,
    selectAll,
    clearSelection,
    moveItems,
]);

/** The properties of a palette of actions. */
export interface ActionPaletteProperties {
    /** The entries' uses, which rank them, the most frecent first. */
    readonly uses: readonly PaletteUse[];
    /** Handle a use of an entry, with the uses to keep. */
    readonly onUsesChange: (uses: readonly PaletteUse[]) => void;
    /** The title of the root page, such as the app's name. */
    readonly title: string;
    /** The objects it finds, live and as the person may see them, none by default. */
    readonly objects?: {
        /** Their types. */
        readonly types: readonly ObjectType[];
        /** Whether a text that finds nothing is corrected, as it is by default. */
        readonly typos?: "correct" | "keep";
    };
    /** The groups after the actions, such as what a person opens. */
    readonly groups?: readonly PaletteGroup[];
}

/** An action the palette lists, with what it runs on where the person is. */
interface Entry {
    /** The action. */
    readonly action: Action;
    /** What it runs on, such as a tab, absent where nothing says so. */
    readonly target: string | undefined;
}

/** Where a person opened the palette, and what runs there. */
interface PaletteOrigin {
    /** The element with the focus, null for the page. */
    readonly element: Element | null;
    /** The actions that run there, before the palette covers the page. */
    readonly actions: Promise<readonly Action[]>;
}

/** Render the palette of what a person can do where they are, which its action opens. */
export function ActionPalette(properties: ActionPaletteProperties): JSX.Element {
    // open over where the person is
    const actions = useActions();
    const locale = useLocale();
    const navigation = useContext(ObjectNavigationContext);
    const [origin, setOrigin] = createSignal<PaletteOrigin | null>(null, { ownedWrite: true });
    const place = () => origin()?.element ?? null;
    const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
    const [entries, setEntries] = createSignal<readonly Entry[]>([], { ownedWrite: true });
    onCleanup(
        actions.handle(palette, {
            run: ({ element }) => {
                // read what runs there before the palette covers it
                setOrigin({ element, actions: actions.at(element) });
                setOpen(true);
            },
        }),
    );
    createEffect(
        () => ({ opened: origin(), localization: locale() }),
        ({ opened, localization }) => {
            // title what each runs on
            opened?.actions
                .then((running) =>
                    Promise.all(
                        running.map(async (action) => ({
                            action,
                            target: await actions.targetTitle(action, opened.element, localization),
                        })),
                    ),
                )
                .then(setEntries, reportError);
        },
    );

    // list each action, running it where the person was
    const itemOf = ({ action, target }: Entry): PaletteItem => {
        // show its keys, and what it runs on, else its category
        const { icon } = action;
        const shortcut = actions.shortcut(action);
        const title = locale().render(action.title);
        const subtitle =
            target ??
            (action.category === undefined ? undefined : locale().render(action.category));

        return {
            id: `${action.package.id}/${action.name}`,
            title,
            ...(icon === undefined ? {} : { icon: () => <Icon icon={icon} /> }),
            ...(subtitle === undefined ? {} : { subtitle }),
            ...(shortcut === undefined ? {} : { shortcut }),
            actions: [
                { id: "run", title, run: () => actions.start(action, place()) },
                ...(action.call === undefined ? [] : [commandOf(action)]),
            ],
        };
    };

    // copy the command that runs an action where the person was
    const copy = useCommandCopy();
    const commandOf = (action: Action): PaletteAction => ({
        id: "command",
        title: locale().render(t.context("action")`Copy command`),
        icon: "terminal",
        run: () => copy(actions.command(action, place(), {}, locale())),
    });

    // skip the actions that open the palette or a menu, and sort list steps last
    const items = (): readonly PaletteItem[] =>
        entries()
            .filter(({ action }) => action !== palette && action !== openMenu)
            .toSorted((one, two) => Number(STEPS.has(one.action)) - Number(STEPS.has(two.action)))
            .map((each) => itemOf(each));

    // find the objects while a person types, each opened where it is picked
    const [text, setText] = createSignal("", { ownedWrite: true });
    const found = useSearch(
        () =>
            isOpen() && properties.objects !== undefined && text().trim() !== ""
                ? text()
                : undefined,
        {
            get types() {
                return properties.objects?.types ?? [];
            },
            limit: FOUND,
            get typos() {
                return properties.objects?.typos ?? "correct";
            },
        },
    );
    const objects = createMemo((): readonly PaletteItem[] => {
        // keep one empty list while nothing is found, so the palette ranks nothing anew
        const choices = found.choices() ?? [];
        if (choices.length === 0) {
            return NONE;
        }

        return choices.map((choice) => ({
            id: JSON.stringify(choice.value),
            title: choice.title,
            ...(choice.excerpt === undefined ? {} : { excerpt: choice.excerpt }),
            icon: () => <ChoiceIcon choice={choice} />,
            actions: [
                {
                    id: "open",
                    title: locale().render(t.context("title")`Open`),
                    run: () =>
                        present(navigation, "the frame's object navigation").open(
                            ObjectReference.parse(choice.value),
                            "here",
                        ),
                },
            ],
        }));
    });

    // keep one page, its groups changing with the owner's, so a title alone ranks nothing anew
    const shared: readonly PaletteGroup[] = [
        {
            id: "actions",
            get title() {
                return locale().render(t.context("title")`Actions`);
            },
            items,
            status: () => "complete",
        },
        {
            id: "objects",
            get title() {
                return found.title() ?? locale().render(t.context("title")`Results`);
            },
            items: objects,
            text: found.text,
            ranking: "owner",
            status: found.status,
        },
    ];
    const groups = createMemo(() => [...shared, ...(properties.groups ?? [])]);
    const root: PalettePage = {
        id: "root",
        icon: "command",
        get title() {
            return properties.title;
        },
        get groups() {
            return groups();
        },
    };

    return (
        <CommandPalette
            uses={properties.uses}
            onUsesChange={(uses) => properties.onUsesChange(uses)}
            open={isOpen()}
            onOpenChange={(next) => void setOpen(next)}
            search={text()}
            onSearchChange={(typed) => void setText(typed)}
            root={root}
        />
    );
}
