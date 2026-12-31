import { principal } from "@destack/access";
import { argument, plural, t } from "@destack/locale";
import { DeclarationName } from "@destack/package";
import { schema } from "@destack/schema";
import { field } from "../field/field.ts";
import { defineObject } from "../object/object.ts";

/** The most bytes of a draft's value in JSON, a long document's edits, as a sync page carries. */
const DRAFT_BYTES = 64 * 1024;

/** A draft's value: any JSON of at most its bytes. */
const DraftValue = schema
    .json()
    .refine((value) => new TextEncoder().encode(JSON.stringify(value)).length <= DRAFT_BYTES, {
        message: `a draft takes at most ${DRAFT_BYTES} bytes`,
    });

/** What a person wrote on an object and did not send yet, on all their devices. */
export const draft = defineObject(
    {
        name: "draft",
        plural: "drafts",
        title: t`${plural(argument("count"), { one: "draft", other: "drafts" })}`,
        scope: [principal.user],
        fields: {
            /** The installation whose view writes it. */
            installation: field.string(schema.identifier("installation")).immutable(),
            /** The object it is on, the container for a new object. */
            object: field.reference().immutable(),
            /** What it writes on the object, such as `comment` or `title`. */
            field: field.string(DeclarationName).immutable(),
            /** The value so far. */
            value: field.json(DraftValue),
        },
        constraints: {
            object: {
                kind: "index",
                on: ["scope", "installation", "object", "field"],
                unique: true,
            },
        },
        access: {
            attributes: { installation: "string" },
            permissions: ["read", "write"],
        },
    },
    (method) => ({
        /** Write a draft, replacing the one before. */
        set: method.create({
            onConflict: { key: "object", update: ["value"] },
            isUndoable: false,
        }),
        /** Change a draft's value. */
        update: method.update(),
        /** Delete a draft, if there is one. */
        deleteMany: method.deleteMany({ match: ["installation", "object", "field"] }),
    }),
);
