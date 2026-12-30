import { t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { space, weight } from "@destack/theme/tokens.stylex";
import { For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { ContactFace, ObjectChip, part, RowGroup, RowList } from "./part";

/** The revision of the first change shown, after the ones that moved your old apps in. */
const FIRST_REVISION = 412;

/** Draw every change in every app, newest first, each with who made it and its object. */
export function History() {
    // number the changes as they were made
    const demo = useDemo();
    const locale = useLocale();
    const changes = () =>
        demo()
            .space.changes.all()
            .map((change, index) => ({ ...change, revision: FIRST_REVISION + index }))
            .toReversed();

    return (
        <RowList>
            <section data-note="history">
                <RowGroup count={changes().length}>
                    {locale().render(t.context("title")`History`)}
                </RowGroup>
                <For each={changes()} keyed={({ id }) => id}>
                    {(change) => (
                        <div data-change={change().object} {...style.attrs(styles.change)}>
                            <ContactFace id={change().by} />
                            <span {...style.attrs(part.grow, part.line)}>
                                <b {...style.attrs(styles.author)}>
                                    {demo().space.contacts.find(change().by)?.title}
                                </b>{" "}
                                <span {...style.attrs(part.quiet)}>{change().text}</span>
                            </span>
                            <Show when={demo().space.find(change().object)}>
                                {(object) => <ObjectChip object={object()} />}
                            </Show>
                            <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                                {String(change().revision)}
                            </span>
                        </div>
                    )}
                </For>
            </section>
        </RowList>
    );
}

/** The styles of the history. */
const styles = style.create({
    change: {
        alignItems: "center",
        display: "flex",
        gap: space[3],
        minBlockSize: "2.25rem",
        paddingInline: space[2],
    },
    author: { fontWeight: weight.medium },
});
