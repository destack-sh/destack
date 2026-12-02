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
import { WORKLOAD_KIND, WorkloadModule } from "@destack/object/workload";
import { PACKAGE_KIND, PackageDescription } from "@destack/object";
import { StackError } from "../error/index.ts";
import { HOOK_WORKLOAD } from "../workload/hook.ts";

/** The prefix of the generated modules running each workload. */
const PREFIX = "virtual:@destack/stack/workload/";

/** The binding of the package the hook workload imports from its release module. */
const PACKAGE_BINDING = "destackPackage";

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
    describe(compilation, bundle) {
        // describe each declared workload by the declarations its entry imports, and the hook workload by its own
        const workloads: Record<string, WorkloadDescription> = {};
        for (const workload of runnable(compilation)) {
            workloads[workload.name] =
                workload.name === HOOK_WORKLOAD
                    ? describeHooks(workload, compilation)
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

/** List the workloads a server output runs: the package's own, and one serving its hooks on Bun. */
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

    // run each declared workload, refusing one under the hook workload's name
    const declared = declarations.filter(({ kind, package: { id } }) => WORKLOAD_KIND.is(kind, id));
    if (declared.some((workload) => workload.name === HOOK_WORKLOAD)) {
        throw StackError.of(
            "DEFINITION_INVALID",
            `workload name '${HOOK_WORKLOAD}' is invalid: reserved for a package's hook workload`,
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

    // serve the hooks of the types the package routes with code, in a Bun sandbox
    const hooks = runtime === "bun" ? hookRunnable(compilation, declarations) : undefined;

    return hooks === undefined ? workloads : [...workloads, hooks];
}

/** Derive the workload serving the hooks of the types a package routes, if any. */
function hookRunnable(
    compilation: Compilation,
    declarations: readonly DeclarationDescription[],
): Runnable | undefined {
    // derive none for a package routing no types with code
    const hooked = declarations.filter(hasHooks);
    if (hooked.length === 0) {
        return undefined;
    }

    // start the hooks' server over the package's routes
    const routing = hooked.map((_, index) => `routing${index}`).join(", ");
    const code = WorkloadModule.write(
        [
            'import { defineWorkload, serveHooks } from "@destack/stack/workload";',
            PackageModule.import(compilation.package.id, PACKAGE_BINDING),
            ...hooked.map((declaration, index) =>
                WorkloadModule.import(compilation.locate(declaration), `routing${index}`),
            ),
            `const workload = defineWorkload({ name: ${JSON.stringify(HOOK_WORKLOAD)}, start: serveHooks([${routing}]) }, { package: ${PACKAGE_BINDING} });`,
        ],
        "workload",
        [],
        "bun",
    );

    return {
        name: HOOK_WORKLOAD,
        entrypoint: `./workload/${HOOK_WORKLOAD}`,
        definition: { name: HOOK_WORKLOAD },
        code,
    };
}

/** Decide whether a declaration is a package handle routing types with code. */
function hasHooks(declaration: DeclarationDescription): boolean {
    if (declaration.kind !== "package") {
        return false;
    }
    const { objects } = PackageDescription.parse(declaration.description);

    return Object.values(objects).some((routed) => Object.keys(routed.hooks).length > 0);
}

/** Describe the hook workload: serving hooks, with no packages, bindings or sandbox abilities. */
function describeHooks(workload: Runnable, compilation: Compilation): WorkloadDescription {
    return WorkloadDescription.parse({
        kind: "hook",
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
            throw StackError.of(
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
        name: "@destack/stack",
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
