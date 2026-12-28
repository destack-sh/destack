import { PRESENT, WILDCARD } from "@destack/access";
import { type Message, t } from "@destack/locale";
import { TEXT_READ } from "../text/policy.ts";

/** The permissions each level gives, lowest first, the same as sharing gives. */
const PERMISSIONS = {
    viewer: ["read"],
    commenter: ["read", "comment"],
    editor: ["read", "comment", "write"],
    manager: [WILDCARD],
} as const;

/** A level of access. */
export type AccessLevel = keyof typeof PERMISSIONS;

/** The levels, lowest first. */
const NAMES = [
    "viewer",
    "commenter",
    "editor",
    "manager",
] as const satisfies readonly AccessLevel[];

/** What each level lets people do. */
const TITLES: Readonly<Record<AccessLevel | "none" | "custom", Message>> = {
    none: t.context("label")`No access`,
    viewer: t.context("label")`Can view`,
    commenter: t.context("label")`Can comment`,
    editor: t.context("label")`Can edit`,
    manager: t.context("label")`Full access`,
    custom: t.context("label")`Custom`,
};

/** The permissions that come with viewing. */
const VIEWING: ReadonlySet<string> = new Set([PRESENT, TEXT_READ, "list"]);

/** A level of access, by the permissions it gives. */
export const AccessLevel = {
    /** The levels, lowest first. */
    names: NAMES,
    /** The permissions each level gives. */
    permissions: PERMISSIONS,
    /** What each level lets people do. */
    titles: TITLES,
    /** The permissions that come with viewing. */
    viewing: VIEWING,

    /** Read the level some permissions give together, absent where they match none. */
    of(permissions: readonly string[]): AccessLevel | undefined {
        // read the highest level given, whose lower ones say nothing more
        const names = permissions.map((name) => (VIEWING.has(name) ? "read" : name));
        const highest = NAMES.findLast((level) => {
            const last = PERMISSIONS[level].at(-1);

            return last !== undefined && names.includes(last);
        });
        const given: ReadonlySet<string> = new Set(
            highest === undefined ? [] : PERMISSIONS[highest],
        );
        const isWhole = highest === "manager" || names.every((name) => given.has(name));

        return isWhole ? highest : undefined;
    },
};
