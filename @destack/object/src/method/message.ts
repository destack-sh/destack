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
        question: t`Delete ${argument("objects")} forever?`,
        success: t`${argument("objects")} deleted forever`,
        failure: t`Could not delete ${argument("objects")} forever`,
        event: t`deleted ${argument("objects")} forever`,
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
    bind: {
        question: t`Bind ${argument("objects")}?`,
        success: t`${argument("objects")} bound`,
        failure: t`Could not bind ${argument("objects")}`,
        event: t`bound ${argument("objects")}`,
    },
    revert: {
        question: t`Restore ${argument("objects")}?`,
        success: t`${argument("objects")} restored`,
        failure: t`Could not restore ${argument("objects")}`,
        event: t`restored ${argument("objects")}`,
    },
    edit: {
        question: t`Edit ${argument("objects")}?`,
        success: t`${argument("objects")} edited`,
        failure: t`Could not edit ${argument("objects")}`,
        event: t`edited ${argument("objects")}`,
    },
};

/** The messages of a list without objects: there are none yet, or none that its filter matches. */
export const EMPTY_MESSAGES = {
    none: t`No ${argument("type")} yet`,
    filter: t`No ${argument("type")} match this filter`,
} as const satisfies Readonly<Record<string, Message>>;

/** The success of a transition, by the state the objects are in now. */
export const STATE_SUCCESS: Message = t`${argument("objects")}: ${argument("state")}`;

/** The kinds that read as another kind, such as a bulk creation as a creation. */
export const KIND_ALIASES: Readonly<Partial<Record<MessageKind, MessageKind>>> = {
    createMany: "create",
    updateMany: "update",
    deleteMany: "delete",
    replace: "edit",
    splice: "edit",
};

/** The kinds whose messages hold under any title: each makes, moves, removes or shares objects. */
export const OUTCOME_KINDS: ReadonlySet<MessageKind> = new Set<MessageKind>([
    "create",
    "copy",
    "move",
    "delete",
    "remove",
    "trash",
    "restore",
    "purge",
    "archive",
    "unarchive",
    "edit",
]);

/** The kinds that take objects out of view, whose success a person may undo. */
export const REMOVAL_KINDS: ReadonlySet<MessageKind> = new Set<MessageKind>([
    "delete",
    "remove",
    "trash",
    "archive",
]);

/** The kinds that bring objects back into view, from the trash or the archive. */
export const RESTORATION_KINDS: ReadonlySet<MessageKind> = new Set<MessageKind>([
    "restore",
    "unarchive",
]);

/** The messages of any other change, around its title as `action`, as it may change no objects. */
export const TITLE_MESSAGES: Readonly<Record<ChangeMessage, Message>> = {
    question: t`${argument("action")}?`,
    success: t`${argument("action")}: done`,
    failure: t`\u201c${argument("action")}\u201d did not work`,
    event: t`ran \u201c${argument("action")}\u201d`,
};
