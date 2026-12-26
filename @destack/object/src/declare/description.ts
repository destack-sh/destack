import { IconName } from "@destack/icon";
import { Hue } from "@destack/style";
import { Message, t } from "@destack/locale";
import { ReasonDescription } from "@destack/error";
import { schema, Version } from "@destack/schema";
import { GrantDeclaration } from "@destack/access";
import {
    defineKind,
    DeclarationName,
    type graph,
    PackageId,
    PackageVersion,
    Sandbox,
} from "@destack/package";
import type { BuildReader } from "@destack/package/manifest";
import { ObjectTypeReference } from "@destack/sync";
import { ActionCallDescription } from "./call.ts";
import { ActionInputDescription } from "./input.ts";
import { ActionFocus, Keybinding } from "./keybinding.ts";

/** A JSON Schema. */
const JsonSchema = schema.jsonObject();

/** A procedure's value or event-stream schema. */
export const PayloadDescription = schema.union([
    schema.object({
        /** A single validated value. */
        kind: schema.literal("value"),
        /** The value's JSON Schema. */
        schema: JsonSchema,
    }),
    schema.object({
        /** An event iterator. */
        kind: schema.literal("stream"),
        /** The yielded event schema. */
        yields: JsonSchema,
        /** The return value schema. */
        returns: JsonSchema.exactOptional(),
    }),
]);

/** A value or event stream described as JSON Schemas. */
export type PayloadDescription = schema.Infer<typeof PayloadDescription>;

/** A procedure's address, payloads and errors. */
export const ProcedureDescription = schema.object({
    /** The procedure's key path. */
    name: schema.array(schema.string().min(1)),
    /** The HTTP method. */
    method: schema.string().exactOptional(),
    /** The HTTP path. */
    path: schema.string().exactOptional(),
    /** The OpenAPI operation identifier. */
    operationId: schema.string().exactOptional(),
    /** The procedure annotations. */
    metadata: schema.jsonObject().exactOptional(),
    /** The input. */
    input: PayloadDescription.exactOptional(),
    /** The output. */
    output: PayloadDescription.exactOptional(),
    /** The error codes and payloads. */
    errors: schema.record(
        schema.string(),
        schema.object({
            /** The HTTP status. */
            status: schema.number().int().exactOptional(),
            /** The default error message. */
            message: schema.string().exactOptional(),
            /** The error payload schema. */
            data: JsonSchema.exactOptional(),
        }),
    ),
});
/** A procedure's address, payloads and errors. */
export type ProcedureDescription = schema.Infer<typeof ProcedureDescription>;

/** The path below a package's path a mount answers, one or more segments such as /npm. */
export const MountPath = schema.string().regex(/^(\/[^/]+)+$/u);

/** A finance feature a capability needs the account's plan to include, by its package and name. */
export const FeatureReference = schema.object({
    /** The package declaring the feature. */
    packageId: PackageId,
    /** The feature's name in its package. */
    name: schema.string().min(1),
});
/** A finance feature, by its package and name. */
export type FeatureReference = schema.Infer<typeof FeatureReference>;

/** The name of the capability every package has, asked on install. */
export const MAIN_CAPABILITY = "main";

/** Something a package's installations can do, and what it needs. */
export const Capability = schema
    .object({
        /** Why the package needs it, shown when someone allows it. */
        reason: Message,
        /** When it is asked: on install, or once the package's code needs it. */
        on: schema.enum(["install", "use"]),
        /** The grants it needs of the installation's space and of each user. */
        grants: GrantDeclaration.exactOptional(),
        /** The sandbox abilities it unlocks for the package's workloads and views. */
        sandbox: Sandbox.exactOptional(),
        /** The features the account's plan must include for it, as finance sells them. */
        features: schema.array(FeatureReference).exactOptional(),
        /** The packages the space must have installed for it, which its code imports. */
        packages: schema.array(PackageId).exactOptional(),
    })
    .strict();
/** Something a package's installations can do, and what it needs. */
export type Capability = schema.Infer<typeof Capability>;

/** The export a build's package declaration comes from: its module's default export. */
export const PACKAGE_EXPORT = "default";

/** The subpath of a package's server code. */
export const SERVER_EXPORT = "./server";

/** A kind of app, as people browse them. */
export const PackageCategory = schema.enum([
    "work",
    "writing",
    "design",
    "communication",
    "development",
    "data",
    "life",
]);
/** A kind of app, as people browse them. */
export type PackageCategory = schema.Infer<typeof PackageCategory>;

/** What each kind of app is called, in the order people browse them. */
export const PACKAGE_CATEGORIES = {
    work: { title: t.context("option")`Work` },
    writing: { title: t.context("option")`Writing` },
    design: { title: t.context("option")`Design` },
    communication: { title: t.context("option")`Communication` },
    development: { title: t.context("option")`Development` },
    data: { title: t.context("option")`Data` },
    life: { title: t.context("option")`Life` },
} as const satisfies Readonly<Record<PackageCategory, { readonly title: Message }>>;

/** A declared package: its identity, the API its objects derive, its mounts and its views. */
const packageDescription = schema.object({
    /** The package's name as people read it. */
    title: Message,
    /** What the package does, in one sentence. */
    description: Message,
    /** The icon its app's tile draws. */
    icon: IconName,
    /** The hue its app's tile draws on. */
    color: Hue,
    /** The kind of app it is, absent for a service. */
    category: PackageCategory.exactOptional(),
    /** The oldest caller release the package serves, every release when absent. */
    since: Version.exactOptional(),
    /** The object types it serves, by route name. */
    objects: schema.record(schema.string().min(1), ObjectTypeReference),
    /** The packages whose protocols it implements, whose tables its installation owns. */
    protocols: schema.array(PackageId),
    /** The mounts of protocols others define, by name. */
    mounts: schema.record(
        DeclarationName,
        schema.object({
            /** The path below the package's path the mount answers. */
            path: MountPath,
        }),
    ),
    /** The names of the views it offers. */
    views: schema.array(DeclarationName),
    /** What its installations can do, by name, its main capability among them. */
    capabilities: schema.record(DeclarationName, Capability),
    /** The reasons it fails with, by domain, reason and call error code. */
    errors: schema.array(ReasonDescription),
});

/** The kind of the declaration `definePackage` makes, which object defines. */
export const PACKAGE_KIND = defineKind({ name: "package", description: packageDescription });

/** A declared package: the API its objects derive, its mounts and its views. */
export const PackageDescription = Object.assign(packageDescription, {
    /** Read the package a build declares, absent for a library. */
    async of(build: BuildReader): Promise<schema.Infer<typeof packageDescription> | undefined> {
        const [declared] = await PACKAGE_KIND.read(build);

        return declared?.description;
    },

    /** Read the package some declarations declare, absent for a library. */
    find(
        declarations: readonly Pick<graph.Declaration, "kind" | "kindPackageId" | "description">[],
    ): schema.Infer<typeof packageDescription> | undefined {
        const declared = declarations.find((each) => PACKAGE_KIND.has(each));

        return declared === undefined ? undefined : packageDescription.parse(declared.description);
    },

    /** Read the grants the space approves for a package on install. */
    approval(
        description: Pick<schema.Infer<typeof packageDescription>, "capabilities">,
        packageId: string,
    ): GrantDeclaration {
        return GrantDeclaration.approval(
            PackageDescription.grants(description, "install"),
            packageId,
        );
    },

    /** Merge the sandbox abilities the capabilities unlock, none for a library. */
    sandbox(
        description: Pick<schema.Infer<typeof packageDescription>, "capabilities"> | undefined,
    ): Sandbox {
        return Sandbox.merge(
            ...Object.values(description?.capabilities ?? {}).map(
                (capability) => capability.sandbox ?? {},
            ),
        );
    },

    /** Merge the grants of the capabilities asked at a moment, none for a library. */
    grants(
        description: Pick<schema.Infer<typeof packageDescription>, "capabilities"> | undefined,
        on: Capability["on"],
    ): GrantDeclaration {
        return GrantDeclaration.merge(
            Object.values(description?.capabilities ?? {})
                .filter((capability) => capability.on === on)
                .map((capability) => capability.grants ?? {}),
        );
    },
});
/** A declared package: its API, objects, mounts, views and requested permissions. */
export type PackageDescription = schema.Infer<typeof PackageDescription>;

/** The code of an object type's methods, by the phases it attaches to each. */
export const HandlerDescription = schema.object({
    /** The object type. */
    type: ObjectTypeReference,
    /** The phases with code, by method name. */
    phases: schema.record(schema.string().min(1), schema.array(schema.string().min(1))),
});
/** The code of an object type's methods, by the phases it attaches to each. */
export type HandlerDescription = schema.Infer<typeof HandlerDescription>;

/** The handler declaration kind, which object defines. */
export const HANDLER_KIND = defineKind({ name: "handler", description: HandlerDescription });

/** An operation people invoke, as menus and the command palette offer it. */
export const ActionDescription = schema.object({
    /** The package declaring the action. */
    package: PackageVersion,
    /** The name, unique among the package's actions. */
    name: schema.string().min(1),
    /** The action's title. */
    title: Message,
    /** The icon beside the title, absent for none. */
    icon: IconName.exactOptional(),
    /** One sentence on what the action does. */
    description: Message.exactOptional(),
    /** The sentence for the action with its inputs. */
    summary: Message.exactOptional(),
    /** The group the command palette shows the title under. */
    category: Message.exactOptional(),
    /** The further words a search finds the action by. */
    keywords: Message.exactOptional(),
    /** The key combinations running it until a person chooses others, each with input values. */
    keybindings: schema.array(Keybinding).exactOptional(),
    /** Where focus may be for the keys to run it. */
    focus: ActionFocus,
    /** Whether it removes something, a method's own when absent. */
    isDestructive: schema.boolean().exactOptional(),
    /** Whether a person runs it for several choices in a row, absent for once. */
    isRepeated: schema.boolean().exactOptional(),
    /** The inputs of an action the open view handles, none when absent. */
    inputs: schema.array(ActionInputDescription).exactOptional(),
    /** The method it calls, absent for an action the open view handles. */
    call: ActionCallDescription.exactOptional(),
});
/** An operation people invoke, as its declaration describes it. */
export type ActionDescription = schema.Infer<typeof ActionDescription>;

/** The action declaration kind, which object defines. */
export const ACTION_KIND = defineKind({ name: "action", description: ActionDescription });
