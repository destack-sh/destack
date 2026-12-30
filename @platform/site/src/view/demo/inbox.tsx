import { type Message, t } from "@destack/locale";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color, radius, space, stroke, swatch, weight } from "@destack/theme/tokens.stylex";
import { Button } from "@destack/ui/button";
import { createSignal, For, Show, useLocale } from "@destack/view";
import { useDemo } from "./demo";
import { ContactFace, ObjectChip, RowGroup } from "./part";

/** The milliseconds of a minute. */
const MINUTE = 60_000;

/** Something that happened to an object which someone wants you to know. */
type Notice = {
    /** The identifier of who did it. */
    readonly actor: string;
    /** The identifier of the object. */
    readonly object: string;
    /** What they did. */
    readonly text: Message;
    /** What they wrote, null for none. */
    readonly quote: Message | null;
    /** How long ago, in minutes. */
    readonly minutes: number;
};

/** What waits for your answer. */
const ASKED: readonly Notice[] = [
    {
        actor: "claude",
        object: "TASK-4",
        text: t`asks for your review`,
        quote: null,
        minutes: 4,
    },
];

/** What you have not read. */
const UNREAD: readonly Notice[] = [
    {
        actor: "claude",
        object: "TASK-6",
        text: t`commented on this`,
        quote: t`Should the header link to it too?`,
        minutes: 12,
    },
    {
        actor: "claude",
        object: "mail-website",
        text: t`sent you an email`,
        quote: null,
        minutes: 24,
    },
    {
        actor: "claude",
        object: "TASK-2",
        text: t.context("label")`finished this`,
        quote: null,
        minutes: 38,
    },
    {
        actor: "claude",
        object: "colors",
        text: t`shared this with you`,
        quote: null,
        minutes: 95,
    },
];

/** What you read before. */
const EARLIER: readonly Notice[] = [
    {
        actor: "github",
        object: "mail-check",
        text: t`reported a failed check`,
        quote: null,
        minutes: 726,
    },
    {
        actor: "github",
        object: "mail-2026.12.206",
        text: t`published a release`,
        quote: null,
        minutes: 1252,
    },
    {
        actor: "claude",
        object: "emblems",
        text: t`drew on this canvas`,
        quote: null,
        minutes: 1510,
    },
];

/** How many notices are new. */
export const NOTICE_COUNT = ASKED.length + UNREAD.length;

/** Draw your inbox: what waits for your answer, then what happened in every app. */
export function Inbox() {
    // answer once
    const locale = useLocale();
    const [isAnswered, setAnswered] = createSignal(false);

    return (
        <div {...style.attrs(styles.inbox)}>
            {/* Waiting for you */}
            <Show when={!isAnswered()}>
                <RowGroup count={ASKED.length}>
                    {locale().render(t.context("title")`Needs you`)}
                </RowGroup>
                <For each={ASKED}>
                    {(notice) => (
                        <NoticeRow notice={notice} isUnread onAnswer={() => setAnswered(true)} />
                    )}
                </For>
            </Show>

            {/* From every app */}
            <RowGroup count={UNREAD.length}>{locale().render(t.context("title")`Unread`)}</RowGroup>
            <For each={UNREAD}>{(notice) => <NoticeRow notice={notice} isUnread />}</For>
            <RowGroup>{locale().render(t.context("title")`Earlier`)}</RowGroup>
            <For each={EARLIER}>{(notice) => <NoticeRow notice={notice} isUnread={false} />}</For>
        </div>
    );
}

/** Draw a notice: the object, who did what to it, and how long ago. */
function NoticeRow(properties: {
    readonly notice: Notice;
    readonly isUnread: boolean;
    readonly onAnswer?: () => void;
}) {
    // approve a task under review
    const demo = useDemo();
    const locale = useLocale();
    const answer = () => {
        demo().space.tasks.update(properties.notice.object, { state: "done" });
        demo().space.log(
            properties.notice.object,
            "florian",
            locale().render(t.context("label")`approved this`),
        );
        properties.onAnswer?.();
    };

    return (
        <div data-notice={properties.notice.object} {...style.attrs(text.sm, styles.notice)}>
            <Show when={properties.isUnread}>
                <span {...style.attrs(styles.dot)} />
            </Show>
            <ContactFace id={properties.notice.actor} />
            <div {...style.attrs(styles.content)}>
                {/* Object */}
                <Show when={demo().space.find(properties.notice.object)}>
                    {(object) => (
                        <span {...style.attrs(styles.object)}>
                            <ObjectChip object={object()} />
                        </span>
                    )}
                </Show>

                {/* What happened */}
                <span {...style.attrs(styles.quiet)}>
                    <b {...style.attrs(styles.actor)}>
                        {demo().space.contacts.find(properties.notice.actor)?.title}
                    </b>{" "}
                    {locale().render(properties.notice.text)}
                </span>
                <Show when={properties.notice.quote}>
                    {(quote) => (
                        <span {...style.attrs(styles.quote)}>{locale().render(quote())}</span>
                    )}
                </Show>

                {/* Answer */}
                <Show when={properties.onAnswer}>
                    <Button size="sm" variant="secondary" data-note="approve" onClick={answer}>
                        {locale().render(t.context("action")`Approve`)}
                    </Button>
                </Show>
            </div>

            {/* Time */}
            <span {...style.attrs(text.xs, styles.quiet, styles.time)}>
                {locale().relative(
                    demo().story.now - properties.notice.minutes * MINUTE,
                    demo().story.now,
                )}
            </span>
        </div>
    );
}

/** The styles of the inbox. */
const styles = style.create({
    inbox: { flexGrow: 1, minHeight: 0, overflowY: "auto", padding: space[4] },
    notice: {
        alignItems: "start",
        display: "flex",
        gap: space[3],
        paddingBlock: space[2],
        paddingInline: space[3],
        position: "relative",
    },
    dot: {
        backgroundColor: swatch.blueSolid,
        blockSize: "0.375rem",
        borderRadius: radius.full,
        inlineSize: "0.375rem",
        insetBlockStart: "1.125rem",
        insetInlineStart: 0,
        position: "absolute",
    },
    content: {
        display: "grid",
        flexGrow: 1,
        gap: space[1],
        gridTemplateColumns: "minmax(0, 1fr)",
        justifyItems: "start",
        minWidth: 0,
    },
    object: { fontWeight: weight.medium, maxInlineSize: "100%", minInlineSize: 0 },
    quiet: { color: color.mutedForeground },
    actor: { color: color.foreground, fontWeight: weight.medium },
    quote: {
        borderInlineStartColor: color.border,
        borderInlineStartStyle: "solid",
        borderInlineStartWidth: stroke.mark,
        paddingInlineStart: space[2],
    },
    time: { flexShrink: 0, lineHeight: "1.5rem" },
});
