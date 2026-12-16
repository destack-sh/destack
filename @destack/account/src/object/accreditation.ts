import { anyone, none, relation } from "@destack/access";
import type { SelectRecord } from "@destack/db";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { account } from "./account.ts";

/** An account the universe accredits as the publisher it claims to be. */
export const accreditation = defineObject(
    {
        name: "accreditation",
        plural: "accreditations",
        title: t`${plural(argument("count"), { one: "accreditation", other: "accreditations" })}`,
        scope: "universe",
        fields: {
            /** The accredited account. */
            account: field.reference(account).immutable(),
        },
        constraints: {
            account: { kind: "unique", on: ["account"] },
        },
        access: {
            relations: { public: { subjects: [anyone.all()] } },
            permissions: { read: relation("public"), accredit: none() },
        },
    },
    (method) => ({
        list: method.list(),
        /** Accredit an account. */
        create: method.create({ permission: "accredit", fields: ["account"], isPredicted: false }),
        /** Withdraw an accreditation. */
        delete: method.delete({ permission: "accredit" }),
    }),
);

/** A accreditation as stored. */
export type Accreditation = SelectRecord<typeof accreditation.table>;
