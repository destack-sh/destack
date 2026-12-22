import type { AccessContext } from "@destack/access";
import type { Package } from "../declare/package.ts";
import type { PackageHandler } from "./http.ts";
import type { RequestContext } from "./context.ts";
import type { PackageContext, ServerContext } from "../workload/workload.ts";
import type { ObjectType } from "../object/object.ts";
import type { RowShape, Shape } from "../replica/shape.ts";
import type { ExternalStorage } from "./external.ts";
import type { ResourceControllerOptions } from "./provisioned.ts";
import type { ObjectStore } from "./store.ts";
import type { BindingKind } from "../installation/bindable.ts";
import type { Crypto } from "@destack/environment";
import type { ControllerSet } from "@destack/db/database";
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

/** The jobs a store runs for each declaration of a kind, as the package defining it. */
export interface KindControl {
    /** The kind. */
    readonly kind: Pick<Kind, "read">;
    /** Build a declaration's jobs over the store's types. */
    readonly control: (
        store: ObjectStore,
        description: unknown,
    ) => Pick<ControllerSet, "controllers" | "projections">;
}

/** The code behind what a package's handle declares, mirroring the handle key for key. */
export type ImplementationInput<Handle extends ObjectPackage = ObjectPackage> = {
    /** The handle's object types with handlers; the others serve their declared defaults. */
    readonly objects?: readonly ObjectType[];
    /** The providers of the resource kinds the package provides to every space serving it. */
    readonly providers?: ResourceControllerOptions["providers"];
    /** The jobs of the declaration kinds the package defines, for each build declaring them. */
    readonly kinds?: readonly KindControl[];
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
export interface PackageImplementation {
    /** The implemented package. */
    readonly package: ObjectPackage;
    /** Read the package's code for an installation, or without one as a builtin or local code. */
    readonly definition: (context: PackageContext | undefined) => ImplementationInput;
    /** The providers of the resource kinds the package provides to every installation. */
    readonly providers: NonNullable<ImplementationInput["providers"]>;
    /** The kinds of objects the package lets every installation bind. */
    readonly bindingKinds: readonly BindingKind[];
}

/** Package implementations, as a module exports one by default. */
export const PackageImplementation = {
    /** Report whether a value is a package implementation, as server modules export. */
    is(value: unknown): value is PackageImplementation {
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
export type PackageServer =
    | {
          /** Serve the package as the store's builtin. */
          readonly kind: "builtin";
          /** The package's code. */
          readonly implementation: PackageImplementation;
          /** The build of the package. */
          readonly build: BuildReader;
          /** Open the dependency builds of its image. */
          readonly dependencies: () => Promise<readonly BuildReader[]>;
      }
    | {
          /** Serve the package as an installation. */
          readonly kind: "installation";
          /** The package's code. */
          readonly implementation: PackageImplementation;
          /** The installation, with its build. */
          readonly server: ServerContext;
      }
    | {
          /** Serve the package from its code alone, in a store describing no builds. */
          readonly kind: "local";
          /** The package's code. */
          readonly implementation: PackageImplementation;
      };

/** Implement a package from its code, or per installation from its context. */
export function implementPackage<const Handle extends ObjectPackage>(
    handle: Handle,
    definition:
        | ImplementationInput<Handle>
        | ((context: PackageContext) => ImplementationInput<Handle>),
): PackageImplementation {
    // serve a static definition, else build an installation's from its context
    const read = (context: PackageContext | undefined): ImplementationInput => {
        // serve a static definition as it is
        if (typeof definition !== "function") {
            return definition;
        }
        // refuse serving a per-installation definition as a builtin
        else if (context === undefined) {
            throw new TypeError(`package '${handle.name}' can only serve an installation`);
        }

        // refuse providers or bindingKinds that differ by installation
        const installed = definition(context);
        if (installed.providers !== undefined || installed.bindingKinds !== undefined) {
            throw new TypeError(
                `package '${handle.name}' must declare its providers and bindingKinds for every installation`,
            );
        }

        return installed;
    };
    return {
        package: handle,
        definition: read,
        providers: typeof definition === "function" ? [] : (definition.providers ?? []),
        bindingKinds: typeof definition === "function" ? [] : (definition.bindingKinds ?? []),
    };
}
