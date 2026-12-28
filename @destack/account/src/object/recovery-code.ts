import { none, through } from "@destack/access";
import { type SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { Digest } from "@destack/schema";
import { user } from "./user.ts";

/** A code a person without their factors confirms it is them with, deleted by its use. */
export const recoveryCode = defineObject(
    {
        name: "recovery-code",
        plural: "recoveryCodes",
        title: t`${plural(argument("count"), { one: "recovery code", other: "recovery codes" })}`,
        scope: user,
        fields: {
            /** The SHA-256 digest of the code. */
            digest: field.string(Digest).sensitive("deterministic"),
        },
        constraints: {
            digest: { kind: "unique", on: ["scope", "digest"] },
        },
        access: {
            permissions: {
                read: through("scope", "act"),
                list: through("scope", "act"),
                create: none(),
                delete: none(),
            },
        },
    },
    (method) => ({
        list: method.list(),
        /** Issue a code, shown to its person once. */
        create: method.create({
            fields: ["digest"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Spend a code, or remove it as new ones replace it. */
        delete: method.delete({ visibility: "package" }),
    }),
);
/** A person's unused recovery code. */
export type RecoveryCode = SelectRecord<typeof recoveryCode.table>;
