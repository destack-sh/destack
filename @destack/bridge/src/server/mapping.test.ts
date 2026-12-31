import { Contact, principal } from "@destack/access";
import { DeclarationReference } from "@destack/package/declare";
import { schema } from "@destack/schema";
import { Scope } from "@destack/sync";
import { expect, test } from "@destack/test";
import { source } from "../object/index.ts";
import { EmailRecord } from "../record/index.ts";
import { RecordMapping } from "./mapping.ts";

/** A person of the universe. */
const ADA = schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000101");

test("list the objects of values without contacts", async () => {
    // map the people of an email
    const mapping = new RecordMapping(
        {
            object: { packageId: source.package.id, type: source.name },
            type: DeclarationReference.of(EmailRecord),
            fields: { to: "same" },
        },
        source,
        { writable: [], isCreatable: true },
    );
    const contact = { ...Contact.subject(Contact.email("mara@example.org")) };
    const user = { ...principal.user.reference(Scope.universe.id, ADA) };

    expect(await mapping.objects({ to: [{ person: contact }, { person: user }] })).toEqual([ADA]);
});
