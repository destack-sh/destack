import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, space, weight } from "@destack/theme/tokens.stylex";
import { createSignal, For, type JSX, onCleanup, useActions, useLocale } from "@destack/view";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "../dialog/index.ts";
import { KbdShortcut } from "../kbd/index.ts";
import { SearchField } from "../search-field/index.ts";
import { showShortcuts } from "./action.ts";

/** The styles of a dialog of shortcuts. */
const styles = style.create({
    list: {
        maxHeight: "60vh",
        overflow: "auto",
        overscrollBehavior: "contain",
    },
    heading: {
        margin: 0,
        marginBlockStart: space[4],
        marginBlockEnd: space[1],
        fontWeight: weight.semibold,
    },
    row: {
        display: "flex",
        alignItems: "center",
        justifyContent: "space-between",
        gap: space[4],
        paddingBlock: space[1],
    },
    note: {
        color: color.mutedForeground,
    },
});

/** An action's title, keys and category. */
interface ShortcutRow {
    /** The title. */
    readonly title: string;
    /** The keys. */
    readonly keys: string;
    /** The category's title. */
    readonly category: string;
}

/** Render the dialog of what the keys do where a person is, which a search narrows. */
export function ShortcutDialog(): JSX.Element {
    // open over where the person is
    const actions = useActions();
    const locale = useLocale();
    const [place, setPlace] = createSignal<Element | null>(null, { ownedWrite: true });
    const [isOpen, setOpen] = createSignal(false, { ownedWrite: true });
    const [words, setWords] = createSignal("", { ownedWrite: true });
    onCleanup(
        actions.handle(showShortcuts, {
            run: ({ element }) => {
                setPlace(element);
                setWords("");
                setOpen(true);
            },
        }),
    );

    // group the keys there whose title has the words by category
    const other = () => locale().render(t.context("title")`Other`);
    const groups = (): readonly (readonly [string, readonly ShortcutRow[]])[] => {
        // read the actions of the front frame, then the views' from the innermost
        const listed = isOpen()
            ? [
                  ...(actions.framed(place())?.actions() ?? []),
                  ...actions
                      .around(place())
                      .flatMap((view) =>
                          view
                              .actions(place())
                              .map((action) => view.paletteEntry(action, place(), locale())),
                      ),
              ]
            : [];
        const rows = listed.flatMap(({ keybindings, category }) =>
            keybindings.map(({ title, shortcut }) => ({
                title,
                keys: shortcut,
                category: category ?? other(),
            })),
        );

        // take each keys once, the innermost first
        const first = new Map(rows.toReversed().map((row) => [row.keys, row]));
        const sought = words().trim().toLowerCase();
        const found = rows.filter(
            (row) => first.get(row.keys) === row && row.title.toLowerCase().includes(sought),
        );

        // put those of no category last
        const grouped = [...Map.groupBy(found, ({ category }) => category)];

        return grouped.toSorted(
            ([one], [two]) => Number(one === other()) - Number(two === other()),
        );
    };

    return (
        <Dialog open={isOpen()} onOpenChange={(next) => void setOpen(next)}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{locale().render(showShortcuts.title)}</DialogTitle>
                </DialogHeader>
                <SearchField
                    aria-label={locale().render(t.context("label")`Search shortcuts`)}
                    placeholder={locale().render(t.context("label")`Search shortcuts`)}
                    value={words()}
                    onValueChange={(next) => void setWords(next)}
                />
                <div {...style.attrs(text.sm, styles.list)}>
                    <For
                        each={groups()}
                        fallback={
                            <span {...style.attrs(styles.note)}>
                                {locale().render(t.context("title")`No results`)}
                            </span>
                        }
                    >
                        {([category, rows]) => (
                            <section>
                                <h3 {...style.attrs(text.sm, styles.heading)}>{category}</h3>
                                <For each={rows}>
                                    {(row) => (
                                        <div {...style.attrs(styles.row)}>
                                            {row.title}
                                            <KbdShortcut keys={row.keys} />
                                        </div>
                                    )}
                                </For>
                            </section>
                        )}
                    </For>
                </div>
            </DialogContent>
        </Dialog>
    );
}
