import { t } from "@destack/locale";
import { PlainDate } from "@destack/schema";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { radius, space, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppView } from "./frame";
import type { Email, Task } from "./object";
import { Face, ObjectRow, part, RowGroup, RowList } from "./part";

/** The views of your mail. */
const VIEWS: readonly AppView[] = [
    { name: "inbox", icon: "inbox", title: t.context("title")`Inbox` },
    { name: "archive", icon: "archive", title: t.context("title")`Archive` },
];

/** The hues of the senders you have no contact for. */
const HUES: readonly Hue[] = ["blue", "green", "orange", "pink", "cyan", "purple"];

/** Draw Mail: your inbox or your archive, today's emails first. */
export function Mail() {
    // read the emails of the view, today's apart
    const demo = useDemo();
    const locale = useLocale();
    const emails = () =>
        demo()
            .space.emails.all()
            .filter(({ isArchived }) => isArchived === (demo().view() === "archive"));
    const isToday = ({ day }: Email) => PlainDate.equals(day, demo().story.monday);

    // read the email open
    const opened = () => {
        const id = demo().opened();

        return id === undefined ? undefined : demo().space.emails.find(id);
    };

    // archive the email open, or make a task of it
    const archive = (email: Email) => {
        demo().space.emails.update(email.id, { isArchived: !email.isArchived });
        demo().close();
    };
    const plan = (email: Email) => {
        // fill the task
        const { space: store, story } = demo();
        const task: Task = {
            type: "task",
            id: `TASK-${String(store.tasks.all().length + 1)}`,
            title: email.title,
            state: "todo",
            assignee: "florian",
            due: story.date(4),
            description: "",
        };
        store.tasks.add(task, "first");
        store.link(task.id, email.id);
        store.log(task.id, "florian", locale().render(t`created this from an email`));
        demo().open(task);
    };

    return (
        <AppFrame
            types={["email"]}
            views={VIEWS}
            actions={
                <Show when={opened()}>
                    {(email) => (
                        <>
                            <Button
                                size="sm"
                                variant="ghost"
                                data-note="plan"
                                aria-label={locale().render(t.context("action")`Make a task`)}
                                onClick={() => plan(email())}
                            >
                                <Icon icon="square-check" />
                                <span {...style.attrs(styles.planned)}>
                                    {locale().render(t.context("action")`Make a task`)}
                                </span>
                            </Button>
                            <Button
                                isIconOnly
                                size="sm"
                                variant="ghost"
                                aria-label={locale().render(t.context("action")`Archive`)}
                                onClick={() => archive(email())}
                            >
                                <Icon icon="archive" />
                            </Button>
                        </>
                    )}
                </Show>
            }
        >
            <RowList>
                <Show when={emails().some(isToday)}>
                    <RowGroup>{locale().render(t.context("title")`Today`)}</RowGroup>
                </Show>
                <For each={emails().filter(isToday)} keyed={(email) => email.id}>
                    {(email) => <EmailRow email={email()} />}
                </For>
                <RowGroup>{locale().render(t.context("title")`Earlier`)}</RowGroup>
                <For each={emails().filter((email) => !isToday(email))} keyed={(email) => email.id}>
                    {(email) => <EmailRow email={email()} />}
                </For>
            </RowList>
        </AppFrame>
    );
}

/** Draw an email as a row: whether it is unread, its sender, subject, text and time. */
function EmailRow(properties: { readonly email: Email }) {
    // show the contact of the sender, else color the sender by the name
    const demo = useDemo();
    const locale = useLocale();
    const contact = () => {
        const { sender } = properties.email;
        const sum = Array.from(sender, (letter) => letter.charCodeAt(0)).reduce(
            (total, letter) => total + letter,
            0,
        );

        return (
            demo()
                .space.contacts.all()
                .find(({ title }) => title === sender) ?? {
                id: sender,
                title: sender,
                hue: HUES[sum % HUES.length] ?? "blue",
            }
        );
    };

    return (
        <ObjectRow object={properties.email}>
            <span {...style.attrs(styles.mark, properties.email.isUnread && styles.unread)} />
            <Face contact={contact()} />
            <span {...style.attrs(styles.text)}>
                <span {...style.attrs(part.line, properties.email.isUnread && styles.strong)}>
                    {properties.email.title}
                </span>
                <Show
                    when={properties.email.summary}
                    fallback={
                        <span {...style.attrs(text.xs, part.line, part.quiet)}>
                            {properties.email.sender} · {properties.email.body}
                        </span>
                    }
                >
                    {(summary) => <Summary>{summary()}</Summary>}
                </Show>
            </span>
            <span {...style.attrs(text.xs, part.quiet, part.fixed)}>
                {properties.email.time === ""
                    ? locale().plainDate(properties.email.day, { month: "short", day: "numeric" })
                    : properties.email.time}
            </span>
        </ObjectRow>
    );
}

/** Draw the summary of an email, on a tint that sets it off from the text. */
export function Summary(properties: { readonly children: string }) {
    return (
        <span
            data-note="summary"
            {...style.attrs(text.xs, styles.summary(swatches.blue.tint, swatches.blue.tintText))}
        >
            <Icon icon="text-quote" size={12} />
            <span {...style.attrs(part.line)}>{properties.children}</span>
        </span>
    );
}

/** The styles of an email's row and its summary. */
const styles = style.create({
    planned: { display: { default: "inline", [media.maxMd]: "none" } },
    mark: {
        blockSize: "0.375rem",
        borderRadius: radius.full,
        flexShrink: 0,
        inlineSize: "0.375rem",
    },
    unread: { backgroundColor: swatch.accentSolid },
    strong: { fontWeight: weight.semibold },
    summary: (backgroundColor: string, ink: string) => ({
        alignItems: "center",
        backgroundColor,
        borderRadius: radius[2],
        color: ink,
        display: "flex",
        gap: space[1],
        justifySelf: "start",
        marginBlockStart: 2,
        maxInlineSize: "100%",
        paddingBlock: 2,
        paddingInline: space[2],
    }),
    text: {
        display: "grid",
        flexGrow: 1,
        gridTemplateColumns: "minmax(0, 1fr)",
        minWidth: 0,
        paddingBlock: space[2],
    },
});
