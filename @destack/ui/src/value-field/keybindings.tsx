import { Search } from "@destack/db";
import { argument, type Localization, type Message, t } from "@destack/locale";
import {
    ACTION_KIND,
    type ActionDescription,
    Choice,
    Keybinding,
    type KeybindingKey,
    Keybindings,
} from "@destack/object";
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
    useDescription,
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

/** The styles of the keybindings' input. */
const styles = style.create({
    keybindings: {
        display: "flex",
        flexDirection: "column",
        gap: space[6],
        width: "100%",
    },
    toolbar: {
        display: "flex",
        alignItems: "center",
        gap: space[2],
    },
    search: {
        flexGrow: 1,
    },
    // let the action take the room the other columns leave, cut short where it runs out
    action: {
        width: "100%",
        maxWidth: 0,
        overflow: "hidden",
        textOverflow: "ellipsis",
    },
    // start the keys under their header, past the padding of the recorder's ghost button
    keys: {
        display: "flex",
        alignItems: "center",
        gap: space[1],
        marginInlineStart: `calc(-1 * ${space[2]})`,
    },
    shared: {
        color: swatch.warningText,
    },
    // set each category apart from the rows above it, the first one close under the header
    category: {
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

/** A keybinding of an action, or the keys an action without any may take. */
class KeybindingRow {
    /** The name the person's combination for it is stored under. */
    readonly key: KeybindingKey;
    /** The action. */
    readonly action: ActionDescription;
    /** The input values it runs the action with, empty for none. */
    readonly input: JsonObject;
    /** The keybinding the action declares, none for an action without keys. */
    readonly binding: Keybinding | undefined;

    /** Take a row's key, action, input values and declared keybinding. */
    constructor(
        key: KeybindingKey,
        action: ActionDescription,
        input: JsonObject,
        binding: Keybinding | undefined,
    ) {
        // set its key, action, input values and binding
        this.key = key;
        this.action = action;
        this.input = input;
        this.binding = binding;
    }

    /** List every action the served packages declare, one row per keybinding or one without. */
    static async list(served: ObjectStoreDescription): Promise<KeybindingRow[]> {
        const declared = await Promise.all(
            served.packages.map((each) => served.declarations(each, ACTION_KIND)),
        );

        return declared.flat().flatMap(({ description: action }): KeybindingRow[] => {
            // key each binding by the action and its input values
            const reference = DeclarationReference.key(DeclarationReference.of(action));
            const bindings = action.keybindings ?? [];

            return bindings.length === 0
                ? [new KeybindingRow(Keybinding.key(reference, {}), action, {}, undefined)]
                : bindings.map(
                      (binding) =>
                          new KeybindingRow(
                              Keybinding.key(reference, binding.input),
                              action,
                              binding.input,
                              binding,
                          ),
                  );
        });
    }

    /** List the action's title and the row's chosen values, which a search finds it by. */
    texts(): (Message | string)[] {
        return [
            this.action.title,
            ...(this.action.inputs ?? []).flatMap(
                (each) =>
                    each.choices?.find((one) => one.value === this.input[each.name])?.title ?? [],
            ),
        ];
    }

    /** Write the action's sentence with the row's chosen input values, else its title. */
    title(locale: Localization): string {
        // NOTE #Cleanup: ActionRegistry.sentence writes the same for a live action and its element
        const written = (this.action.inputs ?? []).flatMap((each) => {
            const choice = each.choices?.find((one) => one.value === this.input[each.name]);
            const title = choice === undefined ? undefined : Choice.of(choice, locale).title;

            return title === undefined ? [] : [[each.name, title] as const];
        });

        return this.action.summary === undefined || written.length === 0
            ? locale.render(this.action.title)
            : locale.render(this.action.summary, Object.fromEntries(written));
    }
}

/** A row as the person sees it: its title, category and keys. */
class KeybindingView {
    /** The row. */
    readonly row: KeybindingRow;
    /** The action's sentence with the row's input values. */
    readonly title: string;
    /** The action's category, Other for none. */
    readonly category: string;
    /** The keys that run it: the person's, else the first declared, null for none. */
    readonly keys: string | null;

    /** Take a row with its title, category and keys. */
    constructor(row: KeybindingRow, title: string, category: string, keys: string | null) {
        // set its row, title, category and keys
        this.row = row;
        this.title = title;
        this.category = category;
        this.keys = keys;
    }

    /** Report whether a search finds the row by title or category, an empty search every row. */
    isFound(search: Search): boolean {
        return search.isEmpty || search.score([this.title, this.category]) !== undefined;
    }
}

/** Render the input of a person's keybindings: every action's keys, filtered, recorded or reset. */
export function KeybindingsInput(properties: ValueInputProperties): JSX.Element {
    // list every action the served packages declare, one row per keybinding or one without
    const locale = useLocale();
    const actions = useActions();
    const description = useDescription();
    const rows = createMemo(async () => await KeybindingRow.list(description()));

    // read the person's combinations, null for an unbound one
    const overrides = (): Keybindings =>
        properties.value === undefined || properties.value === null
            ? {}
            : Keybindings.parse(properties.value);

    // see each row with its sentence, category and keys on this keyboard
    const views = createMemo((): KeybindingView[] =>
        rows().map((row) => {
            const own = overrides()[row.key];
            const defaults =
                row.binding === undefined ? [] : Keybinding.on(row.binding, actions.keyboard());

            return new KeybindingView(
                row,
                row.title(locale),
                locale.render(row.action.category ?? t.context("title")`Other`),
                own === undefined ? (defaults[0] ?? null) : own,
            );
        }),
    );

    // find the rows that share each row's keys
    const sharing = createMemo(() =>
        Map.groupBy(
            views().filter(({ keys }) => keys !== null),
            ({ keys }) => keys,
        ),
    );
    const othersOf = (view: KeybindingView): KeybindingView[] =>
        (sharing().get(view.keys) ?? []).filter((other) => other !== view);

    // narrow the rows by the page's search where it finds some, by words, and by keys
    const [words, setWords] = createSignal("");
    const [sought, setSought] = createSignal<string | null>(null);
    const searches = createMemo((): Search[] => {
        const page = properties.search ?? Search.of("");
        const isNarrowing = views().some((view) => !page.isEmpty && view.isFound(page));

        return isNarrowing ? [page, Search.of(words())] : [Search.of(words())];
    });
    const groups = createMemo(() => {
        // filter the rows to those matching every search and the keys sought
        const found = views().filter(
            (view) =>
                searches().every((search) => view.isFound(search)) &&
                (sought() === null || view.keys === sought()),
        );

        // group them by category, those of no category last
        const other = locale.render(t.context("title")`Other`);
        const grouped = [...Map.groupBy(found, ({ category }) => category)];

        return grouped.toSorted(([one], [two]) => Number(one === other) - Number(two === other));
    });

    // set a combination, unbind it with null, or give it back to the default with undefined
    const change = (row: KeybindingRow, keys: string | null | undefined): void => {
        const { [row.key]: _old, ...rest } = overrides();
        properties.onValueChange(keys === undefined ? rest : { ...rest, [row.key]: keys });
    };

    return (
        <div {...style.attrs(styles.keybindings)}>
            {/* Filters, and the restore of every default */}
            <div {...style.attrs(styles.toolbar)}>
                <SearchField
                    aria-label={locale.render(t.context("label")`Search shortcuts`)}
                    placeholder={locale.render(t.context("label")`Search shortcuts`)}
                    value={words()}
                    onValueChange={(next) => void setWords(next)}
                    xstyle={styles.search}
                />
                <ShortcutRecorder
                    value={sought()}
                    onValueChange={(keys) => void setSought(keys)}
                    isRemovable
                    placeholder={locale.render(t.context("label")`Find by keys`)}
                    variant="outline"
                    size="default"
                    aria-label={locale.render(t.context("label")`Find by keys`)}
                    disabled={false}
                />
                <Button
                    variant="outline"
                    disabled={properties.disabled === true || Object.keys(overrides()).length === 0}
                    onClick={() => properties.onValueChange({})}
                >
                    {locale.render(t.context("action")`Restore defaults`)}
                </Button>
            </div>

            {/* Keybindings, one row each */}
            <Show
                when={groups().length > 0}
                fallback={
                    <span {...style.attrs(styles.note)}>
                        {locale.render(t.context("title")`No results.`)}
                    </span>
                }
            >
                <Table aria-label={properties["aria-label"]}>
                    <TableHeader>
                        <TableRow>
                            <TableHead xstyle={styles.action}>
                                {locale.render(t.context("label")`Action`)}
                            </TableHead>
                            <TableHead>{locale.render(t.context("label")`Keys`)}</TableHead>
                            <TableHead xstyle={styles.reset}>
                                <span {...style.attrs(visuallyHiddenStyle())}>
                                    {locale.render(t.context("action")`Reset`)}
                                </span>
                            </TableHead>
                        </TableRow>
                    </TableHeader>
                    <For each={groups()}>
                        {([category, found]) => (
                            <TableBody>
                                {/* Category */}
                                <TableRow>
                                    <TableHead
                                        scope="rowgroup"
                                        colspan={COLUMNS}
                                        xstyle={styles.category}
                                    >
                                        <Highlight
                                            text={category}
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
                                            isChanged={Object.hasOwn(overrides(), view.row.key)}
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

/** Render a keybinding's row: its action, then its keys marked where others share them. */
function KeybindingRowView(properties: {
    /** The row as the person sees it. */
    readonly view: KeybindingView;
    /** The search whose matches its title marks. */
    readonly search: Search;
    /** The other rows with the same keys. */
    readonly others: readonly KeybindingView[];
    /** Whether the person changed its keys. */
    readonly isChanged: boolean;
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
                        placeholder={locale.render(t.context("label")`Add shortcut`)}
                        variant="ghost"
                        size="sm"
                        aria-label={properties.view.title}
                        disabled={properties.disabled}
                    />
                    <Show when={properties.others[0]}>
                        {(other) => {
                            const said = () =>
                                locale.render(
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
                                                <Icon icon="triangle-alert" />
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
                <Show when={properties.isChanged}>
                    <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={locale.render(t.context("action")`Reset`)}
                        onClick={() => properties.onChange(undefined)}
                    >
                        <Icon icon="rotate-ccw" />
                    </Button>
                </Show>
            </TableCell>
        </TableRow>
    );
}

/** List every action's title and its keybindings' chosen values, which a search finds them by. */
export async function keybindingTexts(
    served: ObjectStoreDescription,
): Promise<readonly (Message | string)[]> {
    const rows = await KeybindingRow.list(served);

    return rows.flatMap((row) => row.texts());
}
