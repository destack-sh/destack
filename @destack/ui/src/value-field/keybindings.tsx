import { Search } from "@destack/db";
import { argument, type Localization, Message, t } from "@destack/locale";
import {
    ACTION_KIND,
    type ActionDescription,
    Choice,
    Keybinding,
    type KeybindingKey,
    Keybindings,
} from "@destack/object";
import { ObjectTypeReference } from "@destack/sync";
import type { ObjectStoreDescription } from "@destack/object/client";
import { DeclarationReference } from "@destack/package/declare";
import type { JsonObject } from "@destack/schema";
import * as style from "@destack/style";
import { color, size, space, swatch } from "@destack/theme/tokens.stylex";
import {
    createMemo,
    createSignal,
    For,
    type JSX,
    Show,
    useActions,
    useObjectStoreDescription,
    useLocale,
} from "@destack/view";
import { Button } from "../button/index.ts";
import { Highlight } from "../highlight/index.ts";
import { Icon } from "../icon/index.ts";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../table/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { visuallyHiddenStyle } from "../visually-hidden/index.ts";
import { SearchField } from "../search-field/index.ts";
import { ShortcutRecorder } from "./shortcut.tsx";
import type { ValueInputProperties } from "./value-field.tsx";

/** The columns of a keybinding's row: its action, its keys and its reset. */
const COLUMNS = 3;

/** The narrowest search beside the buttons, room for its placeholder in every language. */
const SEARCH_WIDTH = "14rem";

/** The styles of the keybindings' input. */
const styles = style.create({
    keybindings: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
        width: "100%",
    },
    // move the buttons below the search when they do not fit beside it
    toolbar: {
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: space[2],
    },
    search: {
        flexGrow: 1,
        flexBasis: SEARCH_WIDTH,
    },
    // let the action fill the free width, and truncate it
    action: {
        width: "100%",
        maxWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    // align the keys with their header past the recorder's padding
    keys: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    shared: {
        color: swatch.warningText,
    },
    // space each place from the rows above
    place: {
        paddingBlockStart: { default: space[6], ":is(tbody:first-of-type > tr > *)": space[2] },
    },
    reset: {
        width: size[2],
        paddingInline: 0,
    },
    note: {
        color: color.mutedForeground,
    },
});

/** A keybinding of an action, or an action without keybindings. */
class KeybindingRow {
    /** The key of the person's combination. */
    readonly key: KeybindingKey;
    /** The action. */
    readonly action: ActionDescription;
    /** The input values it runs the action with. */
    readonly input: JsonObject;
    /** The declared keybinding, or undefined. */
    readonly binding: Keybinding | undefined;
    /** The title of the package whose action it is, undefined for one that works everywhere. */
    readonly packageTitle: Message | undefined;

    /** Take a row's key, action, input values, declared keybinding and package title. */
    constructor(
        key: KeybindingKey,
        action: ActionDescription,
        input: JsonObject,
        binding: Keybinding | undefined,
        packageTitle: Message | undefined,
    ) {
        // set its key, action, input values, binding and package title
        this.key = key;
        this.action = action;
        this.input = input;
        this.binding = binding;
        this.packageTitle = packageTitle;
    }

    /** List a row per declared keybinding, and one per action without keybindings. */
    static async list(served: ObjectStoreDescription): Promise<KeybindingRow[]> {
        // read the actions and title of each build
        const declared = await Promise.all(
            served.packages.map(async (each) => {
                // title a package with a view
                const declaration = await served.package(each);
                const hasView = declaration !== undefined && declaration.views.length > 0;
                const actions = await served.declarations(each, ACTION_KIND);

                return actions.map(({ description: action }) => ({
                    action,
                    packageTitle: hasView ? declaration.title : undefined,
                }));
            }),
        );

        return declared.flat().flatMap(({ action, packageTitle }): KeybindingRow[] => {
            // key each binding by the action and its input values
            const reference = DeclarationReference.key(DeclarationReference.of(action));
            const bindings = action.keybindings ?? [];

            return bindings.length === 0
                ? [
                      new KeybindingRow(
                          Keybinding.key(reference, {}),
                          action,
                          {},
                          undefined,
                          packageTitle,
                      ),
                  ]
                : bindings.map(
                      (binding) =>
                          new KeybindingRow(
                              Keybinding.key(reference, binding.input),
                              action,
                              binding.input,
                              binding,
                              packageTitle,
                          ),
                  );
        });
    }

    /** Report whether both actions can run at one place. */
    meets(other: KeybindingRow): boolean {
        // tell apart two packages, and the objects of two types
        const isOtherPackage =
            this.packageTitle !== undefined &&
            other.packageTitle !== undefined &&
            this.action.package.id !== other.action.package.id;
        const [target, otherTarget] = [this.action.call, other.action.call];
        const isOtherType =
            target?.target !== undefined &&
            otherTarget?.target !== undefined &&
            ObjectTypeReference.key(target) !== ObjectTypeReference.key(otherTarget);

        return !isOtherPackage && !isOtherType;
    }

    /** List the texts a search finds the row by. */
    texts(): (Message | string)[] {
        return [
            this.action.title,
            ...(this.action.inputs ?? []).flatMap(
                (each) =>
                    each.choices?.find((one) => one.value === this.input[each.name])?.title ?? [],
            ),
        ];
    }

    /** Write the action's sentence with the row's input values, or its title. */
    title(locale: Localization): string {
        // take the title without a sentence
        const { summary } = this.action;
        if (summary === undefined) {
            return locale.render(this.action.title);
        }

        // write each choice of the row
        // NOTE #Cleanup: ActionRegistry.sentence writes the same for a live action and its element
        const written = (this.action.inputs ?? []).flatMap((each) => {
            // find the choice of the row's value
            const choice = each.choices?.find((one) => one.value === this.input[each.name]);
            const title = choice && Choice.of(choice, locale).title;

            // write the choice itself where the sentence varies with it
            const isVaried = Message.selects(summary, each.name);
            const value = isVaried ? choice?.value : title;

            return value === undefined ? [] : [[each.name, value] as const];
        });

        return written.length === 0
            ? locale.render(this.action.title)
            : locale.render(summary, Object.fromEntries(written));
    }
}

/** A row as the person sees it: its title, place and keys. */
class KeybindingView {
    /** The row. */
    readonly row: KeybindingRow;
    /** The action's sentence with the row's input values. */
    readonly title: string;
    /** Where it works: the package, else the action's category, or Other. */
    readonly place: string;
    /** The keys that run it: the person's, or the first declared, or null. */
    readonly keys: string | null;
    /** Whether the person changed the keys. */
    readonly isChanged: boolean;

    /** Take a row with its title, place and keys, and whether the person changed them. */
    constructor(
        row: KeybindingRow,
        title: string,
        place: string,
        keys: string | null,
        isChanged: boolean,
    ) {
        // set its row, title, place and keys
        this.row = row;
        this.title = title;
        this.place = place;
        this.keys = keys;
        this.isChanged = isChanged;
    }

    /** Report whether a search matches the row's title or place. */
    isFound(search: Search): boolean {
        return search.isEmpty || search.score([this.title, this.place]) !== undefined;
    }
}

/** Render a person's keybindings as a table to search, record and reset. */
export function KeybindingsInput(properties: ValueInputProperties): JSX.Element {
    // list the rows of every declared action
    const locale = useLocale();
    const actions = useActions();
    const description = useObjectStoreDescription();
    const rows = createMemo(async () => await KeybindingRow.list(description()));

    // read the person's combinations
    const overrides = (): Keybindings =>
        properties.value === undefined || properties.value === null
            ? {}
            : Keybindings.parse(properties.value);

    // read each row on this keyboard
    const views = createMemo((): KeybindingView[] =>
        rows().map((row) => {
            const own = overrides()[row.key];
            const defaults =
                row.binding === undefined ? [] : Keybinding.on(row.binding, actions.keyboard());

            return new KeybindingView(
                row,
                row.title(locale()),
                locale().render(
                    row.packageTitle ?? row.action.category ?? t.context("title")`Other`,
                ),
                own === undefined ? (defaults[0] ?? null) : own,
                own !== undefined,
            );
        }),
    );

    // find the rows that share the keys of each row
    const sharing = createMemo(() =>
        Map.groupBy(
            views().filter(({ keys }) => keys !== null),
            ({ keys }) => keys,
        ),
    );
    const othersOf = (view: KeybindingView): KeybindingView[] =>
        (sharing().get(view.keys) ?? []).filter(
            (other) =>
                other !== view && (view.isChanged || other.isChanged) && view.row.meets(other.row),
        );

    // narrow the rows by the page search, the words and the keys
    const [words, setWords] = createSignal("");
    const [sought, setSought] = createSignal<string | null>(null);
    const searches = createMemo((): Search[] => {
        const page = properties.search ?? Search.of("");
        const isNarrowing = views().some((view) => !page.isEmpty && view.isFound(page));

        return isNarrowing ? [page, Search.of(words())] : [Search.of(words())];
    });
    const groups = createMemo(() => {
        // filter the rows by search and keys
        //  those without keys only for a search
        const isSearching = searches().some((search) => !search.isEmpty);
        const found = views().filter(
            (view) =>
                (isSearching || view.keys !== null || view.isChanged) &&
                searches().every((search) => view.isFound(search)) &&
                (sought() === null || view.keys === sought()),
        );

        // group them by place, those of no place last
        const other = locale().render(t.context("title")`Other`);
        const grouped = [...Map.groupBy(found, ({ place }) => place)];

        return grouped.toSorted(([one], [two]) => Number(one === other) - Number(two === other));
    });

    // set a combination, unbind it with null, or reset it with undefined
    const change = (row: KeybindingRow, keys: string | null | undefined): void => {
        const { [row.key]: _old, ...rest } = overrides();
        properties.onValueChange(keys === undefined ? rest : { ...rest, [row.key]: keys });
    };

    return (
        <div {...style.attrs(styles.keybindings)}>
            {/* Filters, and the restore of every default */}
            <div {...style.attrs(styles.toolbar)}>
                <SearchField
                    aria-label={locale().render(t.context("label")`Search actions`)}
                    placeholder={locale().render(t.context("label")`Search actions`)}
                    value={words()}
                    onValueChange={(next) => void setWords(next)}
                    xstyle={styles.search}
                />
                <ShortcutRecorder
                    value={sought()}
                    onValueChange={(keys) => void setSought(keys)}
                    isRemovable
                    placeholder={locale().render(t.context("label")`Find by keys`)}
                    variant="outline"
                    size="default"
                    aria-label={locale().render(t.context("label")`Find by keys`)}
                    disabled={false}
                />
                <Button
                    variant="outline"
                    disabled={properties.disabled === true || Object.keys(overrides()).length === 0}
                    onClick={() => properties.onValueChange({})}
                >
                    {locale().render(t.context("action")`Restore defaults`)}
                </Button>
            </div>

            {/* Keybindings, one row each */}
            <Show
                when={groups().length > 0}
                fallback={
                    <span {...style.attrs(styles.note)}>
                        {locale().render(t.context("title")`No results`)}
                    </span>
                }
            >
                <Table aria-label={properties["aria-label"]}>
                    <TableHeader>
                        <TableRow>
                            <TableHead xstyle={styles.action}>
                                {locale().render(t.context("label")`Action`)}
                            </TableHead>
                            <TableHead>{locale().render(t.context("label")`Keys`)}</TableHead>
                            <TableHead xstyle={styles.reset}>
                                <span {...style.attrs(visuallyHiddenStyle())}>
                                    {locale().render(t.context("action")`Reset`)}
                                </span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <For each={groups()}>
                        {([place, found]) => (
                            <TableBody>
                                {/* Place */}
                                <TableRow>
                                    <TableHead
                                        scope="rowgroup"
                                        colspan={COLUMNS}
                                        xstyle={styles.place}
                                    >
                                        <Highlight
                                            text={place}
                                            search={searches()[0] ?? Search.of("")}
                                        />
                                    </TableHead>
                                </TableRow>

                                {/* Keybindings */}
                                <For each={found}>
                                    {(view) => (
                                        <KeybindingRowView
                                            view={view}
                                            search={searches()[0] ?? Search.of("")}
                                            others={othersOf(view)}
                                            disabled={properties.disabled === true}
                                            onChange={(keys) => change(view.row, keys)}
                                            onSeek={(keys) => void setSought(keys)}
                                        />
                                    )}
                                </For>
                            </TableBody>
                        )}
                    </For>
                </Table>
            </Show>
        </div>
    );
}

/** Render a keybinding row, and mark keys that other rows share. */
function KeybindingRowView(properties: {
    /** The row as the person sees it. */
    readonly view: KeybindingView;
    /** The search to highlight in its title. */
    readonly search: Search;
    /** The other rows with the same keys. */
    readonly others: readonly KeybindingView[];
    /** Whether it takes no input. */
    readonly disabled: boolean;
    /** Handle new keys, null to unbind, undefined to reset. */
    readonly onChange: (keys: string | null | undefined) => void;
    /** Find the rows with some keys. */
    readonly onSeek: (keys: string) => void;
}): JSX.Element {
    const locale = useLocale();

    return (
        <TableRow>
            {/* Action */}
            <TableCell xstyle={styles.action}>
                <Highlight text={properties.view.title} search={properties.search} />
            </TableCell>

            {/* Keys, marked where other actions have them too */}
            <TableCell>
                <div {...style.attrs(styles.keys)}>
                    <ShortcutRecorder
                        value={properties.view.keys}
                        onValueChange={properties.onChange}
                        isRemovable
                        placeholder={locale().render(t.context("label")`Add shortcut`)}
                        variant="ghost"
                        size="sm"
                        aria-label={properties.view.title}
                        disabled={properties.disabled}
                    />
                    <Show when={properties.others[0]}>
                        {(other) => {
                            const said = () =>
                                locale().render(
                                    t.context("label")`Same keys as ${argument("action")}`,
                                    { action: other().title },
                                );

                            return (
                                <Tooltip>
                                    <TooltipTrigger
                                        render={(
                                            attributes: JSX.HTMLAttributes<HTMLButtonElement>,
                                        ) => (
                                            <Button
                                                {...attributes}
                                                variant="ghost"
                                                size="sm"
                                                isIconOnly
                                                xstyle={styles.shared}
                                                aria-label={said()}
                                                onClick={() =>
                                                    properties.onSeek(other().keys ?? "")
                                                }
                                            >
                                                <Icon icon="triangle-exclamation-point" />
                                            </Button>
                                        )}
                                    />
                                    <TooltipContent>{said()}</TooltipContent>
                                </Tooltip>
                            );
                        }}
                    </Show>
                </div>
            </TableCell>

            {/* Reset, where the person changed the keys */}
            <TableCell xstyle={styles.reset}>
                <Show when={properties.view.isChanged}>
                    <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={locale().render(t.context("action")`Reset`)}
                        onClick={() => properties.onChange(undefined)}
                    >
                        <Icon icon="rotate-ccw" />
                    </Button>
                </Show>
            </TableCell>
        </TableRow>
    );
}

/** List the texts a search finds the rows by. */
export async function keybindingTexts(
    served: ObjectStoreDescription,
): Promise<readonly (Message | string)[]> {
    const rows = await KeybindingRow.list(served);

    return rows.flatMap((row) => row.texts());
}
