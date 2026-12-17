import type { Interaction } from "@destack/scenario";
import { schema } from "@destack/schema";

/** A node's name in a world. */
const NodeName = schema.string().min(1);

/** A step a simulation takes itself: moving its clock, or a fault of its network or nodes. */
const step = schema.union([
    schema.object({
        /** Wait some milliseconds, every timer firing on time. */
        wait: schema.number().nonnegative(),
    }),
    schema.object({
        /** Move the world's clock some milliseconds at once, as a sleeping laptop wakes. */
        jump: schema.number().nonnegative(),
    }),
    schema.object({
        /** Cut the network between two nodes, both ways. */
        partition: schema.tuple([NodeName, NodeName]),
    }),
    schema.object({
        /** Join two nodes again, or every pair when none are named. */
        heal: schema.union([schema.tuple([NodeName, NodeName]), schema.tuple([])]),
    }),
    schema.object({
        /** Cut a node off from every other, as a device going offline. */
        isolate: NodeName,
    }),
    schema.object({
        /** Join an isolated node to the network again. */
        rejoin: NodeName,
    }),
    schema.object({
        /** Crash a node, ending its work and breaking its connections. */
        crash: NodeName,
    }),
    schema.object({
        /** Set the faults every delivery meets: the share lost and the latency's range. */
        degrade: schema.object({
            /** The share of deliveries lost, none when absent. */
            drop: schema.number().min(0).max(1).exactOptional(),
            /** The range of each delivery's latency, none when absent. */
            delay: schema
                .object({
                    /** The least latency, in milliseconds. */
                    least: schema.number().nonnegative(),
                    /** The most latency, in milliseconds. */
                    most: schema.number().nonnegative(),
                })
                .exactOptional(),
        }),
    }),
    schema.object({
        /** Jump a node's clock by some milliseconds, back when negative, as a clock fault does. */
        bump: schema.object({
            /** The node. */
            node: NodeName,
            /** The milliseconds its clock jumps. */
            milliseconds: schema.number(),
        }),
    }),
]);

/** The verbs of a simulation's own steps, which a union of interactions checks. */
const VERBS: ReadonlySet<string> = new Set(
    step.options.flatMap((option) => Object.keys(option.shape)),
);

/** A step a simulation takes itself: moving its clock, or a fault of its network or nodes. */
export const SimulationStep = Object.assign(step, {
    /** Report whether a step is one a simulation takes itself. */
    is(value: unknown): value is SimulationStep {
        return (
            typeof value === "object" &&
            value !== null &&
            Object.keys(value).some((key) => VERBS.has(key))
        );
    },
});
/** A step a simulation takes itself. */
export type SimulationStep = schema.Infer<typeof step>;

/** The globals of a simulated world. */
export const SimulationGlobals = schema.object({
    /** The moment the world's clock starts at, with its offset, the run's own when absent. */
    start: schema.iso.datetime({ offset: true }).exactOptional(),
});
/** The globals of a simulated world. */
export type SimulationGlobals = schema.Infer<typeof SimulationGlobals>;

/** The interaction of simulations: their own steps and the world's globals, observing nothing. */
export const simulationInteraction: Interaction<SimulationStep, never, SimulationGlobals> =
    Object.freeze({
        name: "simulation",
        step: SimulationStep,
        observation: schema.never(),
        globals: SimulationGlobals,
        runtime: "any",
    });
