import { Contact, none, principal } from "@destack/access";
import { and, eq, type SelectRecord } from "@destack/db";
import type { DatabaseConnection } from "@destack/db/database";
import { Ciphertext, type Keyring } from "@destack/identity";
import { IdentityError } from "@destack/identity/error";
import { argument, plural, t } from "@destack/locale";
import { defineObject, field } from "@destack/object";
import { schema } from "@destack/schema";
import { AccountError } from "../error/error.ts";

/** The label the link that stops a space's emails is encrypted under. */
const STOP_LABEL = { label: "@destack/account/stop", context: "" } as const;

/** The label the digest of an address is derived under. */
const COUNT_LABEL = "@destack/account/email";

/** An email address that stopped a space's emails. */
export const suppression = defineObject(
    {
        name: "suppression",
        plural: "suppressions",
        title: t`${plural(argument("count"), { one: "suppression", other: "suppressions" })}`,
        scope: "universe",
        fields: {
            /** The address, in lowercase. */
            address: field.string(Contact.shape.address).sensitive("deterministic"),
            /** The space whose emails it stopped. */
            space: field.reference(principal.space),
        },
        constraints: {
            address: { kind: "unique", on: ["address", "space"] },
        },
        access: {
            permissions: { read: none(), create: none() },
        },
    },
    (method) => ({
        create: method.create({
            fields: ["address", "space"],
            visibility: "package",
            isPredicted: false,
        }),
    }),
);
/** A stored suppression. */
export type Suppression = SelectRecord<typeof suppression.table>;

/** An address and the space that emails it. */
export const Correspondence = schema.object({
    /** The address, in lowercase. */
    address: Contact.shape.address,
    /** The space. */
    space: schema.identifier("space"),
});
/** An address and the space that emails it. */
export type Correspondence = schema.Infer<typeof Correspondence>;

/** The addresses that stopped a space's emails, and the token that stops them. */
export const Suppression = {
    /** Report whether an address stopped a space's emails. */
    async has(database: DatabaseConnection, { address, space }: Correspondence): Promise<boolean> {
        const { table } = suppression;
        const rows = await database
            .select({ id: table.id })
            .from(table)
            .where(and(eq(table.address, address), eq(table.spaceId, space)))
            .limit(1);

        return rows.length > 0;
    },

    /** Digest an address and its space under the root keys, which count its emails unread. */
    async digest(
        { address, space }: Correspondence,
        keyring: Pick<Keyring, "derive">,
    ): Promise<string> {
        const context = `${space}:${address}`;
        const digest = await keyring.derive({ label: COUNT_LABEL, context });

        return digest.toHex();
    },

    /**
     * Write the token that stops a space's emails to an address.
     *
     * It has no expiry, and ends once the universe retires the root key that encrypts it.
     * The page then points the person to the link in a newer email.
     */
    token(correspondence: Correspondence, keyring: Pick<Keyring, "encrypt">): Promise<string> {
        const plaintext = new TextEncoder().encode(JSON.stringify(correspondence));

        return keyring.encrypt(plaintext, STOP_LABEL);
    },

    /** Read a token, refusing one the universe did not write. */
    async read(token: string, keyring: Pick<Keyring, "decrypt">): Promise<Correspondence> {
        // decrypt it, refusing one that is cut off or changed
        const ciphertext = Ciphertext.safeParse(token);
        if (!ciphertext.success) {
            throw AccountError.of("STOP_TOKEN_INVALID", "stop token is invalid: not a ciphertext");
        }
        const plaintext = await keyring
            .decrypt(ciphertext.data, STOP_LABEL)
            .catch((cause: unknown) => {
                throw IdentityError.is(cause)
                    ? AccountError.of("STOP_TOKEN_INVALID", "stop token is invalid: changed", {
                          cause,
                      })
                    : cause;
            });

        return Correspondence.parse(JSON.parse(new TextDecoder().decode(plaintext)));
    },
};
