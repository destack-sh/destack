import { Digest, schema, Version } from "@destack/schema";
import { AWAITING_APPROVAL, PackageDirectory } from "@destack/object";
import { PackageBuild } from "@destack/package";
import { BuildSource } from "./build.ts";
import { ObjectReference } from "@destack/sync";
import { StackDefinition } from "../declare/index.ts";

/** A stack's evaluation: its export, arguments, placed settings and routes, and its definition. */
export const StackEvaluation = schema.object({
    /** The exported definition or parameterised function. */
    export: schema.string().min(1),
    /** Arguments for a parameterised definition. */
    parameters: schema.jsonObject(),
    /** The setting values of the space's stack the export read, none for another package's. */
    settings: schema.record(schema.string(), schema.json()),
    /** The routes of the space's stack the export read, none for another package's. */
    routes: schema.record(schema.string(), schema.jsonObject()),
    /** The evaluated stack definition. */
    definition: StackDefinition,
});
/** A stack's evaluation. */
export type StackEvaluation = schema.Infer<typeof StackEvaluation>;

/** A build an installation runs and what its revision records of it. */
export const ChosenBuild = schema.object({
    /** The space's build, absent for a release its apply records. */
    build: schema.identifier("build").exactOptional(),
    /** The digest of the build's image. */
    image: Digest,
    /** Where the build comes from, read late as builds import this module. */
    source: schema.lazy(() => BuildSource),
    /** The installable packages its build depends on, at the builds its image has. */
    dependencies: schema.array(PackageBuild),
    /** The state each declaration requires, such as main's tables, by name. */
    states: schema.record(schema.string(), Digest),
    /** The release of the build's package, which the next upgrade plans from. */
    release: Version,
    /** The build's declarations as a blob, which the next upgrade compares against. */
    declarations: Digest,
});
/** A build an installation runs and what its revision records of it. */
export type ChosenBuild = schema.Infer<typeof ChosenBuild>;

/** A stack's chosen build and its export's evaluation at its inputs. */
export const StackPreparation = schema.object({
    /** The build the stack runs. */
    chosen: ChosenBuild,
    /** The stack's evaluation at the build's image. */
    evaluation: StackEvaluation,
});
/** A stack's chosen build and its export's evaluation. */
export type StackPreparation = schema.Infer<typeof StackPreparation>;

/** What an installation's reconcile derives before its transaction. */
export const InstallationPreparation = schema.object({
    /** The installation's generation it read, which its write refuses once changed. */
    generation: schema.number().int().nonnegative(),
    /** The row its selection resolved to, null for the distribution's, absent while none. */
    resolved: schema.object({ version: ObjectReference.nullable() }).exactOptional(),
    /** The stack's preparation, absent for an application or without a build here. */
    stack: StackPreparation.exactOptional(),
});
/** What an installation's reconcile derives before its transaction. */
export type InstallationPreparation = schema.Infer<typeof InstallationPreparation>;

/** A build for the installation following it to deploy, with a stack's export and arguments. */
export const Submission = schema.object({
    /** The tag, release, reference or checkout row the installation runs, absent for the host's. */
    version: ObjectReference.exactOptional(),
    /** The package directory within a repository or checkout. */
    directory: PackageDirectory.exactOptional(),
    /** The succeeded build of the space to deploy. */
    build: schema.identifier("build"),
    /** The export the space evaluates and its arguments, absent for an application. */
    stack: StackEvaluation.pick({ export: true, parameters: true }).exactOptional(),
});
/** A build submitted to the installation following it. */
export type Submission = schema.Infer<typeof Submission>;

/** Why a stack applied its revision or waits, its failures recorded as Synced. */
export const StackReadiness = schema.enum([
    "Applied",
    "Applying",
    "WaitingForResources",
    AWAITING_APPROVAL,
]);
/** Why a stack applied its revision or waits, its failures recorded as Synced. */
export type StackReadiness = schema.Infer<typeof StackReadiness>;
