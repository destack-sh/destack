import { anyone, none, relation } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";

/** A release the universe trusts. */
export const notarization = defineObject(
    {
        name: "notarization",
        plural: "notarizations",
        title: t`${plural(argument("count"), { one: "Notarization", other: "Notarizations" })}`,
        scope: "universe",
        fields: {
            /** The notarized release. */
            release: field.reference().immutable(),
        },
        constraints: {
            release: { kind: "unique", on: ["release"] },
        },
        access: {
            relations: { public: { subjects: [anyone.all()] } },
            permissions: { read: relation("public"), notarize: none() },
        },
    },
    (method) => ({
        list: method.list(),
        /** Notarize a release. */
        create: method.create({ permission: "notarize", fields: ["release"], isPredicted: false }),
        /** Withdraw a notarization. */
        delete: method.delete({ permission: "notarize" }),
    }),
);

/** A notarization as stored. */
export type Notarization = SelectRecord<typeof notarization.table>;
