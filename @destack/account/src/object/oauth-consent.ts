import type { SelectRecord } from "@destack/db";
import type { Transaction } from "@destack/db/database";
import { type MethodCall, defineObject, field } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { present, schema } from "@destack/schema";
import { RequestId, Subject } from "@destack/sync";
import { user } from "./user.ts";
import { argument, plural, t } from "@destack/locale";

/** A user's consent to a client's scopes, which every refresh token of the client rests on. */
export const oauthConsent = defineObject(
    {
        name: "oauth-consent",
        plural: "oauthConsents",
        title: t`${plural(argument("count"), { one: "OAuth consent", other: "OAuth consents" })}`,
        scope: user,
        fields: {
            /** The authorized client: an application's public client identifier or a device's. */
            clientId: field.string(),
            /** The client's name as the person read it when consenting. */
            name: field.string(),
            /** The approved OAuth scopes. */
            scopes: field.json(schema.array(schema.string())),
            /** When the user granted the consent, before which no refresh token of it stands. */
            grantedAt: field.time(),
            /** The installation granted, absent for other clients. */
            delegate: field.json(Subject).optional(),
        },
        constraints: {
            clientUser: { kind: "unique", on: ["clientId", "scope"] },
            user: { kind: "index", on: ["scope"] },
        },
        access: {
            permissions: ["read", "write", "revoke"],
        },
    },
    (method) => ({
        /** Grant a client the scopes a person approved. */
        create: method.create({
            fields: ["clientId", "name", "scopes", "grantedAt", "delegate"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Widen a consent to more scopes and a delegate. */
        widen: method.update({
            fields: ["name", "scopes", "delegate"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Revoke a consent, ending the client's refresh tokens. */
        revoke: method.delete({ permission: "revoke", title: t.context("action")`Revoke` }),
    }),
);
/** A stored OAuth consent. */
export type OAuthConsent = SelectRecord<typeof oauthConsent.table>;

/** The consents people give clients, and their ends. */
export const OAuthConsent = {
    /** Grant a client a person's scopes, widening a narrower consent, answering the consent. */
    async grant(
        objects: Pick<ObjectStore, "mutate" | "as" | "environment">,
        terms: {
            /** The client. */
            readonly clientId: string;
            /** The client's name as the person read it. */
            readonly name: string;
            /** The consenting person. */
            readonly userId: string;
            /** The scopes the person approved. */
            readonly scopes: readonly string[];
            /** The installation granted, absent for none. */
            readonly delegate: Subject | undefined;
        },
        now: number,
        transaction: Transaction,
    ): Promise<OAuthConsent> {
        // read the person's consent to the client, as the transaction sees it
        const { clientId } = terms;
        const userId = user.identifier(terms.userId);
        const read = () =>
            transaction
                .view()
                .read(oauthConsent.table)
                .findFirst({ where: { clientId, scope: userId } });
        const standing = await read();
        const scopes = [...new Set([...(standing?.scopes ?? []), ...terms.scopes])];
        const delegate = terms.delegate ?? standing?.delegate ?? null;

        // return a consent that already covers the request
        if (
            standing !== undefined &&
            scopes.length === standing.scopes.length &&
            standing.name === terms.name &&
            (delegate === null
                ? standing.delegate === null
                : standing.delegate !== null && Subject.same(delegate, standing.delegate))
        ) {
            return standing;
        }

        // grant a new consent, or widen the standing one
        const call =
            standing === undefined
                ? oauthConsent.call("create", {
                      ...oauthConsent.in(userId),
                      clientId,
                      name: terms.name,
                      scopes,
                      grantedAt: now,
                      delegate,
                  })
                : oauthConsent.call("widen", {
                      ...oauthConsent.target(standing),
                      name: terms.name,
                      scopes,
                      delegate,
                  });
        await objects.mutate(
            objects.as(oauthConsent, now),
            { id: RequestId.create(objects.environment), calls: [call] },
            { transaction },
        );

        return present(await read(), `the consent of ${userId} to ${clientId}`);
    },

    /** Revoke every user's consent to a deleted or revoked client, ending its refresh tokens. */
    async withdraw(
        context: Pick<MethodCall, "read" | "mutate" | "self">,
        clientId: string,
    ): Promise<void> {
        // revoke the consents in one mutation as the store
        const consents = await context.read(oauthConsent).findMany({ where: { clientId } });
        if (consents.length > 0) {
            await context.mutate(
                context.self,
                consents.map((row) => oauthConsent.call("revoke", oauthConsent.target(row))),
            );
        }
    },
};
