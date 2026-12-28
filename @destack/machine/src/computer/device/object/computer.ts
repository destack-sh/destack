import { contained, principal } from "@destack/access";
import { SpaceAddress } from "@destack/account/address";
import { PlacementEndpoint, SpaceRole } from "@destack/account/object";
import { MachineName } from "@destack/account/object";
import { defineObject, device, field } from "@destack/object";
import { schema } from "@destack/schema";
import { TUNNEL_STATUSES } from "@destack/tunnel";
import { argument, plural, t } from "@destack/locale";

/** Whether the machine's relay tunnel runs: none without a relay, else the tunnel's status. */
export const COMPUTER_TUNNELS = ["none", ...TUNNEL_STATUSES] as const;

import { MachineEnrollment } from "../../../machine/enrollment.ts";
export { MachineEnrollment };

/** This computer as its machine process runs it, stored in its device by the machine's id. */
export const computer = defineObject(
    {
        name: "computer",
        plural: "computers",
        title: t`${plural(argument("count"), { one: "computer", other: "computers" })}`,
        scope: device,
        key: "machine",
        fields: {
            /** The machine the computer runs. */
            machine: field.reference(principal.machine).immutable(),
            /** The enrollment, absent before the machine enrolled. */
            enrollment: field.json(MachineEnrollment).optional(),

            /** The machine version running. */
            version: field.string(schema.string().min(1)),
            /** The machine process's operating system identifier. */
            pid: field.integer(),
            /** The machine process's start, in UTC epoch milliseconds. */
            startedAt: field.time(),
            /** Whether the machine process's relay tunnel runs: none, open, or dialing. */
            tunnel: field.enum(COMPUTER_TUNNELS).default("none"),
        },
        access: {
            permissions: {
                read: contained(principal.device),
                write: contained(principal.device),
                stop: contained(principal.device),
            },
        },
    },
    (method) => ({
        create: method.create({ visibility: "package" }),
        start: method.update({
            visibility: "package",
            fields: ["version", "pid", "startedAt", "tunnel", "enrollment"],
        }),
        link: method.update({ visibility: "package", fields: ["tunnel"] }),
        enroll: method.mutation({
            permission: "write",
            input: schema.object({
                /** The signed-in person approving the enrollment. */
                login: schema.identifier("login"),
                /** The account the machine enrolls under. */
                accountId: schema.identifier("account"),
                /** The machine's name within the account, the computer's name when absent. */
                name: MachineName.exactOptional(),
            }),
            prepared: MachineEnrollment,
        }),
        /** Provision the person's sandbox space on the machine, keeping theirs. */
        provision: method.mutation({
            permission: "write",
            input: schema.object({
                /** The signed-in person whose spaces they are. */
                login: schema.identifier("login"),
            }),
            prepared: schema.object({}),
        }),
        revoke: method.mutation({
            title: t.context("action")`Remove access`,
            success: t`Access of ${argument("objects")} removed`,
            failure: t`Could not remove access of ${argument("objects")}`,
            icon: "ban",
            permission: "write",
            prepared: MachineEnrollment,
        }),

        /** Locate a space by its identifier or address in this machine's directory replica. */
        locate: method.query({
            title: t.context("action")`Locate`,
            isHidden: true,
            permission: "read",
            input: schema.object({
                /** The space's identifier or address. */
                space: schema.union([schema.identifier("space"), SpaceAddress]),
            }),
            output: PlacementEndpoint.extend({
                /** The space's address. */
                address: SpaceAddress,
            }),
        }),
        /** Read a signed-in person's space of a role on the machine. */
        space: method.query({
            title: t.context("action")`Space`,
            isHidden: true,
            permission: "read",
            input: schema.object({
                /** The signed-in person whose space it is. */
                login: schema.identifier("login"),
                /** The space's role on the machine. */
                role: SpaceRole,
            }),
            output: schema.identifier("space"),
        }),
        /** Stop the machine process once the answer is sent. */
        stop: method.mutation({
            title: t.context("action")`Stop`,
            success: t`${argument("objects")} stopped`,
            failure: t`Could not stop ${argument("objects")}`,
            icon: "circle-stop",
            permission: "stop",
        }),
    }),
);
