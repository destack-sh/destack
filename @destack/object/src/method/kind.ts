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
    "grant",
    "revoke",
    "explain",
    "bind",
    "revert",
    "edit",
    "replace",
    "contains",
    "copy",
] as const;
/** The kind of a method. */
export type MethodKind = (typeof METHOD_KINDS)[number];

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
    | "contains"
    | "copy"
    | "revert";
