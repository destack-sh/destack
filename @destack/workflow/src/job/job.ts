import type { Message } from "@destack/locale";
import { DeclarationName, ModuleMetadata } from "@destack/package";
import type { Declaration } from "@destack/package/declare";
import type { ServerRuntime } from "@destack/package/runtime";
import type { schema } from "@destack/schema";

/** What a job declares: its name, title, input and output schemas, and optional runtime. */
export interface JobDefinition<Input, Output> {
    /** The job's name, unique among the package's declarations. */
    readonly name: string;
    /** The job's name as people read it. */
    readonly title: Message;
    /** The schema of a job's input. */
    readonly input: schema.Schema<Input>;
    /** The schema of a job's output. */
    readonly output: schema.Schema<Output>;
    /** The runtime required on the runner machine executing this job, absent for any. */
    readonly runtime?: ServerRuntime;
}

/** A declared job a package can place on a runner machine. */
export interface Job<Input = unknown, Output = unknown> extends Declaration {
    /** The declaration kind. */
    readonly kind: "job";
    /** The job's name within its package. */
    readonly name: string;
    /** The job's name as people read it. */
    readonly title: Message;
    /** The schema of a job's input. */
    readonly input: schema.Schema<Input>;
    /** The schema of a job's output. */
    readonly output: schema.Schema<Output>;
    /** The runtime required on the runner machine, absent for any. */
    readonly runtime: ServerRuntime | undefined;
    /** Bind this job declaration to its handler implementation. */
    readonly implement: <Context>(
        run: (input: Input, context: Context) => Promise<Output>,
    ) => JobImplementation<Input, Output, Context>;
}

/** A job declaration bound to its handler implementation. */
export interface JobImplementation<Input = unknown, Output = unknown, Context = unknown> {
    /** The job declaration this implementation serves. */
    readonly job: Job<Input, Output>;
    /** Run the job from its parsed input to its output. */
    readonly run: (input: Input, context: Context) => Promise<Output>;
}

/** Declare a job: its input and output schemas, title, and optional runtime requirement. */
export function defineJob<Input, Output>(
    definition: JobDefinition<Input, Output>,
    module?: ModuleMetadata,
): Job<Input, Output> {
    // stamp the declaring package and validate the declaration name
    const owner = ModuleMetadata.require(module, "defineJob").package;
    const name = DeclarationName.parse(definition.name);

    // build the job declaration bound to its package
    const declared: Job<Input, Output> = {
        kind: "job",
        package: owner,
        name,
        title: definition.title,
        input: definition.input,
        output: definition.output,
        runtime: definition.runtime,
        implement: (run) => ({ job: declared, run }),
    };

    return declared;
}
