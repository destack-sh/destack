import { GrantRequest } from "../authentication/request.ts";
import type { SelectRecord } from "@destack/db";
import type { Transaction } from "@destack/db/database";
import { type MethodContext, defineObject, field } from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import { present, schema } from "@destack/schema";
import { RequestId } from "@destack/sync";
import { user } from "./user.ts";
import { argument, plural, t } from "@destack/locale";

/** A grant a consent gave an installation, with how long the person let it last. */
export const ConsentGrant = GrantRequest.extend({
    /** How long it lasts: until the person removes it, or until the sign-in that gave it ends. */
    lifetime: schema.enum(["lasting", "sign-in"]),
});
/** A grant a consent gave an installation. */
export type ConsentGrant = schema.Infer<typeof ConsentGrant>;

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
            /** The grant the consent gave an installation, as the person read it. */
            grant: field.json(ConsentGrant).optional(),
        },
        constraints: {
            clientUser: { kind: "unique", on: ["clientId", "scope"] },
            user: { kind: "index", on: ["scope"] },
        },
        access: {
            permissions: ["read", "revoke", "grant"],
        },
    },
    (method) => ({
        /** Grant a client the scopes a person approved. */
        create: method.create("grant", {
            fields: ["clientId", "name", "scopes", "grantedAt", "grant"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Widen a consent to the further scopes and grant a person approved. */
        widen: method.update("grant", {
            fields: ["name", "scopes", "grant"],
            visibility: "package",
            isPredicted: false,
        }),
        /** Revoke a consent, ending the client's refresh tokens. */
        revoke: method.delete("revoke"),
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
            /** The grant the person approved, absent for none. */
            readonly grant: ConsentGrant | undefined;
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
        const granted =
            terms.grant === undefined
                ? (standing?.grant ?? null)
                : {
                      ...GrantRequest.merge(standing?.grant ?? null, terms.grant),
                      lifetime: terms.grant.lifetime,
                  };

        // leave a consent covering the scopes and the grant as it is
        if (
            standing !== undefined &&
            scopes.length === standing.scopes.length &&
            standing.name === terms.name &&
            terms.grant === undefined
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
                      grant: granted,
                  })
                : oauthConsent.call("widen", {
                      ...oauthConsent.target(standing),
                      name: terms.name,
                      scopes,
                      grant: granted,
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
        context: Pick<MethodContext, "read" | "mutate" | "self">,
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
