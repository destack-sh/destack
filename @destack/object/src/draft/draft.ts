import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";

/** The most bytes of a draft's value in JSON, a long document's edits, as a sync page carries. */
const DRAFT_BYTES = 64 * 1024;

/** The longest draft key, an object's identifier and a short name of what it edits. */
const KEY_LENGTH = 200;

/** A draft's value: any JSON its form reads back, at most its bytes. */
const DraftValue = schema
    .json()
    .refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= DRAFT_BYTES, {
        message: `a draft takes at most ${DRAFT_BYTES} bytes`,
    });

/** A person's unfinished edit in an installation, kept on all their devices. */
export const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "Draft", other: "Drafts" })}`,
        scope: [principal.user],
        fields: {
            /** The installation whose view edits it. */
            installation: field.string(schema.identifier("installation")).immutable(),
            /** What the draft edits, unique in the installation, such as a task's id and form. */
            key: field.string(schema.string().min(1).max(KEY_LENGTH)).immutable(),
            /** The edits so far, as the form that keeps them reads them back. */
            value: field.json(DraftValue),
        },
        constraints: {
            key: { kind: "index", on: ["scope", "installation", "key"], unique: true },
        },
        access: {
            attributes: { installation: "string" },
            permissions: ["read", "write"],
        },
    },
    (method) => ({
        /** Keep a draft's edits, replacing those kept before under its key. */
        set: method.create({
            onConflict: { key: "key", update: ["value"] },
            isUndoable: false,
        }),
        /** Change a draft's edits. */
        update: method.update(),
        /** Drop a draft once its edits are finished or given up. */
        delete: method.delete({ isUndoable: false }),
    }),
);
