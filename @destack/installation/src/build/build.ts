import { SECRET_KIND } from "../declare/index.ts";
import {
    Sandbox,
    ComputeDefinition,
    HOST_SANDBOX,
    type DeclarationDescription,
    PackageModule,
} from "@destack/package";
import type {
    BuildExtension,
    Compilation,
    Bundle,
    OutputDescription,
    Plugin,
} from "@destack/package/build";
import { DeclarationReference } from "@destack/package/declare";
import { WorkloadDefinition, WorkloadDescription } from "@destack/package/manifest";
import type { ServerRuntime } from "@destack/package/runtime";
import { WORKLOAD_KIND, WorkloadModule } from "@destack/object/workload";
import { HANDLER_KIND, PACKAGE_KIND } from "@destack/object";
import { InstallationError } from "../error/index.ts";
import { HANDLER_WORKLOAD } from "../workload/handler.ts";

/** The prefix of the generated modules running each workload. */
const PREFIX = "virtual:@destack/installation/workload/";

/** Run each package workload in its own Bun process or Durable Object as its machine starts it. */
export const stackBuild: BuildExtension = {
    compile(compilation) {
        // emit one entry per workload
        const workloads = runnable(compilation);
        for (const workload of workloads) {
            compilation.entry(workload.entrypoint, `${PREFIX}${workload.name}`);
        }

        return [workloadPlugin(workloads)];
    },
    describeOutput(compilation, bundle) {
        // describe each declared workload by the declarations its entry imports, and the handler workload by its own
        const workloads: Record<string, WorkloadDescription> = {};
        for (const workload of runnable(compilation)) {
            workloads[workload.name] =
                workload.name === HANDLER_WORKLOAD
                    ? describeHandlers(workload, compilation)
                    : describe(workload, compilation, bundle);
        }

        return { workloads } satisfies OutputDescription;
    },
};

/** A workload an output runs, with the generated module running it. */
interface Runnable {
    /** The workload's name. */
    readonly name: string;
    /** The package entrypoint running it. */
    readonly entrypoint: string;
    /** The workload's definition, as its declaration describes it. */
    readonly definition: unknown;
    /** The generated module running it. */
    readonly code: string;
}

/** List the workloads a server output runs: the package's own, and one running its handlers. */
function runnable(compilation: Compilation): Runnable[] {
    // run workloads only in Bun and workerd outputs
    const { runtime } = compilation;
    if (runtime !== "bun" && runtime !== "workerd") {
        return [];
    }

    // import every resource and secret the package declares
    const declarations = owned(compilation);
    const bound = declarations.filter(
        ({ kind, package: { id }, provisioned }) =>
            provisioned === true || SECRET_KIND.is(kind, id),
    );
    const resources = bound.map((declaration) => ({
        name: declaration.name,
        module: compilation.locate(declaration),
    }));

    // run each declared workload, refusing one under the handler workload's name
    const declared = declarations.filter(({ kind, package: { id } }) => WORKLOAD_KIND.is(kind, id));
    if (declared.some((workload) => workload.name === HANDLER_WORKLOAD)) {
        throw InstallationError.of(
            "DEFINITION_INVALID",
            `workload name '${HANDLER_WORKLOAD}' is invalid: reserved for a package's handlers`,
        );
    }
    const workloads = declared.map((workload) => ({
        name: workload.name,
        entrypoint: `./workload/${workload.name}`,
        definition: workload.description,
        code: WorkloadModule.write(
            [WorkloadModule.import(compilation.locate(workload), "workload")],
            "workload",
            resources,
            runtime,
        ),
    }));

    // run the handlers of the package's object types
    const handlers = handlerWorkload(compilation, declarations, runtime);

    return handlers === undefined ? workloads : [...workloads, handlers];
}

/** Derive the workload running the handlers of the package's object types, if any. */
function handlerWorkload(
    compilation: Compilation,
    declarations: readonly DeclarationDescription[],
    runtime: ServerRuntime,
): Runnable | undefined {
    // derive none for a package without handlers
    const handlers = declarations.filter(({ kind, package: { id } }) => HANDLER_KIND.is(kind, id));
    if (handlers.length === 0) {
        return undefined;
    }

    // start the handlers' server over the types the package serves
    const packages = declarations.filter(({ kind, package: { id } }) => PACKAGE_KIND.is(kind, id));
    const handling = handlers.map((_, index) => `handler${index}`).join(", ");
    const serving = packages.map((_, index) => `package${index}`).join(", ");
    const code = WorkloadModule.write(
        [
            'import { defineWorkload, serveHandlers } from "@destack/installation/workload";',
            PackageModule.import(compilation.package.id),
            ...handlers.map((declaration, index) =>
                WorkloadModule.import(compilation.locate(declaration), `handler${index}`),
            ),
            ...packages.map((declaration, index) =>
                WorkloadModule.import(compilation.locate(declaration), `package${index}`),
            ),
            `const workload = defineWorkload({ name: ${JSON.stringify(HANDLER_WORKLOAD)}, start: serveHandlers([${handling}], [${serving}]) }, { package: ${PackageModule.binding} });`,
        ],
        "workload",
        [],
        runtime,
    );

    return {
        name: HANDLER_WORKLOAD,
        entrypoint: `./workload/${HANDLER_WORKLOAD}`,
        definition: { name: HANDLER_WORKLOAD },
        code,
    };
}

/** Describe the handler workload, which imports neither resources nor secrets. */
function describeHandlers(workload: Runnable, compilation: Compilation): WorkloadDescription {
    return WorkloadDescription.parse({
        kind: "handler",
        entrypoint: workload.entrypoint,
        packages: [],
        resources: [],
        secrets: [],
        compute: ComputeDefinition.merge(),
        sandbox: Sandbox.select(compilation.sandbox, []),
    });
}

/** Describe a workload by the declarations its entry imports and its compute settings. */
function describe(
    workload: Runnable,
    compilation: Compilation,
    bundle: Bundle,
): WorkloadDescription {
    // select the resources and secrets the workload imports, and the package's own handles
    const selections: Record<"resources" | "secrets" | "packages", DeclarationReference[]> = {
        resources: [],
        secrets: [],
        packages: [],
    };
    const seen = new Set<string>();
    for (const declaration of bundle.declarations(workload.entrypoint)) {
        const owner = declaration.symbol.package;
        const { kind, package: defining } = declaration;
        const selected =
            declaration.provisioned === true
                ? selections.resources
                : SECRET_KIND.is(kind, defining.id)
                  ? selections.secrets
                  : PACKAGE_KIND.is(kind, defining.id) && owner.id === compilation.package.id
                    ? selections.packages
                    : undefined;
        if (selected === undefined) {
            continue;
        }

        // refuse a declaration its package declares twice
        const key = `${owner.id}:${declaration.kind}:${declaration.name}`;
        if (seen.has(key)) {
            throw InstallationError.of(
                "DEFINITION_INVALID",
                `declaration '${key}' is invalid: a duplicate`,
            );
        }
        seen.add(key);
        selected.push(DeclarationReference.of({ package: owner, name: declaration.name }));
    }

    // grant the workload the package's sandbox abilities it lists
    const definition = WorkloadDefinition.parse(workload.definition);

    return WorkloadDescription.parse({
        kind: "call",
        entrypoint: workload.entrypoint,
        packages: selections.packages,
        resources: selections.resources,
        secrets: selections.secrets,
        compute: ComputeDefinition.merge(definition.compute),
        sandbox: Sandbox.select(
            compilation.sandbox,
            definition.sandbox ??
                HOST_SANDBOX.filter((name) => compilation.sandbox[name] !== undefined),
        ),
    });
}

/** Resolve and load the generated module running each workload. */
function workloadPlugin(workloads: readonly Runnable[]): Plugin {
    return {
        name: "@destack/installation",
        resolveId: {
            filter: { id: new RegExp(`^${RegExp.escape(PREFIX)}`, "u") },
            handler: (id) => `\0${id}`,
        },
        load: {
            filter: { id: new RegExp(`^\\0${RegExp.escape(PREFIX)}`, "u") },
            handler: (id) =>
                workloads.find((workload) => `\0${PREFIX}${workload.name}` === id)?.code,
        },
    };
}

/** Select the package's own declarations. */
function owned(compilation: Compilation): DeclarationDescription[] {
    return compilation.declarations.filter(
        (declaration) => declaration.symbol.package.id === compilation.package.id,
    );
}
