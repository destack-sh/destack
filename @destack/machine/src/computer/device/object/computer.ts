import { contained, principal } from "@destack/access";
import { SpaceAddress, UniverseOrigin } from "@destack/account/address";
import { PlacementEndpoint } from "@destack/account/object";
import { MachineName, MachineSpaces } from "@destack/account/object";
import { defineObject, device, field } from "@destack/object";
import { schema } from "@destack/schema";
import { TUNNEL_STATUSES } from "@destack/tunnel";
import { argument, plural, t } from "@destack/locale";

/** Whether the machine's relay tunnel runs: none without a relay, else the tunnel's status. */
export const COMPUTER_TUNNELS = ["none", ...TUNNEL_STATUSES] as const;

/** An enrollment the universe verified. */
export const MachineEnrollment = schema.object({
    /** Whether its account enrolled the machine or a provider runs it for the platform. */
    kind: schema.enum(["self", "managed"]),
    /** The account the machine belongs to. */
    accountId: schema.identifier("account"),
    /** The universe the machine enrolled at, whose issuer signs its credentials. */
    universe: UniverseOrigin.schema,
    /** Whether the enrollment is valid, or was revoked. */
    status: schema.enum(["enrolled", "revoked"]),
});
/** An enrollment the universe verified. */
export type MachineEnrollment = schema.Infer<typeof MachineEnrollment>;

/** This computer as its machine process runs it, stored in its device by the machine's id. */
export const computer = defineObject(
    {
        name: "computer",
        plural: "computers",
        title: t`${plural(argument("count"), { one: "Computer", other: "Computers" })}`,
        scope: device,
        key: "machine",
        fields: {
            /** The machine the computer runs. */
            machine: field.reference(principal.machine).immutable(),
            /** The enrollment, absent before the machine enrolled. */
            enrollment: field.json(MachineEnrollment).optional(),

            // process
            /** The machine version running. */
            version: field.string(schema.string().min(1)),
            /** The machine process's operating system identifier. */
            pid: field.integer(),
            /** The machine process's start, in UTC epoch milliseconds. */
            startedAt: field.time(),
            /** Whether the machine process's relay tunnel runs: none, open, or dialing. */
            tunnel: field.enum(COMPUTER_TUNNELS).default("none"),
        },
        // let the device do the computer's own work, as its owner acts as the device
        access: {
            permissions: {
                read: contained(principal.device),
                enroll: contained(principal.device),
                record: contained(principal.device),
                stop: contained(principal.device),
                execute: contained(principal.device),
            },
        },
    },
    (method) => ({
        create: method.create("record", { visibility: "package" }),
        start: method.update("record", {
            visibility: "package",
            fields: ["version", "pid", "startedAt", "tunnel", "enrollment"],
        }),
        link: method.update("record", { visibility: "package", fields: ["tunnel"] }),
        enroll: method.mutation({
            title: t.context("action")`Enroll`,
            permission: "enroll",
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
        /** Provision the person's local and sandbox spaces on the machine, keeping theirs. */
        provision: method.mutation({
            title: t.context("action")`Provision`,
            permission: "enroll",
            input: schema.object({
                /** The signed-in person whose spaces they are. */
                login: schema.identifier("login"),
            }),
            prepared: MachineSpaces,
        }),
        revoke: method.mutation({
            title: t.context("action")`Revoke`,
            permission: "enroll",
            prepared: MachineEnrollment,
        }),

        /** Locate a space by its identifier or address in this machine's directory replica. */
        locate: method.query({
            title: t.context("action")`Locate`,
            permission: "read",
            input: schema.object({
                /** The space's identifier or address. */
                space: schema.union([schema.identifier("space"), SpaceAddress]),
            }),
            output: PlacementEndpoint,
        }),
        /** Read a signed-in person's spaces on the machine, refusing a person without them. */
        spaces: method.query({
            title: t.context("action")`Spaces`,
            permission: "read",
            input: schema.object({
                /** The signed-in person whose spaces they are. */
                login: schema.identifier("login"),
            }),
            output: MachineSpaces,
        }),
        /** Stop the machine process once the answer is sent. */
        stop: method.mutation({ title: t.context("action")`Stop`, permission: "stop" }),
        /** Run a command line on the machine as a client typed it, answering its outcome. */
        execute: method.mutation({
            title: t.context("action")`Execute`,
            permission: "execute",
            input: schema.object({
                /** The words after the program's name. */
                words: schema.array(schema.string()),
                /** The client's working directory. */
                directory: schema.string().min(1),
                /** The client's environment variables the command reads. */
                variables: schema.record(schema.string(), schema.string()),
            }),
            output: schema.object({
                /** The exit code. */
                code: schema.number().int(),
                /** The text written to standard output. */
                output: schema.string(),
                /** The text written to standard error. */
                errors: schema.string(),
            }),
        }),
    }),
);
