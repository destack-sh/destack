import { Condition } from "@destack/db";
import { Message } from "@destack/locale";
import { DeclarationName, defineKind, PackageVersion } from "@destack/package";
import { schema } from "@destack/schema";
import { ObjectTypeReference } from "@destack/sync";

/** One step of a journey, done at a count of objects. */
export const JourneyStep = Object.assign(
    schema
        .object({
            /** The journey-local name. */
            name: DeclarationName,
            /** What the person does, as a short imperative. */
            title: Message,
            /** What the step is for and how to do it. */
            description: Message,
            /** The action that does the step, absent for one done by hand in the app. */
            action: DeclarationName.exactOptional(),
            /** The type of the objects the step counts. */
            type: ObjectTypeReference,
            /** The condition the counted objects match. */
            where: Condition.schema.exactOptional(),
            /** How many objects complete the step. */
            count: schema.number().int().min(1),
        })
        .strict(),
    {
        /** Report whether a number of found objects completes the step. */
        isDone(step: JourneyStep, found: number): boolean {
            return found >= step.count;
        },
    },
);
/** One step of a journey. */
export type JourneyStep = schema.Infer<typeof JourneyStep>;

/** A list of an app's first steps. */
export const Journey = schema
    .object({
        /** The declaring package. */
        package: PackageVersion,
        /** The package-local name. */
        name: DeclarationName,
        /** The heading the person reads, such as "Plan your first project". */
        title: Message,
        /** What the journey achieves. */
        description: Message,
        /** The steps, in the order the person takes them. */
        steps: schema.array(JourneyStep).min(1),
    })
    .strict();
/** A journey. */
export type Journey = schema.Infer<typeof Journey>;

/** The journey declaration kind. */
export const JOURNEY_KIND = defineKind({ name: "journey", description: Journey });
