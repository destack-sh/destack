import { type GrantRequest, PermissionPrompt } from "@destack/account/authentication";
import {
    AccessContext,
    Caller,
    none,
    PermissionReference,
    principal,
    relation,
    self,
    through,
    union,
    type GrantDeclaration,
    type GrantContext,
    WILDCARD,
    PermissionSet,
} from "@destack/access";
import {
    Expression,
    and,
    Condition,
    eq,
    inArray,
    isNotNull,
    isNull,
    type SQL,
    type SelectRecord,
    Table,
} from "@destack/db";
import type { DatabaseConnection, Snapshot } from "@destack/db/database";
import {
    changeRequest,
    controlled,
    defineObject,
    FeatureReference,
    field,
    InstallationBindings,
    InstallationName,
    InstallationSource,
    ObjectDescription,
    type ObjectType,
    PackageDescription,
    propagated,
    presentable,
    Report,
    shareable,
    Standing,
    SYNCED,
    type ObjectOf,
    type Resource,
    type ResourceType,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import {
    ComputeDefinition,
    DeclarationName,
    DirectoryGrant,
    PackageId,
    PackageVersion,
    Sandbox,
} from "@destack/package";
import { type BuildReader, ViewDescription, ViewPath } from "@destack/package/manifest";
import { Plan } from "@destack/resource";
import { Failure } from "@destack/error";
import { canonicalize, Digest, type Identifier, present, schema } from "@destack/schema";
import { ObjectTypeReference, RequestId, Scope, type Subject } from "@destack/sync";
import { HOME_INSTALLATION, space, Space } from "@destack/account/object";
import type { StackClient } from "../client/client.ts";
import { InstallationError } from "../error/index.ts";
import { InstallationRevision, installationRevision, Resolution } from "./revision.ts";
import { Database } from "./database.ts";
import { MAIN_DATABASE } from "../declare/definition.ts";
import { argument, Message, plural, t } from "@destack/locale";
import { IconName } from "@destack/icon/name";

/** The description of a wildcard. */
const WILDCARD_DESCRIPTION = t`Read and change everything you can here.`;

/** The milliseconds a caller waits for an installation not served yet: a deploy takes seconds. */
const NOT_SERVED_RETRY_MILLISECONDS = 1000;

/** How far a person trusts an installation's code: in the host with their access, or isolated. */
export const INSTALLATION_TRUSTS = ["trusted", "untrusted"] as const;

/** The condition a space decides on what it serves. */
export const SERVE_CONDITION = "serve";

/** The condition a space decides on each revision it deploys. */
export const DEPLOY_CONDITION = "deploy";

/** The condition the plan controller decides on the revision it targets. */
export const PLAN_CONDITION = "plan";

/** The condition machines decide on an installation from the instances of its live deployments. */
export const RUN_CONDITION = "run";

/** The schema of a view of an installation's revision, as a client opens it. */
const installationView = schema.object({
    /** The installation. */
    installationId: schema.identifier("installation"),
    /** The revision whose build serves the view. */
    revisionId: schema.identifier("installation-revision"),
    /** The digest of the image of the build serving the view. */
    image: Digest,
    /** The view's name. */
    view: DeclarationName,
    /** The installed package's name, such as @example/notes. */
    package: schema.string().min(1),
    /** The installed package's title, as launchers show it, absent for a package without one. */
    title: Message.exactOptional(),
    /** The view as the build's output mounts it. */
    description: ViewDescription,
    /** The location within the view. */
    path: ViewPath,
    /** The opening person's home space, where the view's home types open. */
    home: schema.identifier("space"),
    /** The permissions the person lends. */
    permissions: schema.array(PermissionPrompt),
});
/** A view of an installation's revision, as a client opens it. */
export const InstallationView = Object.assign(installationView, {
    /** Open a view of the installation a space has under a name, as the client's person. */
    async open(
        stack: StackClient,
        scope: Identifier<"space">,
        view: {
            /** The address of the installation's space. */
            readonly space: string;
            /** The installation's name in the space. */
            readonly installation: string;
            /** The view's name, absent for the main view. */
            readonly view?: string | undefined;
            /** The location within the view. */
            readonly path: string;
        },
        requested: readonly PermissionReference[],
    ) {
        // find the installation
        const [found] = await stack.installation.findMany({
            scope,
            where: { name: view.installation },
        });
        if (found === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${view.installation}' of '${view.space}' not found`,
            );
        }

        // open its view
        const opened = installationView.parse(
            await stack.installation.open({
                scope,
                id: found.id,
                path: view.path,
                requested: [...requested],
                ...(view.view === undefined ? {} : { view: view.view }),
            }),
        );

        // write the grant the view's launch asks its person for
        const grant: GrantRequest = {
            delegate: principal.installation.reference(scope, found.id),
            installation: view.installation,
            package: opened.package,
            ...(opened.title === undefined ? {} : { title: opened.title }),
            space: view.space,
            permissions: opened.permissions,
        };

        return { installation: found, grant };
    },
});
/** A view of an installation's revision, as a client opens it. */
export type InstallationView = schema.Infer<typeof installationView>;

/** Why an installation's deploy waits, as its deploy condition's reason. */
export const WaitingReason = schema.enum([
    "WaitingForResources",
    "WaitingForSettings",
    "WaitingForSpace",
    "WaitingForHost",
    "WaitingForMachine",
    "WaitingForBuild",
    "WaitingForChannel",
    "WaitingForRelease",
    "WaitingForPlan",
    "WaitingForFinalizers",
    "WaitingForTypes",
]);
/** Why an installation is not ready yet. */
export type WaitingReason = schema.Infer<typeof WaitingReason>;

/** What a machine deploys installations on. */
export const InstallationMachine = schema.object({
    /** The names of its runtimes, in preference order. */
    runtimes: schema.array(schema.string()),
    /** Whether it checks capabilities' features against their accounts' entitlements. */
    isEnforcingEntitlements: schema.boolean(),
});
/** What a machine deploys installations on. */
export type InstallationMachine = schema.Infer<typeof InstallationMachine>;

/** What an installation's image reads of the distribution its machine ships. */
export const InstallationImage = schema.object({
    /** The image. */
    digest: Digest,
    /** Whether the machine ships the image, and so runs it in its own process. */
    isShipped: schema.boolean(),
});
/** What an installation's image reads of the distribution its machine ships. */
export type InstallationImage = schema.Infer<typeof InstallationImage>;

/** A change a deploy waits for: a row of a table meeting a condition. */
export const InstallationWait = schema.object({
    /** The waited table's SQL name. */
    table: schema.string(),
    /** The condition the row meets once it changes. */
    condition: Condition.schema,
});

/** A change a deploy waits for. */
export type InstallationWait = schema.Infer<typeof InstallationWait>;

/** What a deploy applies a revision against: machine, image, features and required releases. */
export const InstallationInputs = schema.object({
    /** The machine deploying it. */
    machine: InstallationMachine,
    /** What its image reads of the machine's distribution. */
    image: InstallationImage,
    /** The features its enabled capabilities need. */
    features: schema.array(FeatureReference),
    /** The release of each required package, null for none, by package. */
    requirements: schema.record(schema.string(), schema.string().nullable()),
});
/** What a deploy applies a revision against. */
export type InstallationInputs = schema.Infer<typeof InstallationInputs>;

/** A package installed in a space at a source, under a name. */
export const installation = defineObject(
    {
        name: "installation",
        plural: "installations",
        title: t`${plural(argument("count"), { one: "Installation", other: "Installations" })}`,
        scope: [principal.space],
        key: "name",
        convert: {
            2: {
                trust: Expression.case(
                    Expression.column("name"),
                    [{ when: HOME_INSTALLATION, then: Expression.literal("trusted") }],
                    Expression.case(
                        Expression.path(Expression.column("source"), "kind"),
                        [{ when: "distribution", then: Expression.literal("trusted") }],
                        Expression.literal("untrusted"),
                    ),
                ),
            },
        },
        fields: {
            /** The installed package. */
            packageId: field.string(PackageId),
            /** Where its code comes from: a release, channel, distribution, build or checkout. */
            source: field.json(InstallationSource),
            /** The row its source resolves to, which its controller observes. */
            version: field.reference().optional(),
            /** The trust its code runs under: in the host with the person's access, or isolated. */
            trust: field.enum(INSTALLATION_TRUSTS).default("untrusted"),
            /** The machine whose checkout it selects, absent for another source. */
            machine: field.reference(principal.machine).optional(),
            /** The digest of the declarations its checkout serves, which its machine observes. */
            declarations: field.string(Digest).optional(),
            /** The failure its checkout's server met instead of serving. */
            failure: field.json(Failure).optional(),
            /** When its checkout last saved a change. */
            savedAt: field.time().optional(),
            /** The targets it selects for its package's declarations. */
            bindings: field.json(InstallationBindings).default({}).guard({ read: "update" }),
            /** The space-local address. */
            name: field.string(InstallationName),
            /** Whether the installation should serve requests. */
            status: field.enum(["enabled", "suspended"]).default("enabled"),
            /** Workload compute settings checked against package and machine policy. */
            compute: field.json(schema.record(DeclarationName, ComputeDefinition)).default({}),
            /** The optional capabilities allowed at the installation's request, once approved. */
            allowed: field.json(schema.array(DeclarationName)).default([]),
            /** The directories granted to the package's `files` ability, each with its access. */
            directories: field
                .json(schema.array(DirectoryGrant))
                .default([])
                .guard({ read: "update" }),
            /** How it came: installed by someone, or automatically for another that requires it. */
            kind: field.enum(["manual", "automatic"]).default("manual"),
            /** The installation of its space it is browsable below, absent at the top. */
            parent: field
                .reference((): ObjectOf<{ identity: "installation" }> => installation)
                .local()
                .optional(),

            /** The principal submitting the targeted revision, absent before the first one. */
            submittedBy: field.subject().optional(),
            /** The image of the host's release it targets. */
            hostImage: field.string(Digest).optional(),
            /** The revision the plan chose for it to run, absent before the first plan. */
            desired: field
                .reference(() => installationRevision)
                .local()
                .optional(),
            /** The machine, features and releases its last deploy ran against, absent before it. */
            inputs: field.json(InstallationInputs).optional(),
            /** The changes its deploy waits for, all before it runs, absent while none. */
            waits: field.json(schema.array(InstallationWait)).optional(),
            /** The revision that takes traffic now, absent before the space serves one. */
            current: field
                .reference(() => installationRevision)
                .local()
                .optional(),
            /** The installed package's title, as launchers and sidebars show it. */
            title: field.message().optional(),
            /** The installed package's main view, absent for a service without one. */
            view: field.string(DeclarationName).optional(),
            /** The view a shell opens in its sidebar beside the package's tabs, absent for none. */
            navigation: field.string(DeclarationName).optional(),
        },
        attachments: [changeRequest.attach({ by: "apply" })],
        constraints: {
            parentInstallation: {
                kind: "foreignKey",
                on: ["scope", "parent"],
                references: { object: "self", on: ["scope", "id"] },
                onDelete: "no action",
            },
            served: {
                kind: "check",
                condition: {
                    OR: [{ declarations: { isNull: true } }, { failure: { isNull: true } }],
                },
            },
            scopePackage: { kind: "unique", on: ["scope", "packageId"] },
            scopeId: { kind: "unique", on: ["scope", "id"] },
            scopeIdPackage: { kind: "unique", on: ["scope", "id", "packageId"] },
            package: { kind: "index", on: ["packageId"] },
            desiredInstallation: {
                kind: "foreignKey",
                on: ["id", "desired"],
                references: { object: () => installationRevision, on: ["installation", "id"] },
                onDelete: "no action",
            },
            currentInstallation: {
                kind: "foreignKey",
                on: ["id", "current"],
                references: { object: () => installationRevision, on: ["installation", "id"] },
                onDelete: "no action",
            },
        },
        access: {
            represents: principal.installation,
            attributes: { scope: "string" },
            permissions: {
                read: union(through("scope", "read"), relation("machine")),
                list: union(through("scope", "read"), relation("machine")),
                install: none(),
                update: none(),
                delete: none(),
                replicate: self(),
                run: self(),
                observe: none(),
                control: union(self(), relation("machine")),
                analyze: none(),
                reveal: none(),
                allow: none(),
                trust: none(),
                apply: none(),
                open: none(),
            },
            descriptions: { open: t.context("option")`Open apps` },
            reserved: ["replicate", "run"],
        },
        traits: [
            presentable({ title: "title", icon: true }),
            controlled({
                approval: true,
                conditions: [DEPLOY_CONDITION, PLAN_CONDITION],
                finalizers: [DEPLOY_CONDITION, PLAN_CONDITION],
            }),
            propagated({}),
            shareable({ by: "update" }),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create("install", {
            fields: [
                "packageId",
                "name",
                "source",
                "bindings",
                "status",
                "compute",
                "directories",
                "kind",
                "parent",
            ],
        }),
        update: method.update("update", {
            fields: ["source", "bindings", "status", "compute", "directories", "kind", "parent"],
        }),
        delete: method.delete("delete"),

        /** Allow one of the package's optional capabilities, as the installation asked for it. */
        allow: method.mutation({
            title: t.context("action")`Allow`,
            permission: "allow",
            input: schema.object({ capability: DeclarationName }),
        }),
        /** Withdraw an optional capability allowed at the installation's request. */
        disallow: method.mutation({
            title: t.context("action")`Disallow`,
            permission: "allow",
            input: schema.object({ capability: DeclarationName }),
        }),
        /** Trust its code with the person's full access, or withdraw that trust. */
        trust: method.mutation({
            title: t.context("action")`Trust`,
            permission: "trust",
            input: schema.object({ trust: schema.enum(INSTALLATION_TRUSTS) }),
        }),

        /** Read the resources it manages, owns or binds. */
        resources: method.query({
            title: t.context("action")`Resources`,
            permission: "read",
            output: schema.array(
                schema.object({
                    /** The resource's object type, by name. */
                    type: schema.string().min(1),
                    /** The resource's identifier. */
                    id: schema.string().min(1),
                    /** The resource's name. */
                    name: schema.string().min(1),
                    /** The condition keeping it from current, null once current. */
                    cause: Standing.nullable(),
                }),
            ),
        }),

        /** Read the plan waiting for approval with the digest that approves it. */
        plan: method.query({
            title: t.context("action")`Plan`,
            permission: "read",
            output: schema.object({
                /** The steps waiting, across the installation, those it manages and resources. */
                plan: Plan,
                /** The plan's digest, which an approval gives. */
                digest: Digest,
                /** The approval its change request asks of the space managers, null until open. */
                approval: schema.identifier("approval").nullable(),
            }),
        }),

        /** Target the revision of what the installation follows and apply what its plan allows. */
        reconcile: method.mutation({
            title: t.context("action")`Reconcile`,
            permission: "apply",
            input: schema.object({
                /** The space's build to target, absent to take the build of what it follows. */
                build: schema.identifier("build").exactOptional(),
            }),
            // read late, as revisions import this module
            prepared: schema.lazy(() => Resolution),
        }),

        /** Apply the revision it targets: grant, bind and deploy it, or drain and remove it. */
        deploy: method.mutation({
            title: t.context("action")`Deploy`,
            permission: "apply",
            visibility: "package",
            input: schema.object({}),
            output: schema.object({}),
        }),

        /** Record what its checkout's server serves or saves, or its failure. */
        declare: method.mutation({
            title: t.context("action")`Declare`,
            permission: "control",
            input: schema.discriminatedUnion("outcome", [
                schema.object({
                    /** The server serves. */
                    outcome: schema.literal("served"),
                    /** The digest of the declarations. */
                    declarations: Digest,
                }),
                schema.object({
                    /** The server met a failure instead of serving. */
                    outcome: schema.literal("failed"),
                    /** The failure. */
                    failure: Failure,
                }),
                schema.object({
                    /** The checkout saved a change. */
                    outcome: schema.literal("saved"),
                }),
            ]),
        }),

        /** Record the image of the host's release it follows now. */
        follow: method.mutation({
            title: t.context("action")`Follow`,
            permission: "update",
            visibility: "package",
            input: schema.object({
                /** The image of the host's release of its package. */
                hostImage: Digest,
            }),
        }),

        /** Approve the plan waiting for approval by its digest, then apply it. */
        approve: method.mutation({
            title: t.context("action")`Approve`,
            permission: "apply",
            input: schema.object({
                /** The digest of the reviewed plan. */
                plan: Digest,
            }),
        }),

        /** Read the build and view a client opens at a location, in the opening person's home. */
        open: method.query({
            title: t.context("action")`Open`,
            permission: "open",
            isAudited: true,
            input: schema.object({
                /** The view the revision declares, absent for its main view. */
                view: DeclarationName.exactOptional(),
                /** The location within the view. */
                path: ViewPath,
                /** The permissions the page's calls request. */
                requested: schema.array(PermissionReference),
            }),
            output: InstallationView,
        }),
    }),
).implement({
    methods: {
        trust: (call) => {
            // refuse changing Home's trust, which runs as the frame
            if (call.target.name === HOME_INSTALLATION) {
                throw InstallationError.of(
                    "TRUST_BLOCKED",
                    `cannot change the trust of '${call.target.name}': it is the space's Home`,
                );
            }
            // refuse changing the trust of what the machine ships, which it always trusts
            else if (Installation.fixedTrust(call.target) !== undefined) {
                throw InstallationError.of(
                    "TRUST_BLOCKED",
                    `cannot change the trust of '${call.target.name}': the machine ships its code`,
                );
            }

            return call.update({ trust: call.input.trust });
        },
    },
});

/** A persisted installation record. */
export type Installation = SelectRecord<typeof installation.table>;

/** Which installations a read takes: the launchable ones, or those served now. */
export type InstallationState = "launchable" | "served";

/** Why a space does not serve an installation: a refusal, or waiting for its types. */
export const ServingReason = schema.enum([
    "Refused",
    "WaitingForTypes",
    "LoadFailed",
    "StartFailed",
]);
/** Why a space does not serve an installation. */
export type ServingReason = schema.Infer<typeof ServingReason>;

/** What a space serves of an installation: a revision, or why it serves none. */
export type Serving =
    | { readonly revisionId: Identifier<"installation-revision"> }
    | { readonly reason: ServingReason; readonly message: string };

/** How an installation's package presents itself: title, icon, hue, main view and places. */
export interface InstallationPresentation {
    /** The package's title. */
    readonly title: Message;
    /** The package's icon, from its icon set. */
    readonly icon: { readonly icon: IconName };
    /** The package's main view, null for a service. */
    readonly view: string | null;
    /** The view a shell opens in its sidebar, null for none. */
    readonly navigation: string | null;
}

/** How an installation's package presents itself. */
export const InstallationPresentation = {
    /** Present a package by its description and its views, by name. */
    from(
        description: Pick<PackageDescription, "title" | "icon">,
        views: Readonly<Record<string, Pick<ViewDescription, "categories">>>,
    ): InstallationPresentation {
        // take its main view, none for a service
        const { title, icon } = description;
        const view = ViewDescription.main(views) ?? null;
        const navigation = ViewDescription.navigation(views) ?? null;

        return { title, icon: { icon }, view, navigation };
    },

    /** Read how a build's package presents itself, none for a build declaring no package. */
    async of(build: BuildReader): Promise<InstallationPresentation | null> {
        // read the package's own declaration, which a platform service's build may lack
        const declared = await PackageDescription.of(build);

        return declared === undefined
            ? null
            : InstallationPresentation.from(declared, ViewDescription.list(build.manifest));
    },
};

/** A package an installation requires, at the release its build has of it. */
export interface PackageRequirement {
    /** The installation requiring it. */
    readonly by: Installation;
    /** The required package at the release the requiring build has of it. */
    readonly package: PackageVersion;
    /** The capability requiring it, absent for a package the build always requires. */
    readonly capability?: string;
}

/** The installations of a space: reads, access, relations and releases. */
export const Installation = {
    /** Read an installation's fixed trust: Home's and the distribution's trusted, else none. */
    fixedTrust(installed: Pick<Installation, "name" | "source">): "trusted" | undefined {
        return installed.name === HOME_INSTALLATION || installed.source.kind === "distribution"
            ? "trusted"
            : undefined;
    },

    /** Read the trust an installation starts with: its fixed trust, else isolated. */
    startingTrust(installed: Pick<Installation, "name" | "source">): Installation["trust"] {
        return Installation.fixedTrust(installed) ?? "untrusted";
    },

    /** Describe an installation's deploy waiting for a reason. */
    waiting(reason: WaitingReason, message: string): Report {
        return { decision: { status: "unknown", reason, message } };
    },

    /** Describe an installation waiting for an image's builds this machine lacks. */
    waitingForBuild(image: Digest): Report {
        const message = `waiting for build ${image}, which this machine does not have yet`;

        return Installation.waiting("WaitingForBuild", message);
    },

    /** Describe an installation waiting for its channel's first release. */
    waitingForChannel(name: string): Report {
        return Installation.waiting(
            "WaitingForChannel",
            `waiting for a release on channel '${name}'`,
        );
    },

    /** Describe an installation waiting for its selected release to be published. */
    waitingForRelease(version: string): Report {
        return Installation.waiting(
            "WaitingForRelease",
            `waiting for release '${version}' to be published`,
        );
    },

    /** Describe a deleted installation waiting for its code to finalize its records. */
    waitingForFinalizers(name: string): Report {
        return Installation.waiting(
            "WaitingForFinalizers",
            `waiting for '${name}' to finalize the records it declared before it is removed`,
        );
    },

    /** Report whether one following the host's release runs an image this machine does not. */
    isSuperseded(
        installed: Pick<Installation, "version">,
        image: Digest,
        trusted: ReadonlySet<Digest>,
    ): boolean {
        return installed.version === null && !trusted.has(image);
    },

    /** List the package's capabilities an installation has: required and allowed optional ones. */
    enabled(
        row: Pick<Installation, "allowed">,
        description: Pick<PackageDescription, "capabilities"> | undefined,
    ): string[] {
        return Object.entries(description?.capabilities ?? {})
            .filter(
                ([name, capability]) => capability.optional !== true || row.allowed.includes(name),
            )
            .map(([name]) => name);
    },

    /** List the packages an installation requires installed, its enabled capabilities' included. */
    requires(
        row: Installation,
        revision: Pick<InstallationRevision, "dependencies">,
        description: PackageDescription | undefined,
    ): PackageRequirement[] {
        // leave out the dependencies that only optional capabilities require
        const optional = new Set(PackageDescription.optionalPackages(description));
        const required = revision.dependencies
            .filter((dependency) => !optional.has(dependency.package.id))
            .map((dependency) => ({ by: row, package: dependency.package }));

        // add the packages each enabled capability requires, which its build depends on
        const enabled = Installation.enabled(row, description).flatMap((capability) =>
            (description?.capabilities[capability]?.packages ?? []).map((packageId) => {
                const dependency = present(
                    revision.dependencies.find((each) => each.package.id === packageId),
                    `${row.name}'s build dependency ${packageId}, which capability ${capability} requires`,
                );

                return { by: row, package: dependency.package, capability };
            }),
        );

        return [...required, ...enabled];
    },

    /**
     * Resolve a space's installations against what their roots require.
     *
     * Roots keep what they require, transitively, as a package manager resolves dependencies.
     */
    resolve<
        Row extends Pick<Installation, "id" | "packageId" | "kind">,
        Required extends Pick<PackageRequirement, "package"> & { readonly by: Pick<Row, "id"> },
    >(
        installed: readonly Row[],
        requirements: readonly Required[],
    ): {
        readonly required: ReadonlyMap<PackageId, Required>;
        readonly missing: readonly Required[];
        readonly unrequired: readonly Row[];
    } {
        // walk from the roots through the installations of what they require, each package once
        const required = new Map<PackageId, Required>();
        const queue = installed.filter((row) => row.kind === "manual");
        for (let row = queue.shift(); row !== undefined; row = queue.shift()) {
            for (const requirement of requirements.filter((each) => each.by.id === row.id)) {
                if (!required.has(requirement.package.id)) {
                    required.set(requirement.package.id, requirement);
                    const next = installed.find(
                        (each) => each.packageId === requirement.package.id,
                    );
                    if (next !== undefined) {
                        queue.push(next);
                    }
                }
            }
        }

        // name the required packages without an installation, and the installations nothing chose or requires
        const missing = [...required.values()].filter(
            (requirement) => !installed.some((row) => row.packageId === requirement.package.id),
        );
        const unrequired = installed.filter(
            (row) => row.kind === "automatic" && !required.has(row.packageId),
        );

        return { required, missing, unrequired };
    },

    /** Order installations so each comes before the packages its revision depends on. */
    dependentsFirst<
        Row extends Pick<Installation, "packageId"> & {
            readonly dependencies: InstallationRevision["dependencies"] | null;
        },
    >(rows: readonly Row[]): Row[] {
        // take the rows no remaining row depends on, until none remain
        const ordered: Row[] = [];
        let remaining = [...rows];
        while (remaining.length > 0) {
            const needed = new Set(
                remaining.flatMap((row) =>
                    (row.dependencies ?? []).map((dependency) => dependency.package.id),
                ),
            );
            const free = remaining.filter((row) => !needed.has(row.packageId));
            if (free.length === 0) {
                throw InstallationError.of(
                    "INSTALLATIONS_INVALID",
                    `installations of '${remaining.map((row) => row.packageId).join(", ")}' are invalid: depend on each other`,
                );
            }
            ordered.push(...free);
            remaining = remaining.filter((row) => !free.includes(row));
        }

        return ordered;
    },

    /** Join the sandbox abilities an installation's enabled capabilities unlock. */
    sandbox(
        row: Pick<Installation, "allowed">,
        description: PackageDescription | undefined,
    ): Sandbox {
        return Sandbox.merge(
            ...Installation.enabled(row, description).map(
                (name) => description?.capabilities[name]?.sandbox ?? {},
            ),
        );
    },

    /** Grant a set in the context's scopes and describe each permission as a person reads it. */
    describe(
        set: PermissionSet,
        context: GrantContext,
        objects: readonly ObjectType[],
    ): PermissionPrompt[] {
        // key the known types by their policy: their own, or the principal kind they represent
        const types = new Map(
            objects.map((type) => [ObjectTypeReference.key(type.typeReference), type] as const),
        );

        // encode each type's description once, on its first permission
        const described = new Map<string, ObjectDescription>();

        // describe each by its type's policy, refusing one of a policy no known type keys
        return PermissionSet.grant(set, context).map(({ within, permission: entry }) => {
            // describe a wildcard
            const { permission } = entry;
            if (permission === WILDCARD) {
                return { entry, within, description: WILDCARD_DESCRIPTION };
            }

            // find the type keyed by the permission's policy
            const key = ObjectTypeReference.key({
                packageId: permission.packageId,
                type: permission.type,
            });
            const declaring = types.get(key);
            if (declaring === undefined) {
                throw InstallationError.of(
                    "DEFINITION_INVALID",
                    `type '${key}' is invalid: unknown to the space`,
                );
            }

            // describe the permission from its type's description
            const description = described.get(key) ?? ObjectDescription.of(declaring);
            described.set(key, description);

            return {
                entry,
                within,
                description: ObjectDescription.describe(description, permission.name),
            };
        });
    },

    /** Merge what a delegator lends an installation: its package's and capabilities' sets. */
    permissions<Delegator extends keyof GrantDeclaration>(
        row: Pick<Installation, "allowed">,
        description: Pick<PackageDescription, "permissions" | "capabilities"> | undefined,
        delegator: Delegator,
    ): NonNullable<GrantDeclaration[Delegator]> {
        // ask nothing without a package, else what it asks with the installation's capabilities
        return description === undefined
            ? {}
            : PackageDescription.asks(
                  description,
                  Installation.enabled(row, description),
                  delegator,
              );
    },

    /** Read a space's installations. */
    async read(snapshot: Snapshot, spaceId: Identifier<"space">): Promise<Installation[]> {
        return await snapshot.read(installation.table).findMany({ where: { scope: spaceId } });
    },

    /** List the refusals a space's serving outcomes give its installations, once each changes. */
    refusals(
        rows: readonly Installation[],
        serving: ReadonlyMap<Identifier<"installation">, Serving>,
    ): Map<Identifier<"installation">, Error> {
        return new Map(
            rows.flatMap((row) => {
                // answer a refusal its row does not record yet
                const outcome = serving.get(row.id);
                const refusal =
                    outcome === undefined ? undefined : Installation.refusal(row, outcome);
                const report = Installation.served(outcome);

                return refusal === undefined || Report.isRecorded(row, report, SERVE_CONDITION)
                    ? []
                    : [[row.id, refusal] as const];
            }),
        );
    },

    /** Record what a space serves of each of its installations, answering the rows left. */
    async serve(
        store: Pick<ObjectStore, "database" | "mutate" | "principal" | "clock" | "environment">,
        spaceId: Identifier<"space">,
        rows: readonly Installation[],
        serving: ReadonlyMap<Identifier<"installation">, Serving>,
        signal: AbortSignal,
    ): Promise<readonly Installation[]> {
        // report each one's served revision, and why the space serves none of it
        const calls = rows.flatMap((row) => {
            // describe what the space serves of it, and skip one it records already
            const outcome = serving.get(row.id);
            const served =
                outcome !== undefined && "revisionId" in outcome ? outcome.revisionId : null;
            const report = Installation.served(outcome);
            const isRecorded =
                (row.current?.id ?? null) === served &&
                Report.isRecorded(row, report, SERVE_CONDITION);

            return isRecorded
                ? []
                : [
                      Report.call(
                          installation,
                          row,
                          {
                              ...report,
                              fields: {
                                  current:
                                      served === null
                                          ? null
                                          : installationRevision.reference(row.scope, served),
                              },
                          },
                          SERVE_CONDITION,
                      ),
                  ];
        });

        // answer the rows unchanged, else read them again once written
        if (calls.length === 0) {
            return rows;
        }
        const context = AccessContext.of(Caller.of(store.principal), store.clock.now());
        await store.mutate(context, { id: RequestId.create(store.environment), calls }, { signal });

        return await Installation.read(store.database.snapshot(), spaceId);
    },

    /** Follow the host's image of each installation following it, answering the rows left. */
    async follow(
        store: Pick<ObjectStore, "database" | "mutate" | "as" | "environment">,
        spaceId: Identifier<"space">,
        rows: readonly Installation[],
        hosted: (packageId: PackageId) => Digest | undefined,
        signal: AbortSignal,
    ): Promise<readonly Installation[]> {
        // record the host's image of each planned one following the host, which follows no row, with a changed image
        const calls = rows.flatMap((row) => {
            const image = hosted(row.packageId);

            return row.version !== null ||
                image === undefined ||
                row.desired === null ||
                image === row.hostImage
                ? []
                : [
                      installation.call("follow", {
                          ...installation.target(row),
                          hostImage: image,
                      }),
                  ];
        });

        // answer the rows unchanged, else read them again once written
        if (calls.length === 0) {
            return rows;
        }
        await store.mutate(
            store.as(installation),
            { id: RequestId.create(store.environment), calls },
            { signal },
        );

        return await Installation.read(store.database.snapshot(), spaceId);
    },

    /** Describe a space refusing to serve an installation's targeted revision. */
    blocked(installed: Pick<Installation, "desired">, message: string): Error {
        return InstallationError.of(
            "SERVING_BLOCKED",
            `cannot serve revision '${present(installed.desired, "the desired revision").id}': ${message}`,
        );
    },

    /** Describe a serving outcome as the refusal it is, absent for a served or waiting one. */
    refusal(installed: Pick<Installation, "desired">, outcome: Serving): Error | undefined {
        return "revisionId" in outcome || outcome.reason === "WaitingForTypes"
            ? undefined
            : Installation.blocked(installed, outcome.message);
    },

    /** Report whether a space applied and serves the revision an installation targets. */
    isServed(
        row: Pick<Installation, "desired" | "current" | "conditions" | "generation">,
    ): boolean {
        return (
            row.desired !== null &&
            row.current?.id === row.desired.id &&
            Installation.isApplied(row)
        );
    },

    /** Read the space an installation is installed in. */
    space(installed: Pick<Installation, "scope">): Identifier<"space"> {
        return schema.identifier("space").parse(installed.scope);
    },

    /** Read an installation's managed, owned or bound resources, in name order. */
    async resources(
        view: Pick<Snapshot, "read">,
        types: readonly ResourceType<typeof space>[],
        target: Pick<Installation, "id" | "scope" | "desired">,
    ): Promise<{ readonly object: ResourceType<typeof space>; readonly row: Resource }[]> {
        // read the targeted revision, its bound targets and the main database
        const revision =
            target.desired === null
                ? undefined
                : await view
                      .read(installationRevision.table)
                      .findFirst({ where: { id: target.desired.id } });
        const bound = revision === undefined ? [] : revision.bindings;
        const main =
            revision?.states[MAIN_DATABASE] === undefined
                ? undefined
                : await Database.mainMaybe(view, Installation.space(target));
        const targets = [
            ...bound.map((entry) => entry.target),
            ...(main === undefined ? [] : [main.id]),
        ];

        // read each kind's managed, owned or bound resources
        const found: { readonly object: ResourceType<typeof space>; readonly row: Resource }[] = [];
        const owner = { owner: principal.installation.reference(target.scope, target.id) };
        for (const object of types) {
            const targeted = targets.filter((id) => object.identifies(id));
            const rows = await view.read(object.table).findMany({
                where: {
                    scope: Installation.space(target),
                    OR: [
                        { managerInstallationId: target.id },
                        owner,
                        ...(targeted.length === 0
                            ? []
                            : [
                                  {
                                      id: {
                                          in: targeted.map((id) =>
                                              schema.anyIdentifier().parse(id),
                                          ),
                                      },
                                  },
                              ]),
                    ],
                },
            });
            found.push(...rows.map((row) => ({ object, row })));
        }

        return found.toSorted((left, right) => left.row.name.localeCompare(right.row.name, "en"));
    },

    /** Report whether its bound resources and settings are ready at its latest change. */
    isBound(installed: Pick<Installation, "generation" | "conditions">): boolean {
        // count a deploy that only waits for the space to serve this revision, or for a newer plan
        const deployed = installed.conditions[DEPLOY_CONDITION];
        const isReached =
            deployed?.status === "true" ||
            deployed?.reason === "WaitingForSpace" ||
            deployed?.reason === "WaitingForPlan";

        return deployed?.observedGeneration === installed.generation && isReached;
    },

    /** Read the revision it runs: the desired one once deployed, else the current one. */
    revision(
        installed: Pick<Installation, "generation" | "conditions" | "desired" | "current">,
    ): Installation["desired"] {
        return Installation.isApplied(installed) ? installed.desired : installed.current;
    },

    /** Report whether deploy applied the latest change. */
    isApplied(installed: Pick<Installation, "conditions" | "generation">): boolean {
        // read the deploy's decision at the latest change, counting a wait for a plan as applied
        const deployed = installed.conditions[DEPLOY_CONDITION];

        return (
            deployed?.observedGeneration === installed.generation &&
            (deployed.status === "true" || deployed.reason === "WaitingForPlan")
        );
    },

    /** Report whether deploy applied the latest change against the inputs it would apply now. */
    isCurrent(
        installed: Pick<Installation, "conditions" | "generation" | "inputs">,
        inputs: InstallationInputs,
    ): boolean {
        const applied = installed.inputs;

        return (
            Installation.isApplied(installed) &&
            applied !== null &&
            canonicalize(applied) === canonicalize(inputs)
        );
    },

    /** Report whether the plan targeted a revision for the installation's latest change. */
    isPlanned(installed: Pick<Installation, "generation" | "conditions">): boolean {
        const planned = installed.conditions[PLAN_CONDITION];

        return planned?.observedGeneration === installed.generation && planned.status === "true";
    },

    /** Report whether its space refuses to serve the generation it targets. */
    isRefused(installed: Pick<Installation, "conditions" | "generation">): boolean {
        const served = installed.conditions[SERVE_CONDITION];

        return served?.observedGeneration === installed.generation && served.status === "false";
    },

    /** Decide the serve condition: served, waiting on types, or refused. */
    served(outcome: Serving | undefined): Report {
        // decide nothing for one the space has not loaded
        if (outcome === undefined) {
            return {};
        }
        // decide a served one true
        else if ("revisionId" in outcome) {
            return { decision: { status: "true", reason: SYNCED, message: "" } };
        }
        // wait on the installation's types
        else if (outcome.reason === "WaitingForTypes") {
            return { decision: { status: "unknown", ...outcome } };
        }
        // fail a refused one
        else {
            return { decision: { status: "false", ...outcome } };
        }
    },

    /** Read who consents to an installation's requests: its submitter, else its installer. */
    consenter(target: Installation): Subject {
        return present(target.submittedBy ?? target.createdBy, `the consenter of ${target.name}`);
    },

    /** Read where an installation's space moves while a transfer fences it here. */
    async moved(
        database: DatabaseConnection,
        id: Identifier<"installation">,
        spaceId: Identifier<"space">,
    ): Promise<{ readonly scope: string; readonly machine: string } | undefined> {
        // read the installation in the call's space
        const [found] = await database
            .select({ scope: installation.table.scope })
            .from(installation.table)
            .where(and(eq(installation.table.id, id), eq(installation.table.scope, spaceId)));
        if (found === undefined) {
            return undefined;
        }

        // find the fenced scope of its chain and the machine it moves to
        const chain = await Scope.chain(database.snapshot(), found.scope);
        const fenced = Scope.fenced(chain);

        return fenced?.movedTo === undefined
            ? undefined
            : { scope: fenced.object.id, machine: fenced.movedTo };
    },

    /** Read an installation a machine serves in a call's space by its identifier or name. */
    async requireServed(
        database: DatabaseConnection,
        installed: { readonly spaceId: string; readonly installation: string },
    ): Promise<Installation> {
        // take the installation served in the call's space, by its identifier or its name
        const spaceId = schema.identifier("space").parse(installed.spaceId);
        const served = await Installation.find(database, spaceId, installed.installation, "served");
        if (served !== undefined) {
            return served;
        }

        // read the installation not served yet: its status and its readiness
        const id = await identify(database, spaceId, installed.installation);
        const [row] =
            id === undefined
                ? []
                : await database
                      .select({
                          name: installation.table.name,
                          status: installation.table.status,
                          conditions: installation.table.conditions,
                          generation: installation.table.generation,
                      })
                      .from(installation.table)
                      .where(and(installation.inScope(spaceId), eq(installation.table.id, id)));
        const deployed = row?.conditions[DEPLOY_CONDITION];
        const isAwaiting =
            deployed?.reason === "WaitingForChannel" || deployed?.reason === "WaitingForRelease";

        // answer a moving space's installation with where it moves
        const moved =
            served === undefined && id !== undefined
                ? await Installation.moved(database, id, spaceId)
                : undefined;
        // send a moving space's caller to where it moves
        if (moved !== undefined) {
            throw InstallationError.of(
                "SCOPE_MOVED",
                `space '${moved.scope}' moved to '${moved.machine}'`,
                {
                    data: moved,
                },
            );
        }
        // refuse a suspended installation at once, as it serves again only once enabled
        else if (row?.status === "suspended") {
            throw InstallationError.of(
                "INSTALLATION_BLOCKED",
                `cannot reach installation '${installed.installation}': suspended`,
            );
        }
        // refuse at once an installation waiting for a release nobody published, which no wait serves
        else if (row !== undefined && isAwaiting) {
            throw InstallationError.of(
                "RELEASE_UNAVAILABLE",
                `installation '${row.name}' is unavailable: ${deployed.message}`,
            );
        }
        // refuse at once an installation the space failed to serve, which a later pass may serve
        else if (row !== undefined && Installation.isRefused(row)) {
            const serving = present(
                row.conditions[SERVE_CONDITION],
                "a refused installation's serving",
            );
            throw InstallationError.of(
                "SERVING_UNAVAILABLE",
                `installation '${row.name}' is unavailable: ${serving.message}`,
                { data: { retryAfter: NOT_SERVED_RETRY_MILLISECONDS } },
            );
        }
        // retry an installation the space does not serve yet
        else if (id !== undefined) {
            throw InstallationError.of(
                "INSTALLATION_UNAVAILABLE",
                `installation '${installed.installation}' is unavailable: this space does not serve it yet`,
                { data: { retryAfter: NOT_SERVED_RETRY_MILLISECONDS } },
            );
        }
        // refuse an installation this machine does not have
        else {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation '${installed.installation}' served by this machine in this space not found`,
            );
        }
    },

    /** Read the one installation a machine serves of a package, or of one serving its protocols. */
    async requireServing(
        database: DatabaseConnection,
        serving: {
            readonly spaceId: Identifier<"space">;
            readonly packageId: PackageId;
            /** The packages serving it: itself and each serving its protocols. */
            readonly packages: readonly PackageId[];
        },
    ): Promise<Installation> {
        // list the installations of the packages serving it, served, suspended or not
        const { spaceId, packageId, packages } = serving;
        const installed = await database
            .select({ id: installation.table.id, name: installation.table.name })
            .from(installation.table)
            .where(
                and(
                    installation.inScope(spaceId),
                    isNull(installation.table.deletedAt),
                    inArray(installation.table.packageId, [...packages]),
                ),
            );
        const [only] = installed;

        // refuse a package no installation in the space serves
        if (only === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation serving package '${packageId}' in this space not found`,
            );
        }
        // refuse several, which callers reach by their names
        else if (installed.length > 1) {
            const names = installed.map((each) => each.name).join("', '");
            throw InstallationError.of(
                "INSTALLATION_CONFLICT",
                `cannot route package '${packageId}': served by installations '${names}'`,
            );
        }

        return await Installation.requireServed(database, { spaceId, installation: only.id });
    },

    /** Find an installation of a space in a state, by its identifier or its name. */
    async find(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        reference: string,
        state: InstallationState,
    ): Promise<Installation | undefined> {
        // match the identifier as given, else the name
        const id = schema.identifier("installation").safeParse(reference);
        const keyed = id.success
            ? eq(installation.table.id, id.data)
            : eq(installation.table.name, reference);
        const [found] = await select(database, [installation.inScope(spaceId), keyed], state);

        return found;
    },

    /** List a space's installations in a state, oldest first. */
    list(
        database: DatabaseConnection,
        spaceId: Identifier<"space">,
        state: InstallationState,
    ): Promise<Installation[]> {
        return select(database, [installation.inScope(spaceId)], state);
    },
};

/** Select the installations a machine launches meeting some conditions in a state, oldest first. */
async function select(
    database: DatabaseConnection,
    conditions: readonly SQL[],
    state: InstallationState,
): Promise<Installation[]> {
    // take the enabled ones not being deleted, and of those the ones a machine serves now when asked
    const served =
        state === "served" ? [isNotNull(installation.table.currentId), Space.primary.where()] : [];
    const rows = await database
        .select({ installation: installation.table })
        .from(installation.table)
        .innerJoin(space.table, eq(space.table.id, installation.table.scope))
        .where(
            and(
                eq(installation.table.status, "enabled"),
                isNull(installation.table.deletedAt),
                ...conditions,
                ...served,
            ),
        )
        .orderBy(installation.table.createdAt, installation.table.id);

    return rows.map((row) => Table.record(installation.table, row.installation));
}

/** Read the identifier of an installation a call refers to. */
async function identify(
    database: DatabaseConnection,
    spaceId: Identifier<"space">,
    reference: string,
): Promise<Identifier<"installation"> | undefined> {
    // take an identifier as given
    const id = schema.identifier("installation").safeParse(reference);
    if (id.success) {
        return id.data;
    }

    // find a name in the call's space, served or not
    const [found] = await database
        .select({ id: installation.table.id })
        .from(installation.table)
        .where(and(installation.inScope(spaceId), eq(installation.table.name, reference)));

    return found?.id;
}
