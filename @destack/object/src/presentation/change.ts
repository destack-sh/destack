import { argument, type Localization, type Message, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { AccessPresentation, Deletion } from "./access.ts";

/** The schema of what an approval changes. */
const approvalChange = schema.object({
    /** What it lets an app or a principal do. */
    access: schema.array(AccessPresentation),
    /** What it deletes for good. */
    deletions: schema.array(Deletion),
});
/** What an approval changes: the access it gives and what it deletes. */
export type ApprovalChange = schema.Infer<typeof approvalChange>;

/** What an approval changes: the access it gives and what it deletes. */
export const ApprovalChange = Object.assign(approvalChange, {
    /** Write the changes as a sentence, the deletions first, empty without a change. */
    write(
        { access, deletions }: ApprovalChange,
        locale: Localization,
        options: {
            /** Who wants the access, absent where a title says so. */
            readonly by?: string;
            /** The most changes to list before counting the rest, all by default. */
            readonly limit?: number;
        } = {},
    ): string {
        // list what it allows, with an end that all of it has written once
        const { by, limit } = options;
        const [first] = access;
        const isSame = access.every(({ until }) => until === first?.until);
        const phrases = access.flatMap((each) =>
            AccessPresentation.phrases(each).map((phrase) =>
                isSame ? phrase : describeEnd(phrase, each.until, locale),
            ),
        );
        const until = isSame ? first?.until : undefined;
        const allowed = describeEnd(list(phrases, locale, limit), until, locale);
        const actions = typeof allowed === "string" ? allowed : locale.render(allowed);
        const things = list(deletions.map(describeDeletion), locale, limit);

        // write one sentence
        if (access.length === 0 && deletions.length === 0) {
            return "";
        } else if (access.length === 0) {
            return locale.render(t`Deletes ${argument("things")}`, { things });
        } else if (deletions.length > 0) {
            const both = t`Deletes ${argument("things")} and wants to ${argument("actions")}`;

            return locale.render(both, { things, actions });
        } else if (by === undefined) {
            return locale.render(t`Wants to ${argument("actions")}`, { actions });
        } else {
            const sentence = t`${argument("requester")} wants to ${argument("actions")}`;

            return locale.render(sentence, { requester: by, actions });
        }
    },
});

/** Write what a deletion removes in a sentence, saying where only some values go. */
function describeDeletion({ title, field, isPartial }: Deletion): Message | string {
    const values = { things: title, ...(field === undefined ? {} : { field }) };
    if (field === undefined) {
        return isPartial ? { ...t`some ${argument("things")}`, values } : title;
    } else if (isPartial) {
        return { ...t`some values of ${argument("field")} in ${argument("things")}`, values };
    } else {
        return { ...t`${argument("field")} of ${argument("things")}`, values };
    }
}

/** Write until when access lasts, unchanged without an end. */
function describeEnd(
    actions: Message | string,
    until: number | undefined,
    locale: Localization,
): Message | string {
    if (until === undefined) {
        return actions;
    }
    const time = locale.date(until, { dateStyle: "medium", timeStyle: "short" });

    return { ...t`${argument("actions")} until ${argument("time")}`, values: { actions, time } };
}

/** List changes, counting those past a limit. */
function list(
    changes: readonly (Message | string)[],
    locale: Localization,
    limit = changes.length,
): string {
    const count = changes.length - limit;
    const more = count > 0 ? [{ ...t`${argument("count")} more`, values: { count } }] : [];

    return locale.list([...changes.slice(0, limit), ...more]);
}
