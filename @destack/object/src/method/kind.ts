import type { IconName } from "@destack/icon/name";

/** The scope wildcard of a list of every scope, as in AIP-159. */
export const EVERY_SCOPE = "-";

/** The kinds of method. */
export const METHOD_KINDS = [
    "get",
    "list",
    "create",
    "createMany",
    "update",
    "updateMany",
    "delete",
    "deleteMany",
    "custom",
    "restore",
    "purge",
    "archive",
    "unarchive",
    "move",
    "transition",
    "relationships",
    "link",
    "grant",
    "invite",
    "revoke",
    "bind",
    "revert",
    "undo",
    "edit",
    "replace",
    "splice",
    "contains",
    "copy",
    "series",
] as const;
/** The kind of a method. */
export type MethodKind = (typeof METHOD_KINDS)[number];

/** The kinds whose methods create the objects they return. */
export const CREATING_KINDS: readonly MethodKind[] = ["create", "createMany", "copy"];

/** The kinds whose methods always load their target before they run. */
export type TargetKind =
    | "get"
    | "update"
    | "delete"
    | "custom"
    | "restore"
    | "purge"
    | "archive"
    | "unarchive"
    | "move"
    | "transition"
    | "edit"
    | "replace"
    | "splice"
    | "contains"
    | "series"
    | "copy"
    | "revert"
    | "undo";

/** The icon of each kind's action, which a method's own icon replaces. */
export const KIND_ICONS: Readonly<Record<MethodKind, IconName>> = {
    get: "eye",
    list: "list",
    create: "plus",
    createMany: "plus",
    update: "pencil",
    updateMany: "pencil",
    delete: "trash",
    deleteMany: "trash",
    custom: "zap",
    restore: "undo-2",
    purge: "trash-x",
    archive: "archive",
    unarchive: "archive-arrow-up",
    move: "move",
    transition: "arrow-right",
    relationships: "graph-star",
    link: "link",
    grant: "key-plus",
    invite: "user-plus",
    revoke: "key-minus",
    bind: "link",
    revert: "rotate-ccw-clock",
    undo: "undo-2",
    edit: "pencil",
    replace: "replace",
    splice: "text-cursor-input",
    contains: "search",
    copy: "copy",
    series: "chart-line",
};
