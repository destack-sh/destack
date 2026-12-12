import { type SimulationStep, simulationInteraction } from "@destack/environment/simulation";
import { defineInteraction, Interaction } from "@destack/scenario";
import { CallStep } from "@destack/object";
import { schema } from "@destack/schema";

/** A computer of a world scenario by its name, such as `laptop`. */
const ComputerName = schema.string().min(1);

/** An object type of a world's packages by name, such as `issue`. */
const ObjectName = schema.string().min(1);

/** A fixture package of the machine's tests by its directory name, such as `apps`. */
const FixtureName = schema.string().regex(/^[a-z][a-z0-9-]*$/u);

/** A person of a world by name: `owner`, or a member such as `member0`. */
const Person = schema.string().regex(/^(owner|member\d+)$/u);

/** A space by name, as it was created, such as `team-{n}`. */
const SpaceName = schema.string().min(1);

/** An installation by name, such as `apps`. */
const InstallationName = schema.string().min(1);

/** A machine action: computers, people, releases and spaces changing in the world. */
export const MachineAction = schema.union([
    // computers
    schema.object({
        /** Start a computer with the owner signed in: the home's, else one enrolled through it. */
        open: ComputerName,
    }),
    schema.object({
        /** Restart the home's computer, keeping its state, until it serves the home again. */
        restart: schema.object({}),
    }),

    // people
    schema.object({
        /** Sign a person in on the home computer by email, `{n}` the step's number. */
        signIn: schema.string().min(1),
    }),
    schema.object({
        /** Sign members in on the home computer, each following the objects on synced devices. */
        join: schema.object({
            /** The members. */
            members: schema.number().int().positive(),
            /** The devices of each member, each with its own replica, none to sign in only. */
            devices: schema.number().int().nonnegative(),
        }),
    }),
    schema.object({
        /** Connect more devices of a joined member, each following the objects. */
        connect: Person,
        /** The devices to connect. */
        devices: schema.number().int().positive(),
    }),

    // releases
    schema.object({
        /** Seed the platform on the home computer: the publisher, then the forge. */
        seed: schema.object({}),
    }),
    schema.object({
        /** Publish a fixture package's build as the platform's operator. */
        publish: FixtureName,
    }),
    schema.object({
        /** Install a fixture package in the owner's home, until the home applies it. */
        install: FixtureName,
        /** The installation's name, the fixture's by default. */
        name: InstallationName.exactOptional(),
    }),
    schema.object({
        /** Update an installation in the owner's home to a published release, until it applies. */
        update: InstallationName,
        /** The fixture package whose build it updates to, such as `apps-next`. */
        to: FixtureName,
    }),
    schema.object({
        /** Launch an installation's view in the owner's home as the owner until it loads. */
        launch: InstallationName,
        /** The view's name, such as `start`. */
        view: schema.string().min(1),
    }),

    // spaces
    schema.object({
        /** Create a space in the owner's account, waiting until the home computer serves it. */
        create: SpaceName,
    }),
    schema.object({
        /** Move a created space to a computer as its stepped-up owner, until it serves there. */
        move: SpaceName,
        /** The computer's name. */
        computer: ComputerName,
    }),
    schema.object({
        /** Invite a member to own a created space, as the owner. */
        invite: Person,
        /** The space. */
        space: SpaceName,
    }),
    schema.object({
        /** Accept a member's latest invitation as them. */
        accept: Person,
    }),

    // live objects
    schema.object({
        /** Send unstored events on an object of a type from a member's device to its holders. */
        broadcast: ObjectName,
        /** The object, as a call bound it, such as `$shape`. */
        on: schema.string().min(1),
        /** The member sending, such as `member0`. */
        as: Person,
        /** The event. */
        event: schema.jsonObject(),
        /** The events, sent one after another at the rate. */
        repeat: schema.number().int().positive(),
        /** The events a second of world time. */
        rate: schema.number().positive(),
    }),
    schema.object({
        /** Type into an object's text field, members at once, until its holders show it. */
        type: ObjectName,
        /** The object, as a call bound it, such as `$page`. */
        on: schema.string().min(1),
        /** The text field. */
        field: schema.string().min(1),
        /** The text each member types at the field's end. */
        text: schema.string().min(1),
        /** The members typing at once, from their first devices, the first ones by index. */
        members: schema.number().int().positive(),
    }),
]);
/** A machine action. */
export type MachineAction = schema.Infer<typeof MachineAction>;

/** A call of an object's method in the owner's home, a burst of calls at a rate when repeated. */
export const MachineCall = CallStep.extend({
    /** The person calling: `owner`, or a member such as `member0`. */
    as: Person,
    /** The calls, made one after another at the rate and settled once, one when absent. */
    repeat: schema.number().int().positive().exactOptional(),
    /** The calls a second of world time, back to back when absent. */
    rate: schema.number().positive().exactOptional(),
});
/** A call of an object's method in the owner's home. */
export type MachineCall = schema.Infer<typeof MachineCall>;

/** A step of the machine interaction: one its simulation takes, a call, or a machine action. */
export type MachineStep = SimulationStep | MachineCall | MachineAction;

/** An observation of a world: the objects of a type a host holds, or the whole world. */
export const MachineObservation = schema.union([
    schema.object({
        /** Count the objects of a type a host holds. */
        count: ObjectName,
        /** The host by name, such as `member0.device1`, the owner's home when absent. */
        on: schema.string().min(1).exactOptional(),
    }),
    schema.object({
        /** List every object of each computer's started spaces. */
        world: schema.object({
            /** The format: every row whole as JSON, or each type's summary table as text. */
            format: schema.enum(["json", "text"]),
        }),
    }),
]);
/** An observation of a world. */
export type MachineObservation = schema.Infer<typeof MachineObservation>;

/** The machine interaction: computers, people and time in a simulated universe. */
export const machineInteraction = Interaction.union("machine", [
    simulationInteraction,
    defineInteraction({
        name: "machine",
        step: schema.union([MachineCall, MachineAction]),
        observation: MachineObservation,
        globals: schema.object({}),
    }),
]);
