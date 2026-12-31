import type { AccessContext } from "@destack/access";
import type { Package } from "../declare/package.ts";
import type { PackageHandler } from "./http.ts";
import type { RequestContext } from "./context.ts";
import type { PackageContext, ServerContext } from "../workload/workload.ts";
import type { ObjectHandler } from "../declare/handler.ts";
import type { ObjectServer, ObjectType } from "../object/object.ts";
import type { RowShape, Shape } from "../replica/shape.ts";
import type { ExternalStorage } from "./external.ts";
import type { ResourceControllerOptions } from "./provisioned.ts";
import type { ObjectStore } from "./store.ts";
import type { BindingKind } from "../installation/bindable.ts";
import type { Crypto } from "@destack/environment";
import { ControlLoop } from "@destack/db/database";
import { ObjectController, type ObjectControllerSet } from "../object/controller.ts";
import { type Kind, PackageVersion } from "@destack/package";
import { type BuildReader, MemoryBuild, type MemoryDeclaration } from "@destack/package/manifest";
import { ACTION_KIND } from "../declare/description.ts";
import { OBJECT_KIND, ObjectDescription } from "../object/description.ts";

/** Answer a request below a mount's path over the package's store, as the authorized caller. */
export type MountFetch = (
    request: Request,
    caller: AccessContext,
    context: RequestContext,
    store: ObjectStore,
) => Promise<Response>;

/** A package handle whose objects are object types, as a store serves them. */
export type ObjectPackage = Package & {
    /** The object types the package declares, by name. */
    readonly objects: Readonly<Record<string, ObjectType>>;
};

/** Packages of object types, as stores serve them. */
export const ObjectPackage = {
    /** List a package's object types and actions as its build declares them. */
    declarations(handle: ObjectPackage): MemoryDeclaration[] {
        return [
            ...Object.values(handle.objects).map((type) => ({
                ...OBJECT_KIND.identity,
                name: type.name,
                description: ObjectDescription.of(type),
            })),
            ...Object.values(handle.actions).map((action) => ({
                ...ACTION_KIND.identity,
                name: action.name,
                description: action.describe(),
            })),
        ];
    },

    /** Write a package's build in memory with its object types and actions. */
    async build(handle: ObjectPackage, crypto: Crypto): Promise<BuildReader> {
        return await MemoryBuild.of(
            PackageVersion.of(handle),
            ObjectPackage.declarations(handle),
            crypto,
        );
    },
};

/** The code behind what a package's handle declares, mirroring the handle key for key. */
export type PackageImplementation<Handle extends ObjectPackage = ObjectPackage> = {
    /** The handle's object types with handlers; the others serve their declared defaults. */
    readonly objects?: readonly ObjectType[];
    /** The providers of the resource kinds the package provides to every space serving it. */
    readonly providers?: ResourceControllerOptions["providers"];
    /** The jobs of the declaration kinds the package defines, for each build declaring them. */
    readonly kinds?: readonly {
        /** The kind. */
        readonly kind: Pick<Kind, "read">;
        /** Build a declaration's jobs over the store's types. */
        readonly controllers: (
            store: ObjectStore,
            description: unknown,
        ) => Pick<ObjectControllerSet, "controllers" | "projections">;
    }[];
    /** The kinds of objects the package lets installations bind, such as secrets. */
    readonly bindingKinds?: readonly BindingKind[];
    /** The types the package's code follows, beside the ones its package declares. */
    readonly follows?: readonly ObjectType[];
    /** The shapes the package's code follows: fixed, or one per row of its own types. */
    readonly shapes?: readonly (Shape | RowShape)[];
    /** The files with the package's external objects. */
    readonly external?: ExternalStorage;
    /** The package's access decisions beside its objects'. */
    readonly access?: PackageHandler["access"];
    /** The headers every response of the package includes. */
    readonly responseHeaders?: PackageHandler["responseHeaders"];
} & (string extends keyof Handle["mounts"]
    ? {
          /** The answer of each mount the package declares, by name. */
          readonly mounts?: Readonly<Record<string, MountFetch>>;
      }
    : Handle["mounts"] extends Readonly<Record<string, never>>
      ? { readonly mounts?: never }
      : {
            /** The answer of each mount the handle declares, by name. */
            readonly mounts: { readonly [Name in keyof Handle["mounts"]]: MountFetch };
        });

/** A package's server code, as its module exports it by default. */
export interface PackageServer {
    /** The implemented package. */
    readonly package: ObjectPackage;
    /** Read the package's code for an installation, or without one as a builtin or local code. */
    readonly definition: (context: PackageContext | undefined) => PackageImplementation;
    /** The providers of the resource kinds the package provides to every installation. */
    readonly providers: NonNullable<PackageImplementation["providers"]>;
    /** The kinds of objects the package lets every installation bind. */
    readonly bindingKinds: readonly BindingKind[];
}

/** Package servers, as a module exports one by default. */
export const PackageServer = {
    /** Report whether a value is a package server, as server modules export. */
    is(value: unknown): value is PackageServer {
        return (
            typeof value === "object" &&
            value !== null &&
            "package" in value &&
            "definition" in value &&
            typeof value.definition === "function"
        );
    },
};

/** A package's code as a store serves it: as a builtin, an installation, or local code. */
export type PackageSource =
    | {
          /** Serve the package as the store's builtin. */
          readonly kind: "builtin";
          /** The package's code. */
          readonly implementation: PackageServer;
          /** The build of the package. */
          readonly build: BuildReader;
          /** Open the dependency builds of its image. */
          readonly dependencies: () => Promise<readonly BuildReader[]>;
      }
    | {
          /** Serve the package as an installation. */
          readonly kind: "installation";
          /** The package's code. */
          readonly implementation: PackageServer;
          /** The installation, with its build. */
          readonly server: ServerContext;
      }
    | {
          /** Serve the package from its code alone, in a store describing no builds. */
          readonly kind: "local";
          /** The package's code. */
          readonly implementation: PackageServer;
      };

/** A package's object types with literal names, leaving out one whose name is any string. */
type NamedObjects<Objects> = {
    [Name in keyof Objects as string extends Name ? never : Name]: Objects[Name];
};

/** The server code of a package's object types, by the names its handle declares them under. */
type ObjectServers<Objects extends Readonly<Record<string, ObjectType>>> = [
    keyof NamedObjects<Objects>,
] extends [never]
    ? Readonly<Record<string, ObjectServer | undefined>>
    : {
          readonly [Name in keyof NamedObjects<Objects>]?: ObjectServer<Objects[Name & string]>;
      };

/** What a package's server adds to its handle, over the handlers of its object types. */
export type ServerDefinition<Handle extends ObjectPackage = ObjectPackage> = Omit<
    PackageImplementation<Handle>,
    "objects"
> & {
    /** The handlers of the package's object types. */
    readonly handlers?: readonly ObjectHandler[];
    /** The code of the package's object types that only its server runs, by name. */
    readonly objects?: ObjectServers<Handle["objects"]>;
    /** The types with code from elsewhere: a workflow's, a protocol's or a resource kind's. */
    readonly types?: readonly ObjectType[];
};

/** Define a package's server, or each installation's from its context. */
export function defineServer<const Handle extends ObjectPackage>(
    handle: Handle,
    definition: ServerDefinition<Handle> | ((context: PackageContext) => ServerDefinition<Handle>),
): PackageServer;
/** Define a package's server, attaching its handlers and server code to its object types. */
export function defineServer(
    handle: ObjectPackage,
    definition: ServerDefinition | ((context: PackageContext) => ServerDefinition),
): PackageServer {
    // implement the package's types
    const implement = ({
        handlers = [],
        objects = {},
        types = [],
        ...rest
    }: ServerDefinition): PackageImplementation => ({
        ...rest,
        objects: [...implementTypes(handle, handlers, objects), ...types].map(requireNames),
    });

    // serve every installation from one definition
    if (typeof definition !== "function") {
        const implementation = implement(definition);

        return {
            package: handle,
            definition: () => implementation,
            providers: implementation.providers ?? [],
            bindingKinds: implementation.bindingKinds ?? [],
        };
    }

    // else read each installation's own
    return {
        package: handle,
        definition: (context) => {
            // refuse serving an installation's definition as a builtin
            if (context === undefined) {
                throw new TypeError(`package '${handle.name}' can only serve an installation`);
            }

            // refuse providers or bindingKinds that differ by installation
            const implementation = implement(definition(context));
            if (
                implementation.providers !== undefined ||
                implementation.bindingKinds !== undefined
            ) {
                throw new TypeError(
                    `package '${handle.name}' must declare its providers and bindingKinds for every installation`,
                );
            }

            return implementation;
        },
        providers: [],
        bindingKinds: [],
    };
}

/** Serve the types of a package that have a handler or server code. */
function implementTypes(
    handle: ObjectPackage,
    handlers: readonly ObjectHandler[],
    servers: Readonly<Record<string, ObjectServer | undefined>>,
): ObjectType[] {
    // refuse code of a type the package does not declare
    const types = Object.entries(handle.objects);
    const strays = [
        ...handlers
            .filter(({ object }) => !types.some(([, type]) => type.same(object)))
            .map(({ object }) => object.name),
        ...Object.keys(servers).filter((name) => !Object.hasOwn(handle.objects, name)),
    ];
    if (strays.length > 0) {
        throw new TypeError(
            `server of '${handle.name}' is invalid: does not declare object '${strays.join("', '")}'`,
        );
    }

    return types.flatMap(([name, type]) => {
        // leave out a type without code
        const handler = handlers.find(({ object }) => object.same(type));
        const server = servers[name];
        if (server === undefined) {
            return handler === undefined ? [] : requireCode(handler.object);
        } else if (handler === undefined) {
            return requireCode(type.implement(server));
        }

        // refuse a phase with code in both, which would run twice
        const { phases } = type.implement({ methods: server.methods ?? {} });
        for (const [method, listed] of Object.entries(handler.object.phases)) {
            const twice = listed.find((phase) => phases[method]?.includes(phase) === true);
            if (twice !== undefined) {
                throw new TypeError(
                    `server of '${type.name}' is invalid: its handler has phase '${twice}' of '${method}' too`,
                );
            }
        }

        return requireCode(handler.object.implement(server));
    });
}

/** Require the names a type's controllers read, so a wrong one fails its package alone. */
function requireNames(type: ObjectType): ObjectType {
    for (const controller of type.controllers) {
        ControlLoop.check(ObjectController.trigger(type, controller));
    }

    return type;
}

/** Require the code of each custom method of a type that has code. */
function requireCode(type: ObjectType): ObjectType {
    const bare = Object.entries(type.methods).find(
        ([, method]) => method.kind === "custom" && method.handler === undefined,
    );
    if (bare !== undefined) {
        throw new TypeError(
            `server of '${type.name}' is invalid: method '${bare[0]}' does not have code`,
        );
    }

    return type;
}
