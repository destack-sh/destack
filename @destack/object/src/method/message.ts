import { argument, type Message, t } from "@destack/locale";
import type { MethodKind } from "./kind.ts";

/** The messages of a method: as a command, a question, its success, its failure, and an event. */
export type MethodMessage = "title" | "question" | "success" | "failure" | "event";

/** The messages of a method besides its title, each taking the objects it changes. */
type ChangeMessage = Exclude<MethodMessage, "title">;

/** The kinds of change as people read them: a method's kind, or a deletion as trash or removal. */
export type MessageKind = MethodKind | "trash" | "remove";

/** The messages of the built-in changes, by kind, `objects` standing for the objects changed. */
export const KIND_MESSAGES: Readonly<
    Partial<Record<MessageKind, Readonly<Record<ChangeMessage, Message>>>>
> = {
    create: {
        question: t`Create ${argument("objects")}?`,
        success: t`${argument("objects")} created`,
        failure: t`Could not create ${argument("objects")}`,
        event: t`created ${argument("objects")}`,
    },
    update: {
        question: t`Edit ${argument("objects")}?`,
        success: t`${argument("objects")} edited`,
        failure: t`Could not edit ${argument("objects")}`,
        event: t`edited ${argument("objects")}`,
    },
    copy: {
        question: t`Duplicate ${argument("objects")}?`,
        success: t`${argument("objects")} duplicated`,
        failure: t`Could not duplicate ${argument("objects")}`,
        event: t`duplicated ${argument("objects")}`,
    },
    delete: {
        question: t`Delete ${argument("objects")}?`,
        success: t`${argument("objects")} deleted`,
        failure: t`Could not delete ${argument("objects")}`,
        event: t`deleted ${argument("objects")}`,
    },
    remove: {
        question: t`Remove ${argument("objects")}?`,
        success: t`${argument("objects")} removed`,
        failure: t`Could not remove ${argument("objects")}`,
        event: t`removed ${argument("objects")}`,
    },
    trash: {
        question: t`Move ${argument("objects")} to trash?`,
        success: t`${argument("objects")} moved to trash`,
        failure: t`Could not move ${argument("objects")} to trash`,
        event: t`moved ${argument("objects")} to trash`,
    },
    restore: {
        question: t`Restore ${argument("objects")}?`,
        success: t`${argument("objects")} restored`,
        failure: t`Could not restore ${argument("objects")}`,
        event: t`restored ${argument("objects")}`,
    },
    purge: {
        question: t`Delete ${argument("objects")} for good?`,
        success: t`${argument("objects")} deleted for good`,
        failure: t`Could not delete ${argument("objects")} for good`,
        event: t`deleted ${argument("objects")} for good`,
    },
    archive: {
        question: t`Archive ${argument("objects")}?`,
        success: t`${argument("objects")} archived`,
        failure: t`Could not archive ${argument("objects")}`,
        event: t`archived ${argument("objects")}`,
    },
    unarchive: {
        question: t`Unarchive ${argument("objects")}?`,
        success: t`${argument("objects")} unarchived`,
        failure: t`Could not unarchive ${argument("objects")}`,
        event: t`unarchived ${argument("objects")}`,
    },
    move: {
        question: t`Move ${argument("objects")}?`,
        success: t`${argument("objects")} moved`,
        failure: t`Could not move ${argument("objects")}`,
        event: t`moved ${argument("objects")}`,
    },
    transition: {
        question: t`Change the state of ${argument("objects")}?`,
        success: t`State of ${argument("objects")} changed`,
        failure: t`Could not change the state of ${argument("objects")}`,
        event: t`changed the state of ${argument("objects")}`,
    },
    grant: {
        question: t`Grant access to ${argument("objects")}?`,
        success: t`Access to ${argument("objects")} granted`,
        failure: t`Could not grant access to ${argument("objects")}`,
        event: t`granted access to ${argument("objects")}`,
    },
    revoke: {
        question: t`Revoke access to ${argument("objects")}?`,
        success: t`Access to ${argument("objects")} revoked`,
        failure: t`Could not revoke access to ${argument("objects")}`,
        event: t`revoked access to ${argument("objects")}`,
    },
    bind: {
        question: t`Bind ${argument("objects")}?`,
        success: t`${argument("objects")} bound`,
        failure: t`Could not bind ${argument("objects")}`,
        event: t`bound ${argument("objects")}`,
    },
    revert: {
        question: t`Revert ${argument("objects")}?`,
        success: t`${argument("objects")} reverted`,
        failure: t`Could not revert ${argument("objects")}`,
        event: t`reverted ${argument("objects")}`,
    },
    edit: {
        question: t`Edit ${argument("objects")}?`,
        success: t`${argument("objects")} edited`,
        failure: t`Could not edit ${argument("objects")}`,
        event: t`edited ${argument("objects")}`,
    },
};

/** The kinds that read as another kind, such as a bulk creation as a creation. */
export const KIND_ALIASES: Readonly<Partial<Record<MessageKind, MessageKind>>> = {
    createMany: "create",
    updateMany: "update",
    deleteMany: "delete",
};

/** The kinds whose messages hold under any title: each makes, removes or shares the objects. */
export const OUTCOME_KINDS: ReadonlySet<MessageKind> = new Set<MessageKind>([
    "create",
    "copy",
    "delete",
    "remove",
    "trash",
    "restore",
    "purge",
    "archive",
    "unarchive",
    "grant",
    "revoke",
]);

/** The kinds that take objects out of view, whose success a person may undo. */
export const REMOVAL_KINDS: ReadonlySet<MessageKind> = new Set<MessageKind>([
    "delete",
    "remove",
    "trash",
    "archive",
]);

/** The messages of any other change, around its title as `action`, as it may change no objects. */
export const TITLE_MESSAGES: Readonly<Record<ChangeMessage, Message>> = {
    question: t`${argument("action")}?`,
    success: t`${argument("action")}: done`,
    failure: t`“${argument("action")}” did not work`,
    event: t`ran “${argument("action")}”`,
};
