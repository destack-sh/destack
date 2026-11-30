import { defineShape } from "@destack/object";
import { schema } from "@destack/schema";
import { account } from "./account.ts";
import { claim } from "./claim.ts";
import { endpoint } from "./endpoint.ts";
import { listing } from "./listing.ts";
import { identity, operation } from "./identity.ts";
import { key } from "./key.ts";
import { machine } from "./machine.ts";
import { organization } from "./organization.ts";
import { assignment, placement } from "./placement.ts";
import { region } from "./region.ts";
import { space } from "./space.ts";
import { user } from "./user.ts";

/** A space's rows as its machine serves it: row, placement, assignments and machine. */
export const spaceShape = defineShape({
    name: "space",
    parameters: schema.object({
        /** The space. */
        space: schema.identifier("space"),
        /** The machine serving it. */
        machine: schema.identifier("machine"),
    }),
    objects: [space, placement, assignment, machine],
    queries: ({ space: id, machine: machineId }) => [
        space.query({ scopes: "every", where: { id } }),
        placement.query({
            scopes: "every",
            where: { space: { id } },
            with: { assignments: true },
        }),
        machine.query({ scopes: "every", where: { id: machineId } }),
    ],
});

/** The regions, which relays follow to verify their tunnels. */
export const regionShape = defineShape({
    name: "region",
    parameters: schema.object({}),
    objects: [region],
    queries: () => [region.query({ scopes: "every" })],
});

/** The rows of one space alone, which a store reads to decide for that space as a caller. */
export const spaceRecordShape = defineShape({
    name: "space-record",
    parameters: schema.object({
        /** The space. */
        space: schema.identifier("space"),
    }),
    objects: [space],
    queries: ({ space: id }) => [space.query({ scopes: "every", where: { id } })],
});

/** One account's rows: its row and its machines. */
export const accountShape = defineShape({
    name: "account",
    parameters: schema.object({ account: schema.identifier("account") }),
    objects: [account, machine],
    queries: ({ account: id }) => [
        account.query({ scopes: "every", where: { id } }),
        machine.query({ scopes: "every", where: { scope: id } }),
    ],
});

/** Every account's row and machines with the roles deciding them, as a seller's home reads them. */
export const accountsShape = defineShape({
    name: "accounts",
    parameters: schema.object({}),
    objects: [account, machine],
    queries: () => [account.query({ scopes: "every" }), machine.query({ scopes: "every" })],
});

/** One organization's row, which has its payer. */
export const organizationShape = defineShape({
    name: "organization",
    parameters: schema.object({ organization: schema.identifier("organization") }),
    objects: [organization],
    queries: ({ organization: id }) => [organization.query({ scopes: "every", where: { id } })],
});

/** One machine's rows beside the directory: the work the spaces assign it. */
export const machineShape = defineShape({
    name: "machine",
    parameters: schema.object({ machine: schema.identifier("machine") }),
    objects: [assignment],
    queries: ({ machine: id }) => [assignment.query({ where: { machine: { id } } })],
});

/** The directory machines and routers read: regions, placements, names, machines, listings. */
export const directoryShape = defineShape({
    name: "directory",
    parameters: schema.object({}),
    objects: [region, placement, claim, machine, key, endpoint, listing],
    queries: () => [
        region.query({ scopes: "every" }),
        placement.query({ scopes: "every" }),
        claim.query({ scopes: "every" }),
        listing.query({ scopes: "every" }),
        machine.query({ scopes: "every" }),
        // replicate the keys of machines alone, leaving out people's clients
        key.query({
            scopes: "every",
            where: { parent: { packageId: machine.typeReference.packageId, type: machine.name } },
        }),
        endpoint.query({ scopes: "every" }),
    ],
});

/** The identities and their logs, which the universe and spaces sign with. */
export const identityShape = defineShape({
    name: "identity",
    parameters: schema.object({}),
    objects: [identity, operation],
    queries: () => [identity.query({ scopes: "every" }), operation.query({ scopes: "every" })],
});

/** One claimed name, by its index and key, which a store follows on demand. */
export const claimShape = defineShape({
    name: "claim",
    parameters: schema.object({ index: schema.string().min(1), key: schema.string().min(1) }),
    objects: [claim],
    queries: (claimed) => [
        claim.query({ scopes: "every", where: { index: claimed.index, key: claimed.key } }),
    ],
});

/** One person's public profile, which a space follows for each person related to it. */
export const profileShape = defineShape({
    name: "profile",
    parameters: schema.object({ user: schema.identifier("user") }),
    objects: [user],
    queries: ({ user: id }) => [user.query({ scopes: "every", where: { id } })],
});

/** The spaces of an account. */
export const spacesShape = defineShape({
    name: "spaces",
    parameters: schema.object({ account: schema.identifier("account") }),
    objects: [space],
    queries: ({ account: id }) => [space.query({ scopes: "every", where: { scope: id } })],
});
