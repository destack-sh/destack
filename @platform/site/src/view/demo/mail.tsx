import { argument, t } from "@destack/locale";
import * as style from "@destack/style";
import type { Hue } from "@destack/style";
import { media } from "@destack/style/media.stylex";
import { state } from "@destack/theme/state";
import { swatches } from "@destack/theme/swatch";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { Icon } from "@destack/ui/icon";
import { createSignal, For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { AppFrame, type AppSection, type AppView } from "./frame";
import type { Email, Letter } from "./object";
import { Face, ObjectRow, part, RowGroup, RowList, TopicTag } from "./part";
import { wallTimeOf } from "./story";
import { windows } from "./window.stylex";

/** The views of your mail. */
const VIEWS: readonly AppView[] = [
    { name: "inbox", icon: "inbox", title: t.context("title")`Inbox` },
    { name: "snoozed", icon: "alarm-clock", title: t.context("title")`Snoozed` },
    { name: "sent", icon: "send", title: t.context("title")`Sent` },
    { name: "archive", icon: "archive", title: t.context("title")`Archive` },
    { name: "all", icon: "layers", title: t.context("title")`All mail` },
];

/** The mailboxes connected. */
const SECTIONS: readonly AppSection[] = [
    {
        title: t.context("title")`Mailboxes`,
        views: [{ name: "mailbox", icon: "mail", hue: "blue", title: "destack.sh" }],
    },
];

/** The days the list calls the last ones. */
const RECENT_DAYS = 7;

/** The hues of the senders you have no contact for. */
const HUES: readonly Hue[] = ["blue", "green", "orange", "pink", "cyan", "purple"];

/** Who a message went to. */
const TO = t`to ${argument("person")}`;

/** Draw Mail: the threads of a mailbox by day, or the thread open. */
export function Mail() {
    // read the emails of the view
    const demo = useDemo();
    const locale = useLocale();
    const emails = () => {
        const view = demo().view() ?? "inbox";

        return demo()
            .space.emails.all()
            .filter(({ mailbox }) => view === "all" || view === "mailbox" || mailbox === view);
    };

    // group them by how long ago they came
    const between = (from: number, to: number) =>
        emails().filter(({ at }) => at >= from && at < to);
    const groups = () => {
        // read when today, yesterday and the last days began
        const { story } = demo();
        const midnight = (day: number) => story.at(day, wallTimeOf(0));
        const relative = new Intl.RelativeTimeFormat(locale().tag, { numeric: "auto" });
        const days = [
            [relative.format(0, "day"), between(midnight(0), Infinity)],
            [relative.format(-1, "day"), between(midnight(-1), midnight(0))],
            [
                locale().render(t`last ${String(RECENT_DAYS)} days`),
                between(midnight(-RECENT_DAYS), midnight(-1)),
            ],
            [
                locale().render(t.context("label")`earlier`),
                between(-Infinity, midnight(-RECENT_DAYS)),
            ],
        ] as const;

        // leave out the empty ones
        return days
            .filter(([, some]) => some.length > 0)
            .map(([title, some]) => ({ title, emails: some }));
    };

    // read the thread open
    const opened = () => {
        const id = demo().opened();

        return id === undefined ? undefined : demo().space.emails.find(id);
    };

    // archive the thread open, or make a task of it
    const archive = (email: Email) => {
        demo().space.emails.update(email.id, {
            mailbox: email.mailbox === "archive" ? "inbox" : "archive",
        });
        demo().close();
    };
    const plan = (email: Email) => {
        // add the task for Friday, in the project of the email
        const { space: store, story } = demo();
        const task = store.plan({
            title: email.title,
            due: story.date(4),
            ...(email.topic === null || email.topic === "releases" ? {} : { project: email.topic }),
        });

        // link and open it
        store.link(task.id, email.id);
        store.log(task.id, "florian", locale().render(t`created this from an email`), "created");
        demo().open(task);
    };

    return (
        <AppFrame
            types={["email"]}
            views={VIEWS}
            sections={SECTIONS}
            isPage
            create={{ label: t.context("action")`New email`, run: () => demo().create("email") }}
            {...(opened() === undefined
                ? {}
                : {
                      trail: [
                          <button
                              type="button"
                              onClick={() => demo().close()}
                              {...style.attrs(state.focus, styles.back)}
                          >
                              {locale().render(t.context("title")`Mail`)}
                          </button>,
                          <>{opened()?.title}</>,
                      ],
                  })}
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
                                <span {...style.attrs(part.wide)}>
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
            <Show
                when={opened()}
                fallback={
                    <RowList>
                        <For each={groups()} keyed={({ title }) => title}>
                            {(group) => (
                                <>
                                    <RowGroup>
                                        <span {...style.attrs(part.quiet, styles.day)}>
                                            {group().title}
                                        </span>
                                    </RowGroup>
                                    <For each={group().emails} keyed={({ id }) => id}>
                                        {(email) => <EmailRow email={email()} />}
                                    </For>
                                </>
                            )}
                        </For>
                    </RowList>
                }
            >
                {(email) => <Thread email={email()} />}
            </Show>
        </AppFrame>
    );
}

/** Draw a thread: its subject, its summary if any, then its messages, oldest first, and a reply. */
function Thread(properties: { readonly email: Email }) {
    return (
        <article {...style.attrs(styles.thread)}>
            <h2 {...style.attrs(text.title, styles.subject)}>{properties.email.title}</h2>
            <Show when={properties.email.summary}>
                {(summary) => <Summary>{summary()}</Summary>}
            </Show>
            <For each={properties.email.letters}>
                {(letter) => <Message email={properties.email} letter={letter} />}
            </For>
            <Reply email={properties.email} />
        </article>
    );
}

/** Draw a message of a thread: who wrote it to whom and when, then its text. */
function Message(properties: { readonly email: Email; readonly letter: Letter }) {
    // address it to the other one
    const demo = useDemo();
    const locale = useLocale();
    const receiver = () =>
        properties.letter.sender === "Florian" ? properties.email.sender : "Florian";

    return (
        <section {...style.attrs(text.sm, styles.message)}>
            <SenderFace sender={properties.letter.sender} />
            <div>
                {/* Sender and time */}
                <div {...style.attrs(styles.sender)}>
                    <b {...style.attrs(styles.strong)}>{properties.letter.sender}</b>
                    <span {...style.attrs(part.quiet)}>
                        {locale().render(TO, { person: receiver() })}
                    </span>
                    <span {...style.attrs(part.quiet, part.end)}>
                        {locale().date(properties.letter.at, {
                            weekday: "short",
                            hour: "numeric",
                            minute: "2-digit",
                            timeZone: demo().story.zone,
                        })}
                    </span>
                </div>

                {/* Text */}
                <p {...style.attrs(styles.letter)}>{properties.letter.text}</p>
            </div>
        </section>
    );
}

/** Draw a field to reply to a thread, open once you choose to. */
function Reply(properties: { readonly email: Email }) {
    // add what you wrote to the thread
    const demo = useDemo();
    const locale = useLocale();
    const [draft, setDraft] = createSignal<string | undefined>(undefined);
    const send = () => {
        // read what is written
        const written = draft()?.trim() ?? "";
        const { id, letters } = properties.email;
        const { now } = demo().story;

        // add it, then close the field
        if (written !== "") {
            demo().space.emails.update(id, {
                letters: [...letters, { sender: "Florian", at: now, text: written }],
                at: now,
            });
            setDraft(undefined);
        }
    };

    return (
        <Show
            when={draft() !== undefined}
            fallback={
                <Button
                    variant="outline"
                    data-note="reply"
                    xstyle={styles.reply}
                    onClick={() => setDraft("")}
                >
                    <Icon icon="reply" />
                    {locale().render(t.context("action")`Reply`)}
                </Button>
            }
        >
            <form
                onSubmit={(event) => {
                    event.preventDefault();
                    send();
                }}
                {...style.attrs(text.sm, styles.draft)}
            >
                <textarea
                    rows={3}
                    ref={(element: HTMLTextAreaElement) => {
                        queueMicrotask(() => element.focus({ preventScroll: true }));
                    }}
                    value={draft() ?? ""}
                    aria-label={locale().render(t.context("action")`Reply`)}
                    placeholder={locale().render(TO, { person: properties.email.sender })}
                    onInput={(event) => setDraft(event.currentTarget.value)}
                    {...style.attrs(text.sm, styles.field)}
                />
                <span {...style.attrs(styles.answers)}>
                    <Button size="sm" variant="ghost" onClick={() => setDraft(undefined)}>
                        {locale().render(t.context("action")`Discard`)}
                    </Button>
                    <Button type="submit" size="sm">
                        {locale().render(t.context("action")`Send`)}
                    </Button>
                </span>
            </form>
        </Show>
    );
}

/** Draw the face of a sender: your contact's, else the initial in a hue of the name's own. */
function SenderFace(properties: { readonly sender: string }) {
    const demo = useDemo();
    const contact = () => {
        const sum = Array.from(properties.sender, (letter) => letter.charCodeAt(0)).reduce(
            (total, letter) => total + letter,
            0,
        );

        return (
            demo()
                .space.contacts.all()
                .find(({ title }) => title === properties.sender) ?? {
                id: properties.sender,
                title: properties.sender,
                hue: HUES[sum % HUES.length] ?? "blue",
            }
        );
    };

    return <Face contact={contact()} />;
}

/** Draw a thread as a row: whether it is unread, its sender, subject, last words, tag and time. */
function EmailRow(properties: { readonly email: Email }) {
    // write the time of today's emails, the day of the others
    const demo = useDemo();
    const locale = useLocale();
    const time = () => {
        const { story } = demo();
        const isToday = properties.email.at >= story.at(0, wallTimeOf(0));

        return locale().date(properties.email.at, {
            timeZone: story.zone,
            ...(isToday
                ? { hour: "numeric", minute: "2-digit" }
                : { month: "short", day: "numeric" }),
        });
    };

    return (
        <ObjectRow object={properties.email}>
            <span {...style.attrs(styles.mark, properties.email.isUnread && styles.unread)} />
            <SenderFace sender={properties.email.sender} />
            <span {...style.attrs(styles.row)}>
                <span
                    {...style.attrs(
                        part.line,
                        styles.from,
                        properties.email.isUnread && styles.strong,
                    )}
                >
                    {properties.email.sender}
                </span>
                <span {...style.attrs(part.line, styles.title)}>{properties.email.title}</span>
                <span {...style.attrs(styles.preview)}>
                    <Show
                        when={properties.email.summary}
                        fallback={
                            <span {...style.attrs(part.line, part.quiet)}>
                                {properties.email.letters.at(-1)?.text}
                            </span>
                        }
                    >
                        {(summary) => <Summary>{summary()}</Summary>}
                    </Show>
                </span>
            </span>
            <Show when={properties.email.topic}>
                {(topic) => (
                    <span {...style.attrs(part.fixed, part.wide)}>
                        <TopicTag topic={topic()} />
                    </span>
                )}
            </Show>
            <span {...style.attrs(part.quiet, part.fixed, styles.time)}>{time()}</span>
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

/** The styles of the threads and their rows. */
const styles = style.create({
    back: {
        backgroundColor: "transparent",
        borderRadius: radius[2],
        borderWidth: 0,
        color: { default: "inherit", ":hover": { default: null, [media.hover]: "CanvasText" } },
        cursor: "pointer",
        font: "inherit",
        padding: 0,
    },
    // begin the day of a group with a capital, as every heading
    day: { display: "inline-block", "::first-letter": { textTransform: "uppercase" } },
    mark: {
        blockSize: "0.375rem",
        borderRadius: radius.full,
        flexShrink: 0,
        inlineSize: "0.375rem",
    },
    unread: { backgroundColor: swatch.blueSolid },
    strong: { fontWeight: weight.semibold },
    // stand in a line with the sender in a column, stacked in a narrow window
    row: {
        alignItems: { default: "center", [windows.narrow]: "stretch" },
        columnGap: space[2],
        display: "flex",
        flexDirection: { default: "row", [windows.narrow]: "column" },
        flexGrow: 1,
        minWidth: 0,
        paddingBlock: { default: space[1], [windows.narrow]: space[2] },
    },
    from: { flexBasis: { default: "4.5rem", [windows.narrow]: "auto" }, flexShrink: 0 },
    title: { flexShrink: 1 },
    preview: {
        display: "flex",
        flexBasis: { default: 0, [windows.narrow]: "auto" },
        flexGrow: 1,
        minWidth: 0,
    },
    time: { fontVariantNumeric: "tabular-nums", minInlineSize: "4rem", textAlign: "end" },
    thread: {
        display: "flex",
        flexDirection: "column",
        flexGrow: 1,
        gap: space[5],
        minHeight: 0,
        overflowY: "auto",
        paddingBlock: space[5],
        paddingInline: space[5],
    },
    subject: { margin: 0 },
    message: {
        columnGap: space[3],
        display: "grid",
        gridTemplateColumns: "auto minmax(0, 1fr)",
    },
    sender: { alignItems: "baseline", display: "flex", gap: space[2], minBlockSize: "1.5rem" },
    letter: {
        lineHeight: 1.55,
        margin: 0,
        marginBlockStart: space[1],
        overflowWrap: "anywhere",
        whiteSpace: "pre-line",
    },
    reply: { alignSelf: "start", marginInlineStart: "2.25rem" },
    draft: {
        borderColor: color.border,
        borderRadius: radius[4],
        borderStyle: "solid",
        borderWidth: stroke.border,
        display: "grid",
        marginInlineStart: "2.25rem",
        padding: space[2],
    },
    field: {
        backgroundColor: "transparent",
        borderWidth: 0,
        color: "inherit",
        outline: "none",
        padding: space[1],
        resize: "none",
    },
    answers: { display: "flex", gap: space[2], justifyContent: "end" },
    summary: (backgroundColor: string, ink: string) => ({
        alignItems: "center",
        alignSelf: "start",
        backgroundColor,
        borderRadius: radius[2],
        color: ink,
        display: "flex",
        gap: space[1],
        maxInlineSize: "100%",
        minInlineSize: 0,
        paddingBlock: 2,
        paddingInline: space[2],
    }),
});
