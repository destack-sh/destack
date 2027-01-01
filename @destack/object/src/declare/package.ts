import { ErrorFamily, type ReasonDeclarations } from "@destack/error";
import type { Table } from "@destack/db";
import {
    DeclarationName,
    ModuleMetadata,
    PACKAGE,
    PackageVersion,
    PackageError,
} from "@destack/package";
import type { Declaration, ResourceRequirement } from "@destack/package/declare";
import { mapValues, Version } from "@destack/schema";
import type { Message } from "@destack/locale";
import { IconName } from "@destack/icon";
import { Hue } from "@destack/style";
import { Capability, MAIN_CAPABILITY, MountPath } from "./description.ts";
import type { Action } from "./action.ts";
import type { ProcedureRouter } from "../procedure/index.ts";
import { GrantDeclaration, OWN_OBJECT, type PermissionSet, type Policy } from "@destack/access";
import { ObjectTypeReference } from "@destack/sync";
import { ResourceDeclaration } from "@destack/resource";
import { type CamelCase, Casing } from "../object/name.ts";
import { layout } from "../presentation/object/layout.ts";
import { screen } from "../presentation/object/screen.ts";
import { property } from "../property/property.ts";
import { template } from "../template/template.ts";
import { ObjectType } from "../object/object.ts";
import { presentableTrait } from "../trait/presentable.ts";
import { tracked } from "../trait/tracked.ts";
import { Shareable } from "../trait/shareable.ts";
import { accessRequest } from "../access/ask.ts";
import { favorite } from "../favorite/favorite.ts";

/** A package's error family. */
export type PackageErrors = Pick<
    ErrorFamily<ReasonDeclarations>,
    "domain" | "describe" | "description"
>;

/** A package's handler of a protocol others define, at a path below the package's path. */
export interface MountDeclaration extends Declaration {
    /** The path below the package's path the mount answers, such as /npm. */
    readonly path: `/${string}`;
    /** The principal types whose callers the mount answers, its installation alone, or anyone. */
    readonly callers?: readonly ObjectTypeReference[] | "self";
}

/** An object type's declaration, with its derived procedures. */
export interface ObjectDeclaration {
    /** The package declaring it. */
    readonly package: { readonly name: string };
    /** Its name within its package. */
    readonly name: string;
    /** Its declaring package and name. */
    readonly typeReference: ObjectTypeReference;
    /** The declaration's procedures. */
    readonly procedures: ProcedureRouter;
    /** Require its members and traits valid, as describing or serving it does. */
    readonly requireValid: () => void;
    /** Every permission roles may grant on its objects, in the scope a grant on them applies. */
    readonly permissionSet: PermissionSet;
    /** Whether its objects can be saved as templates. */
    readonly isTemplated: boolean;
}

/** A view of a package. */
export interface PackageView extends Declaration {
    /** The object types the view reads and changes. */
    readonly objects: readonly Pick<ObjectDeclaration, "typeReference">[];
    /** The permissions the view's pages ask for. */
    readonly permissions: GrantDeclaration;
}

/** How people recognise a package: its title, description, icon and color. */
export interface PackageIdentity {
    /** The package's name as people read it, such as on its app's tile and in a launcher. */
    readonly title: Message;
    /** What the package does, in one sentence, such as under its title when installing it. */
    readonly description: Message;
    /** The icon its app's tile draws, such as `calendar`. */
    readonly icon: IconName;
    /** The hue its app's tile draws on, such as `blue`. */
    readonly color: Hue;
}

/** What a package declares: its objects, views and mounts, and what its installations bind. */
export interface PackageOptions {
    /** The object types the package serves, each routed by its name. */
    readonly objects?: readonly ObjectDeclaration[];
    /** The tables the package stores below its objects, such as protocol records. */
    readonly tables?: readonly Table[];
    /** The other packages whose objects and mounts the package serves, such as a registry. */
    readonly protocols?: readonly Package[];
    /** The views the package offers. */
    readonly views?: readonly PackageView[];
    /** The actions the package declares: its objects' method calls, and its views' operations. */
    readonly actions?: readonly Action[];
    /** The mounts serving protocols others define below the package. */
    readonly mounts?: readonly MountDeclaration[];
    /** The resources the package uses and the secrets it reads. */
    readonly resources?: readonly (ResourceRequirement | Declaration)[];
    /** What its installations can do, each with its name and what it needs. */
    readonly capabilities?: readonly (Capability & { readonly name: string })[];
    /** The reasons the package fails with, which its manifest lists. */
    readonly errors?: PackageErrors;
    /** The oldest caller release the package serves, every release when absent. */
    readonly since?: Version;
}

/** A package's handle: its identity, what callers address, and what its installations bind. */
export interface Package<Options extends PackageOptions = PackageOptions> extends PackageVersion {
    /** The oldest caller release the package serves, every release when absent. */
    readonly since?: Version;
    /** The procedures its objects derive, by route name. */
    readonly router: PackageRouter<Options>;
    /** The object types the package serves, by their names in camel case. */
    readonly objects: ByRoute<Options["objects"]>;
    /** The tables the package stores below its objects, such as protocol records. */
    readonly tables: readonly Table[];
    /** The other packages whose objects and mounts the package serves, such as a registry. */
    readonly protocols: readonly Package[];
    /** The views the package offers, by name. */
    readonly views: ByName<Options["views"]>;
    /** The actions the package declares, by name. */
    readonly actions: ByName<Options["actions"]>;
    /** The mounts serving protocols others define below the package, by name. */
    readonly mounts: ByName<Options["mounts"]>;
    /** The resources the package uses, by name. */
    readonly resources: Keyed<ResourceOf<ElementOf<Options["resources"]>>>;
    /** The secrets the package reads, by name. */
    readonly secrets: Keyed<
        Exclude<ElementOf<Options["resources"]>, ResourceOf<ElementOf<Options["resources"]>>>
    >;
    /** What its installations can do, by name, its main capability among them. */
    readonly capabilities: Readonly<Record<string, Capability>>;
    /** The reasons the package fails with. */
    readonly errors: PackageErrors;
}

/** A package's declarations of one kind, keyed by their names, none when it lists none. */
type ByName<List> = List extends readonly { readonly name: string }[]
    ? Keyed<List[number]>
    : Readonly<Record<string, never>>;

/** The declarations a package lists of one kind, none when it leaves the kind out. */
type ElementOf<List> = List extends readonly (infer Each)[] ? Each : never;

/** The listed declarations whose kind providers may provision, which bind as resources. */
type ResourceOf<Each> = Each extends { readonly kind: { readonly provisioned: infer Provisioned } }
    ? [Provisioned] extends [undefined]
        ? never
        : Each
    : never;

/** Declarations keyed by their names. */
type Keyed<Each extends { readonly name: string }> = {
    readonly [Named in Each as Named["name"]]: Named;
};

/** A package's object types keyed by their names in camel case, none when it lists none. */
type ByRoute<List> = List extends readonly ObjectDeclaration[]
    ? {
          readonly [Each in List[number] as RouteOf<Each>]: Each;
      } & (string extends List[number]["name"] ? Readonly<Record<string, List[number]>> : {})
    : Readonly<Record<string, never>>;

/** The route an object type's literal name gives it, none for a name typed as any string. */
type RouteOf<Each extends { readonly name: string }> = string extends Each["name"]
    ? never
    : CamelCase<Each["name"]>;

/** The router a package's objects derive. */
export type PackageRouter<Options extends PackageOptions> = Extract<
    Options["objects"] extends readonly ObjectDeclaration[]
        ? {
              readonly [Each in Options["objects"][number] as RouteOf<Each>]: Each["procedures"];
          }
        : {},
    ProcedureRouter
>;

/** Declare the handle of the package the module belongs to, with how people recognise it. */
export function definePackage<const Options extends PackageOptions>(
    options: Options & PackageIdentity,
    module?: ModuleMetadata,
): Package<Options> & PackageIdentity {
    // build the handle with the identity, its icon and color checked by their shapes
    const owner = PackageVersion.parse(ModuleMetadata.require(module, "definePackage").package);

    // refuse to request the package's own types of the space
    const own = (options.capabilities ?? [])
        .flatMap(({ grants }) => grants?.space?.space ?? [])
        .find(({ packageId }) => packageId === owner.id);
    if (own !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `request '${own.type}.${own.name}' is invalid: '${owner.name}' declares its type`,
        );
    }

    return handleOf(owner, options, options.description, {
        title: options.title,
        description: options.description,
        icon: IconName.parse(options.icon),
        color: Hue.parse(options.color),
    });
}

/** The handles packages declare, and the ones hosts rebuild from installed descriptions. */
export const Package = {
    /** Build a package's handle from its version and what it declares. */
    of<const Options extends PackageOptions>(
        owner: PackageVersion,
        options: Options,
    ): Package<Options> {
        return handleOf(owner, options, undefined, {});
    },
};

/** Build a package's handle from its version, declarations, main reason and identity. */
function handleOf<const Options extends PackageOptions, Identity extends object>(
    owner: PackageVersion,
    options: Options,
    reason: Message | undefined,
    identity: Identity,
): Package<Options> & Identity {
    // key what the package lists by name, each kind it leaves out empty, its resources apart from its secrets
    const listed = options.resources ?? [];
    const objects = byRoute(options.objects ?? []);
    const views = byName(options.views ?? []);
    const actions = byName(options.actions ?? []);
    const mounts = byName(options.mounts ?? []);
    const bound = Object.values(byName(listed));
    const resources = byName(bound.filter((each) => isProvisioned(each)));
    const secrets = byName(bound.filter((each) => !isProvisioned(each)));

    // refuse an object type another package defines, by its package's name
    const foreign = Object.values(objects).find((object) => object.package.name !== owner.name);
    if (foreign !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `object '${foreign.name}' is invalid: listed by '${owner.name}', served by '${foreign.package.name}' only`,
        );
    }

    // collect the package's object types with their extensions without assembling unused definitions
    const extended: ObjectType[] = Object.values(objects).filter(
        (each): each is ObjectType => each instanceof ObjectType,
    );
    for (const type of extended) {
        for (const extension of type.extensions) {
            if (!extended.some((each) => each.same(extension))) {
                extended.push(extension);
            }
        }
    }

    // refuse a reference into the history of a type without one
    for (const object of extended) {
        const [name] =
            Object.entries(object.leaves).find(
                ([, field]) => field.isContent && field.target?.().has(tracked) !== true,
            ) ?? [];
        if (name !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `reference '${name}' of object '${object.name}' is invalid: its target has no history`,
            );
        }
    }

    // refuse a shown field without a label on a presentable type
    for (const object of extended.filter((each) => each.has(presentableTrait))) {
        const [name] =
            Object.entries(object.fields).find(
                ([, field]) => field.isShown && field.label === undefined,
            ) ?? [];
        if (name !== undefined) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `field '${name}' of object '${object.name}' is invalid: shown without a label`,
            );
        }
    }

    // refuse a mount answering at or below another's path
    const paths = Object.values(mounts).map((mount) => mount.path);
    const overlap = paths.find((path, index) =>
        paths.some((other, at) => at !== index && (path === other || path.startsWith(`${other}/`))),
    );
    if (overlap !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `mount path '${overlap}' is invalid: overlaps another`,
        );
    }

    // route the objects' procedures on first use, which spares a package's import the work
    let router: PackageRouter<Options> | undefined;

    // build the handle, its procedures routed lazily
    const handle: Package<Options> & { readonly [PACKAGE]: PackageVersion } = {
        [PACKAGE]: owner,
        ...owner,
        ...(options.since === undefined ? {} : { since: Version.parse(options.since) }),
        get router(): PackageRouter<Options> {
            router ??= mapValues<Record<string, unknown>, PackageRouter<Options>>(
                routeObjects(objects),
                (procedures) => procedures,
            );

            return router;
        },
        objects: mapValues<typeof objects, ByRoute<Options["objects"]>>(objects, (each) => each),
        tables: [...(options.tables ?? [])],
        protocols: [...(options.protocols ?? [])],
        views: mapValues<typeof views, ByName<Options["views"]>>(views, (each) => each),
        actions: mapValues<typeof actions, ByName<Options["actions"]>>(actions, (each) => each),
        mounts: mapValues<typeof mounts, ByName<Options["mounts"]>>(mounts, (each) => each),
        resources: mapValues<typeof resources, Keyed<ResourceOf<ElementOf<Options["resources"]>>>>(
            resources,
            (each) => each,
        ),
        secrets: mapValues<
            typeof secrets,
            Keyed<
                Exclude<
                    ElementOf<Options["resources"]>,
                    ResourceOf<ElementOf<Options["resources"]>>
                >
            >
        >(secrets, (each) => each),
        capabilities:
            reason === undefined ? declaredOf(options) : capabilitiesOf(options, objects, reason),
        errors: options.errors ?? new ErrorFamily(owner.name, {}, "caller"),
    };

    // add the identity beside the lazily routed procedures, then freeze the handle
    const identified = Object.assign(handle, identity);
    Object.freeze(identified);

    return identified;
}

/** Declare a mount serving a protocol others define below the package. */
export function defineMount<const Name extends string>(
    options: {
        /** The mount's name within the package. */
        readonly name: Name;
        /** The path below the package the mount answers, such as /npm. */
        readonly path: `/${string}`;
        /** The caller types the mount answers, or the installation itself, anyone when absent. */
        readonly callers?: readonly Pick<Policy, "definition">[] | "self";
    },
    module?: ModuleMetadata,
): MountDeclaration & { readonly name: Name } {
    // stamp the package and refuse a path of no segments
    const owner = PackageVersion.parse(ModuleMetadata.require(module, "defineMount").package);
    DeclarationName.parse(options.name);
    if (!MountPath.safeParse(options.path).success) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `mount '${options.name}' path '${options.path}' is invalid: not below the package`,
        );
    }

    // take the caller types by reference, or the installation itself
    const callers =
        options.callers === undefined || options.callers === "self"
            ? options.callers
            : options.callers.map(({ definition }) => ({
                  packageId: definition.packageId,
                  type: definition.name,
              }));

    return Object.freeze({
        package: owner,
        name: options.name,
        path: options.path,
        ...(callers === undefined ? {} : { callers }),
    });
}

/** Read the capabilities a package declares, by name. */
function declaredOf(options: PackageOptions): Record<string, Capability> {
    return Object.fromEntries(
        Object.values(byName(options.capabilities ?? [])).map(({ name, ...each }) => [
            name,
            Capability.parse(each),
        ]),
    );
}

/** Read a package's capabilities, the main one granting what its views show. */
function capabilitiesOf(
    options: PackageOptions,
    objects: Readonly<Record<string, ObjectDeclaration>>,
    reason: Message,
): Record<string, Capability> {
    // default the main capability to the package's description
    const declared = declaredOf(options);
    const main = declared[MAIN_CAPABILITY] ?? { reason, on: "install" };

    // refuse a main capability asked on use
    if (main.on !== "install") {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `capability '${MAIN_CAPABILITY}' is invalid: must be asked on install`,
        );
    }

    // grant view users the package's types each view reads, with saved layouts and properties
    const views = options.views ?? [];
    const shown = views.flatMap((view) => {
        const opened = new Set(
            view.objects.map((each) => ObjectTypeReference.key(each.typeReference)),
        );
        const own = Object.values(objects).filter((object) =>
            opened.has(ObjectTypeReference.key(object.typeReference)),
        );

        return opened.size === 0 ? [] : [...own, layout, property];
    });

    // grant the package's own code the templates its templated types save
    const isTemplated = Object.values(objects).some((object) => object.isTemplated);
    const templates = isTemplated ? [{ space: { space: [template.permission("create")] } }] : [];

    // let view users ask for access to its types people share by role, and answer
    const isRequested = Object.values(objects).some(
        (object) => object instanceof ObjectType && Shareable.of(object.declared) !== undefined,
    );
    const asking = (["read", "open", "withdraw", "decide"] as const).map((name) => ({
        permission: accessRequest.permission(name),
        where: OWN_OBJECT,
    }));
    const requests = views.length > 0 && isRequested ? [{ user: { space: asking } }] : [];

    // let view users star its objects where a view opens favorites
    const isOpened = (type: ObjectDeclaration) =>
        views.some((view) =>
            view.objects.some(
                (each) =>
                    ObjectTypeReference.key(each.typeReference) ===
                    ObjectTypeReference.key(type.typeReference),
            ),
        );
    const stars = isOpened(favorite)
        ? [{ user: { space: [{ permission: favorite.permission("write"), where: OWN_OBJECT }] } }]
        : [];

    // let view users save screens where a view opens screens
    const screens = isOpened(screen) ? [{ user: screen.permissionSet }] : [];

    // merge them with the main grants and each view's permissions
    const grants = GrantDeclaration.merge([
        ...shown.map((object) => ({ user: object.permissionSet })),
        ...requests,
        ...stars,
        ...screens,
        ...templates,
        GrantDeclaration.parse(main.grants ?? {}),
        ...views.map((view) => view.permissions),
    ]);

    return {
        ...typeCapabilitiesOf(objects, declared),
        ...declared,
        [MAIN_CAPABILITY]: { ...main, grants },
    };
}

/** Collect the capabilities the object types ask for, once per name. */
function typeCapabilitiesOf(
    objects: Readonly<Record<string, ObjectDeclaration>>,
    declared: Readonly<Record<string, Capability>>,
): Record<string, Capability> {
    // ask each type, its attachments included
    const asked = Object.values(objects)
        .filter((object) => object instanceof ObjectType)
        .flatMap((object) => object.capabilities());

    // refuse a declared capability a type already asks for
    const taken = asked.find((capability) => declared[capability.name] !== undefined);
    if (taken !== undefined) {
        throw PackageError.of(
            "DEFINITION_INVALID",
            `capability '${taken.name}' is invalid: a type asks for it`,
        );
    }

    // keep one per name
    return Object.fromEntries(
        asked.map(({ name, ...capability }) => [name, Capability.parse(capability)]),
    );
}

/** Route each declaration under its name. */
function routeObjects(
    objects: Readonly<Record<string, ObjectDeclaration>>,
): Record<string, unknown> {
    return Object.fromEntries(
        Object.entries(objects).map(([key, declaration]) => [key, declaration.procedures]),
    );
}

/** Key declarations by their names, refusing two of one name. */
function byName<Named extends { readonly name: string }>(
    declarations: readonly Named[],
): Readonly<Record<string, Named>> {
    const keyed: Record<string, Named> = {};
    for (const declaration of declarations) {
        if (Object.hasOwn(keyed, declaration.name)) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `declaration '${declaration.name}' is invalid: a duplicate`,
            );
        }
        keyed[declaration.name] = declaration;
    }

    return keyed;
}

/** Key object types by their names in camel case, refusing two of one name. */
function byRoute(
    objects: readonly ObjectDeclaration[],
): Readonly<Record<string, ObjectDeclaration>> {
    const keyed: Record<string, ObjectDeclaration> = {};
    for (const declaration of objects) {
        // refuse a second object type of the same name
        const route = Casing.camel(declaration.name);
        if (Object.hasOwn(keyed, route)) {
            throw PackageError.of(
                "DEFINITION_INVALID",
                `object '${declaration.name}' is invalid: a duplicate`,
            );
        }
        keyed[route] = declaration;
    }

    return keyed;
}

/** Report whether providers provision a resource, as they do a bucket and never a secret. */
function isProvisioned(each: ResourceRequirement | Declaration): each is ResourceRequirement {
    return ResourceDeclaration.is(each) && each.kind.isProvisioned();
}
