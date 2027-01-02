import {
    GRANT_DETAIL,
    type ConsentRequest,
    PermissionPrompt,
    sudo,
} from "@destack/account/authentication";
import {
    AccessContext,
    anyone,
    Caller,
    none,
    InstallationId,
    PermissionReference,
    intersection,
    member,
    permission,
    principal,
    relation,
    resource,
    self,
    through,
    union,
    type PermissionEntry,
} from "@destack/access";
import {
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
    AWAITING_APPROVAL,
    APPROVAL_STATES,
    controlled,
    defineObject,
    FeatureReference,
    grantRequest,
    field,
    InstallationBindings,
    InstallationName,
    InstallationSource,
    LATEST_CHANNEL,
    type ObjectType,
    PackageDescription,
    propagated,
    presentable,
    Report,
    shareable,
    tracked,
    AccessChanges,
    AccessPresentation,
    Deletion,
    SYNCED,
    type ObjectOf,
    type Resource,
    type ResourceType,
    presence,
} from "@destack/object";
import type { ObjectStore } from "@destack/object/server";
import {
    ComputeDefinition,
    DeclarationName,
    DirectoryGrant,
    PackageId,
    PackageVersion,
} from "@destack/package";
import {
    type BuildReader,
    ViewDescription,
    ViewPanel,
    ViewPath,
    ViewRoute,
} from "@destack/package/manifest";
import { DeclarationReference } from "@destack/package/declare";
import { Plan } from "@destack/resource";
import { Failure, type FamilyError } from "@destack/error";
import { canonicalize, Digest, type Identifier, present, schema, Version } from "@destack/schema";
import { ObjectTypeReference, RequestId, Scope, type Subject } from "@destack/sync";
import { account, HOME_INSTALLATION, organization, space, Space } from "@destack/account/object";
import type { StackClient } from "../client/client.ts";
import { InstallationError, type InstallationReason } from "../error/index.ts";
import { InstallationRevision, installationRevision, Resolution } from "./revision.ts";
import { Database } from "./database.ts";
import { MAIN_DATABASE } from "../declare/definition.ts";
import { argument, Catalog, LocaleTag, Message, plural, t } from "@destack/locale";
import { CatalogIconName, type IconName } from "@destack/icon";
import { Hue } from "@destack/style";

/** The milliseconds a caller waits for an installation not served yet: a deploy takes seconds. */
const NOT_SERVED_RETRY_MILLISECONDS = 1000;

/** Whether a space serves an installation at its revision. */
export const READY_CONDITION = "ready";

/** Whether a space deployed an installation's revision. */
export const DEPLOYED_CONDITION = "deployed";

/** The controller deploying an installation's revision, releasing a deleted one. */
export const DEPLOY_CONTROLLER = "deploy";

/** Whether a plan targets a revision for an installation's latest change. */
export const PLANNED_CONDITION = "planned";

/** The controller planning an installation's revision, releasing a deleted one. */
export const PLAN_CONTROLLER = "plan";

/** Whether an installation's live deployments run their instances. */
export const AVAILABLE_CONDITION = "available";

/** The schema of a view of an installation's revision for a client to open. */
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
    /** The installed package's title for launchers, absent for a package without one. */
    title: Message.exactOptional(),
    /** The package's icon, absent for one of its own. */
    icon: CatalogIconName.exactOptional(),
    /** The package's color, absent for a build without a package's description. */
    color: Hue.exactOptional(),
    /** The view as the build's output mounts it. */
    description: ViewDescription,
    /** The location within the view. */
    path: ViewPath,
    /** The opening person's home space, home of the view's home types. */
    home: schema.identifier("space"),
    /** The permissions the person grants. */
    permissions: schema.array(PermissionPrompt),
});
/** A view of an installation's revision for a client to open. */
export const InstallationView = Object.assign(installationView, {
    /** Find a space's installation by name, as the client's person. */
    async find(
        stack: StackClient,
        scope: Identifier<"space">,
        view: {
            /** The address of the installation's space. */
            readonly space: string;
            /** The installation's name in the space. */
            readonly installation: string;
        },
    ): Promise<Pick<Installation, "id" | "packageId">> {
        // refuse an unknown name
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

        return { id: found.id, packageId: found.packageId };
    },

    /** Open a view of an installation as the client's person. */
    async open(
        stack: StackClient,
        scope: Identifier<"space">,
        found: Pick<Installation, "id" | "packageId">,
        view: {
            /** The address of the installation's space. */
            readonly space: string;
            /** The installation's name in the space. */
            readonly installation: string;
            /** The path at the installation's origin. */
            readonly path: string;
        },
        requested: readonly PermissionReference[],
    ): Promise<ConsentRequest> {
        // open its view
        const opened = installationView.parse(
            await stack.installation.open({
                scope,
                id: found.id,
                path: view.path,
                requested: [...requested],
            }),
        );

        // write the grant the view's launch asks its person for
        const grant: ConsentRequest = {
            type: GRANT_DETAIL,
            delegate: principal.installation.reference(scope, found.id),
            installation: view.installation,
            package: opened.package,
            packageId: found.packageId,
            ...(opened.title === undefined ? {} : { title: opened.title }),
            ...(opened.icon === undefined ? {} : { icon: opened.icon }),
            ...(opened.color === undefined ? {} : { color: opened.color }),
            space: view.space,
            permissions: opened.permissions,
        };

        return grant;
    },
});
/** A view of an installation's revision for a client to open. */
export type InstallationView = schema.Infer<typeof installationView>;

/** Why an installation's deploy waits, the reason of its deploy condition. */
export const WaitingReason = schema.enum([
    "WaitingForResources",
    "WaitingForSettings",
    "WaitingForSpace",
    "WaitingForHost",
    "WaitingForMachine",
    "WaitingForBuild",
    "WaitingForImage",
    "WaitingForReplica",
    "WaitingForChannel",
    "WaitingForRelease",
    "WaitingForEngine",
    "WaitingForPlan",
    "WaitingForFinalizers",
    "WaitingForTypes",
]);
/** Why an installation is not ready yet. */
export type WaitingReason = schema.Infer<typeof WaitingReason>;

/** The waits only a person can end, by the refusal each answers. */
const STALLS: ReadonlyMap<string, "PLAN_BLOCKED" | "RELEASE_UNAVAILABLE" | "SETTINGS_BLOCKED"> =
    new Map([
        [AWAITING_APPROVAL, "PLAN_BLOCKED"],
        ["WaitingForChannel", "RELEASE_UNAVAILABLE"],
        ["WaitingForRelease", "RELEASE_UNAVAILABLE"],
        ["WaitingForEngine", "RELEASE_UNAVAILABLE"],
        ["WaitingForSettings", "SETTINGS_BLOCKED"],
    ]);

/** What an installation waits for, by the reason. */
const WAITS: Readonly<Record<string, Message>> = {
    WaitingForBuild: t`Building the app.`,
    WaitingForImage: t`Downloading the app.`,
    WaitingForResources: t`Preparing its data.`,
    WaitingForSpace: t`Starting the app.`,
    WaitingForHost: t`Starting the app it belongs to.`,
    WaitingForMachine: t`Starting the app.`,
    [AWAITING_APPROVAL]: t`An owner of the space has to approve the app.`,
    WaitingForChannel: t`This app has no version yet.`,
    WaitingForRelease: t`This version is not published yet.`,
    WaitingForEngine: t`This app needs a newer version of Destack.`,
    WaitingForSettings: t`Some settings of the app are missing.`,
};

/** What the plan of a rollout changes, written out as fields for clients without the export. */
const InstallationChanges = schema.object(AccessChanges.shape);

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
    /** The features its capabilities need. */
    features: schema.array(FeatureReference),
    /** The release of each required package, null for none, by package. */
    requirements: schema.record(schema.string(), schema.string().nullable()),
});
/** What a deploy applies a revision against. */
export type InstallationInputs = schema.Infer<typeof InstallationInputs>;

/** A plan waiting for approval on an installation, with its digest and open approval. */
export const InstallationPlan = schema.object({
    /** The steps waiting, across the installation, those it manages and resources. */
    plan: Plan,
    /** The plan's digest from an approval. */
    digest: Digest,
    /** The approval its change request asks of the space managers, null until open. */
    approval: schema
        .object({
            /** The approval's identifier. */
            id: schema.identifier("approval"),
            /** The approver's decision. */
            state: schema.enum(APPROVAL_STATES),
        })
        .nullable(),
    /** What it lets the application do, absent from an earlier engine. */
    access: schema.array(AccessPresentation).exactOptional(),
    /** What it deletes for good, absent from an earlier engine. */
    deletions: schema.array(Deletion).exactOptional(),
    /** The version it rolls out, absent for a build or from an earlier engine. */
    version: Version.exactOptional(),
    /** The version that serves now, absent before one does or from an earlier engine. */
    current: Version.exactOptional(),
});
/** A plan waiting for approval on an installation. */
export type InstallationPlan = schema.Infer<typeof InstallationPlan>;

/** The relation of whoever has a share of an object of the installed package. */
export const GUEST = "guest";

/** A package installed in a space at a source, under a name. */
export const installation = defineObject(
    {
        name: "installation",
        plural: "installations",
        title: t`${plural(argument("count"), { one: "installed app", other: "installed apps" })}`,
        restore: "missing",
        scope: [principal.space],
        key: "name",
        fields: {
            /** The installed package. */
            packageId: field.string(PackageId).labeled(t.context("label")`package`),
            /** Where its code comes from: a release, channel, distribution, build or checkout. */
            source: field
                .json(InstallationSource)
                .default({ kind: "channel", channel: LATEST_CHANNEL }),
            /** The row its source resolves to, observed by its controller. */
            version: field.reference().optional().hidden(),
            /** The machine whose checkout it selects, absent for another source. */
            machine: field.reference(principal.machine).optional().hidden(),
            /** The digest of the declarations its checkout serves, observed by its machine. */
            declarations: field.string(Digest).optional().hidden(),
            /** The failure its checkout's server met instead of serving. */
            failure: field.json(Failure).optional(),
            /** When its checkout last saved a change. */
            savedAt: field
                .time()
                .optional()
                .labeled(t.context("label")`saved`),
            /** The targets it selects for its package's declarations. */
            bindings: field.json(InstallationBindings).default({}).guard({ read: "write" }),
            /** The space-local address. */
            name: field.string(InstallationName).labeled(t.context("label")`name`),
            /** Whether the installation should serve requests. */
            status: field
                .enum(["enabled", "suspended"])
                .default("enabled")
                .labeled(t.context("label")`status`),
            /** Workload compute settings checked against package and machine policy. */
            compute: field.json(schema.record(DeclarationName, ComputeDefinition)).default({}),
            /** The digest of the joined plan the installation asks to roll out. */
            rollout: field.string(Digest).optional().hidden(),
            /** What the plan of the rollout lets it do and deletes, as its approver reads it. */
            changes: field.json(InstallationChanges).optional().hidden(),
            /** The directories granted to the package's `files` ability, each with its access. */
            directories: field
                .json(schema.array(DirectoryGrant))
                .default([])
                .guard({ read: "write" }),
            /** How it came: installed by someone, or automatically for another that requires it. */
            kind: field
                .enum(["manual", "automatic"])
                .default("manual")
                .labeled(t.context("label")`updates`),
            /** Whether the space lets its views run in Home's page, else in their own frame. */
            trust: field
                .enum({
                    trusted: { title: t.context("option")`Trusted`, icon: "shield-check" },
                    untrusted: { title: t.context("option")`Isolated`, icon: "frame" },
                })
                .default("untrusted")
                .labeled(t.context("label")`trust`),
            /** What removing the installation does with its data. */
            reclaim: field
                .enum(["retain", "delete"])
                .default("retain")
                .labeled(t.context("label")`data after removal`),
            /** The installation of its space it is browsable below, absent at the top. */
            parent: field
                .reference((): ObjectOf<{ identity: "installation" }> => installation)
                .local()
                .optional()
                .labeled(t.context("label")`parent`),

            /** The principal submitting the targeted revision, absent before the first one. */
            submittedBy: field.subject().optional().hidden(),
            /** The image of the host's release it targets. */
            hostImage: field.string(Digest).optional().hidden(),
            /** The revision the plan chose for it to run, absent before the first plan. */
            desired: field
                .reference(() => installationRevision)
                .local()
                .optional()
                .labeled(t.context("label")`desired`),
            /** The machine, features and releases its last deploy ran against, absent before it. */
            inputs: field.json(InstallationInputs).optional(),
            /** The changes its deploy waits for, all before it runs, absent while none. */
            waits: field.json(schema.array(InstallationWait)).optional(),
            /** The revision it deployed last, absent before the first deploy. */
            deployed: field
                .reference(() => installationRevision)
                .local()
                .optional()
                .labeled(t.context("label")`deployed`),
            /** The revision that takes traffic now, absent before the space serves one. */
            current: field
                .reference(() => installationRevision)
                .local()
                .optional()
                .labeled(t.context("label")`current`),
            /** The revision whose build took traffic before, absent for the first build. */
            previous: field
                .reference(() => installationRevision)
                .local()
                .optional()
                .labeled(t.context("label")`previous`),
            /** The installed package's title, the creator's until its build presents one. */
            title: field
                .message()
                .optional()
                .labeled(t.context("label")`title`),
            /** The installed package's main view, absent for a service without one. */
            view: field.string(DeclarationName).optional().hidden(),
            /** The panels of the main view, drawn by a shell beside the package's tabs. */
            panels: field.json(schema.array(ViewPanel)).default([]),
            /** The routes of the main view, by which a shell opens a list or an object in it. */
            routes: field.json(schema.array(ViewRoute)).default([]),
            /** The main view's actions that run without a selection, offered in its app's menu. */
            actions: field.json(schema.array(DeclarationReference)).default([]),
            /** The languages the installed build has catalogs of. */
            locales: field.json(schema.array(LocaleTag)).default([]),
        },
        attachments: [grantRequest.attach({ by: "control" }), presence.attach({ by: "read" })],
        identify: InstallationId.identify,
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
            deployedInstallation: {
                kind: "foreignKey",
                on: ["id", "deployed"],
                references: { object: () => installationRevision, on: ["installation", "id"] },
                onDelete: "no action",
            },
            currentInstallation: {
                kind: "foreignKey",
                on: ["id", "current"],
                references: { object: () => installationRevision, on: ["installation", "id"] },
                onDelete: "no action",
            },
            previousInstallation: {
                kind: "foreignKey",
                on: ["id", "previous"],
                references: { object: () => installationRevision, on: ["installation", "id"] },
                onDelete: "no action",
            },
        },
        access: {
            represents: principal.installation,
            attributes: {
                scope: "string",
                name: "string",
                rollout: "string",
                "version-type": "string",
                "version-id": "string",
            },
            relations: {
                [GUEST]: {
                    subjects: [
                        principal.user,
                        principal.installation,
                        principal.agent,
                        principal.contact,
                        principal.group.members("member"),
                        account.members("member"),
                        organization.members("member"),
                        principal.user.all(),
                        anyone.all(),
                    ],
                    grantedBy: "control",
                },
            },
            permissions: {
                read: union(through("scope", "read"), relation("machine")),
                list: union(permission("open"), relation("machine")),
                create: none(),
                write: none(),
                delete: none(),
                purge: through("scope", "manage"),
                replicate: self(),
                run: self(),
                observe: none(),
                control: union(self(), relation("machine"), through("scope", "manage")),
                analyze: none(),
                reveal: none(),
                apply: none(),
                revert: none(),
                open: union(
                    through("scope", "read"),
                    member(),
                    relation(GUEST),
                    intersection(through("scope", "list"), resource({ name: HOME_INSTALLATION })),
                ),
            },
            guard: {
                read: "read",
                except: [
                    "name",
                    "title",
                    "icon",
                    "color",
                    "packageId",
                    "view",
                    "panels",
                    "routes",
                    "locales",
                    "revision",
                    "trust",
                ],
            },
            descriptions: { read: t.context("option")`which devices people use` },
            reserved: ["replicate", "run", "revert"],
            elevated: { purge: sudo },
        },
        traits: [
            presentable({
                title: "title",
                icon: true,
                color: true,
                properties: ["current", "desired", "status", "trust", "kind", "parent"],
            }),
            controlled({
                approval: true,
                conditions: {
                    [PLANNED_CONDITION]: {
                        controller: PLAN_CONTROLLER,
                        title: t.context("label")`Plan`,
                        reasons: WAITS,
                    },
                    [DEPLOYED_CONDITION]: {
                        controller: DEPLOY_CONTROLLER,
                        title: t.context("label")`Setup`,
                        reasons: WAITS,
                    },
                },
                finalizers: [DEPLOY_CONTROLLER, PLAN_CONTROLLER],
                stalls: [...STALLS.keys()],
            }),
            propagated({}),
            shareable({ by: "write" }),
            tracked({
                by: "revert",
                isPermanent: true,
                isSilent: true,
                where: { "source.kind": { ne: "distribution" } },
                except: [
                    "version",
                    "machine",
                    "declarations",
                    "failure",
                    "savedAt",
                    "rollout",
                    "submittedBy",
                    "hostImage",
                    "inputs",
                    "waits",
                    "deployed",
                    "current",
                    "previous",
                    "title",
                    "view",
                    "panels",
                    "routes",
                    "actions",
                    "locales",
                ],
            }),
        ],
    },
    (method) => ({
        list: method.list(),
        create: method.create({
            title: t.context("action")`Add`,
            question: t`Add ${argument("objects")}?`,
            success: t`${argument("objects")} added`,
            failure: t`Could not add ${argument("objects")}`,
            fields: [
                "packageId",
                "name",
                "source",
                "bindings",
                "status",
                "compute",
                "directories",
                "kind",
                "trust",
                "parent",
                "title",
                "icon",
                "color",
            ],
        }),
        update: method.update({
            fields: [
                "source",
                "bindings",
                "status",
                "compute",
                "directories",
                "kind",
                "trust",
                "parent",
            ],
        }),
        delete: method.delete({
            title: t.context("action")`Remove`,
            question: t`Remove ${argument("objects")} from ${argument("space")}?`,
            description: t`Your data stays in the space.`,
            success: t`${argument("objects")} removed`,
            failure: t`Could not remove ${argument("objects")}`,
            event: t`removed ${argument("objects")}`,
        }),

        /** Uninstall the installation and delete its data. */
        purge: method.mutation({
            title: t.context("action")`Remove and delete data`,
            icon: "trash",
            permission: "purge",
            question: t`Remove ${argument("objects")} from ${argument("space")} and delete its data?`,
            description: t`You cannot undo this.`,
            success: t`${argument("objects")} removed`,
            failure: t`Could not remove ${argument("objects")}`,
            event: t`removed ${argument("objects")} and deleted its data`,
            isDestructive: true,
            isPredicted: false,
            isUndoable: false,
        }),

        /** Read the plan awaiting approval and its digest, null when none waits. */
        plan: method.query({
            title: t.context("action")`Plan`,
            isHidden: true,
            permission: "read",
            output: InstallationPlan.nullable(),
        }),

        /** Target the revision of what the installation follows and apply what its plan allows. */
        reconcile: method.mutation({
            title: t.context("action")`Reconcile`,
            isHidden: true,
            success: t`Setup of ${argument("objects")} started again`,
            failure: t`Could not start the setup of ${argument("objects")} again`,
            permission: "apply",
            input: schema.object({
                /** The space's build to target, absent to take the build of what it follows. */
                build: schema.identifier("build").exactOptional(),
            }),
            // read late: revisions import this module
            prepared: schema.lazy(() => Resolution),
        }),

        /** Apply the revision it targets: grant, bind and deploy it, or drain and remove it. */
        deploy: method.mutation({
            permission: "apply",
            visibility: "package",
            input: schema.object({}),
            output: schema.object({}),
        }),

        /** Record what its checkout's server serves or saves, or its failure. */
        declare: method.mutation({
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
            permission: "write",
            visibility: "package",
            input: schema.object({
                /** The image of the host's release of its package. */
                hostImage: Digest,
            }),
        }),

        /** Apply an approved plan by its digest. */
        apply: method.mutation({
            permission: "apply",
            visibility: "installation",
            input: schema.object({
                /** The digest of the approved plan. */
                plan: Digest,
            }),
        }),

        /** Read the build and view a client opens at a location, in the opening person's home. */
        open: method.query({
            title: t.context("action")`Open`,
            isHidden: true,
            permission: "open",
            isAudited: true,
            input: schema.object({
                /** The path at the installation's origin. */
                path: ViewPath,
                /** The permissions the page's calls request. */
                requested: schema.array(PermissionReference),
            }),
            output: installationView,
        }),
    }),
);

/** A persisted installation record. */
export type Installation = SelectRecord<typeof installation.table>;

/** Which installations a read takes: the launchable ones, or those served now. */
export type InstallationState = "launchable" | "served";

/** Why a space does not serve an installation. */
export const InstallationRefusal = schema.object({
    /** The cause: a refused, failed or waiting one. */
    reason: schema.enum([
        "Refused",
        "WaitingForTypes",
        "LoadFailed",
        "MigrationFailed",
        "StartFailed",
    ]),
    /** The cause in words. */
    message: schema.string(),
});
/** Why a space does not serve an installation. */
export type InstallationRefusal = schema.Infer<typeof InstallationRefusal>;

/** What came of an installation as its space started it. */
export interface InstallationOutcome {
    /** The revision it serves, null while it serves none. */
    readonly revisionId: Identifier<"installation-revision"> | null;
    /** Why it does not serve the revision it targets, null while it does. */
    readonly refusal: InstallationRefusal | null;
}

/** How an installation's package presents itself: title, icon, color, main view and places. */
export interface InstallationPresentation {
    /** The package's title. */
    readonly title: Message;
    /** The package's icon, from its icon set. */
    readonly icon: { readonly icon: IconName };
    /** The hue the package's tile draws on. */
    readonly color: Hue;
    /** The package's main view, null for a service. */
    readonly view: string | null;
    /** The panels of the main view, drawn by a shell beside its tabs. */
    readonly panels: readonly ViewPanel[];
    /** The routes of the main view. */
    readonly routes: readonly ViewRoute[];
    /** The actions of the main view that run without a selection. */
    readonly actions: readonly DeclarationReference[];
    /** The languages the build has catalogs of. */
    readonly locales: readonly LocaleTag[];
}

/** How an installation's package presents itself. */
export const InstallationPresentation = {
    /** Present a package by its description, its views by name and its languages. */
    from(
        description: Pick<PackageDescription, "title" | "icon" | "color">,
        views: Readonly<
            Record<string, Pick<ViewDescription, "categories" | "panels" | "routes" | "actions">>
        >,
        locales: readonly LocaleTag[] = [],
    ): InstallationPresentation {
        // take its main view, and that view's panels, routes and actions, none for a service
        const { title, icon, color } = description;
        const view = ViewDescription.main(views) ?? null;
        const main = view === null ? undefined : present(views[view], `the view '${view}'`);

        return {
            title,
            icon: { icon },
            color,
            view,
            panels: main?.panels ?? [],
            routes: main?.routes ?? [],
            actions: main?.actions ?? [],
            locales,
        };
    },

    /** Read how a build's package presents itself, none for a build declaring no package. */
    async of(build: BuildReader): Promise<InstallationPresentation | null> {
        // read the package's own declaration, absent from some platform service builds
        const declared = await PackageDescription.of(build);
        if (declared === undefined) {
            return null;
        }

        // read the languages of its own catalogs
        const locales = (await build.files()).flatMap((file) => {
            const catalog = Catalog.at(file.path);

            return catalog === undefined || catalog.dependency !== undefined
                ? []
                : [catalog.locale];
        });

        return InstallationPresentation.from(
            declared,
            ViewDescription.list(build.manifest),
            locales,
        );
    },
};

/** A package an installation requires, at the release its build has of it. */
export interface PackageRequirement {
    /** The installation requiring it. */
    readonly by: Installation;
    /** The required package at the release the requiring build has of it. */
    readonly package: PackageVersion;
}

/** The installations of a space: reads, access, relations and releases. */
export const Installation = {
    /** Trust an app its space's account or an accredited one publishes, and isolate others. */
    trust(
        publisher: Identifier<"account">,
        owner: Identifier<"account">,
        accredited: ReadonlySet<Identifier<"account">>,
    ): Installation["trust"] {
        return publisher === owner || accredited.has(publisher) ? "trusted" : "untrusted";
    },

    /** Refuse uninstalling the space's Home, which only deleting the space removes. */
    requireUninstallable({ name }: Pick<Installation, "name">): void {
        if (name === HOME_INSTALLATION) {
            throw InstallationError.of(
                "HOME_BLOCKED",
                `cannot uninstall '${name}': it is the space's Home, removed only with the space`,
            );
        }
    },

    /** Describe an installation's deploy waiting for a reason. */
    waiting(reason: WaitingReason, message: string): Report {
        return { decision: { status: "unknown", reason, message } };
    },

    /** Describe an installation waiting for an image this machine lacks. */
    waitingForImage(image: Digest): Report {
        const message = `waiting for image ${image}, which this machine does not have yet`;

        return Installation.waiting("WaitingForImage", message);
    },

    /** Describe an installation waiting for its space to read the channel it follows. */
    waitingForReplica(name: string): Report {
        return Installation.waiting(
            "WaitingForReplica",
            `looking up its release on channel '${name}'`,
        );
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

    /** Describe an installation waiting for an engine that runs its release. */
    waitingForEngine(version: string, destack: string): Report {
        return Installation.waiting(
            "WaitingForEngine",
            `release '${version}' does not run on Destack '${destack}'`,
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
        installed: Pick<Installation, "source">,
        image: Digest,
        trusted: ReadonlySet<Digest>,
    ): boolean {
        return InstallationSource.isDistribution(installed.source) && !trusted.has(image);
    },

    /** List the packages an installation requires installed: every dependency of its build. */
    requires(
        row: Installation,
        revision: Pick<InstallationRevision, "dependencies">,
    ): PackageRequirement[] {
        return revision.dependencies.map((dependency) => ({
            by: row,
            package: dependency.package,
        }));
    },

    /**
     * Resolve a space's installations against what their roots require.
     *
     * Roots keep what they require transitively, like a package manager's dependencies.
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

    /** Describe each permission as a person reads it. */
    describe(
        entries: readonly PermissionEntry[],
        objects: readonly ObjectType[],
    ): PermissionPrompt[] {
        // key the known types by their policy: their own, or the principal kind they represent
        const types = new Map(
            objects.map((type) => [ObjectTypeReference.key(type.typeReference), type] as const),
        );

        // describe each by its type's policy, refusing one of a policy no known type keys
        const find = (reference: ObjectTypeReference): ObjectType => {
            // find the type keyed by the permission's policy
            const key = ObjectTypeReference.key(reference);
            const declaring = types.get(key);
            if (declaring === undefined) {
                throw InstallationError.of(
                    "DEFINITION_INVALID",
                    `type '${key}' is invalid: unknown to the space`,
                );
            }

            return declaring;
        };

        return entries.map(({ within, permission: entry }) => ({
            entry,
            within,
            access: AccessPresentation.of(entry, find),
        }));
    },

    /** Read a space's installations. */
    async read(snapshot: Snapshot, spaceId: Identifier<"space">): Promise<Installation[]> {
        return await snapshot.read(installation.table).findMany({ where: { scope: spaceId } });
    },

    /** List the refusals a space's serving outcomes give its installations, at each change. */
    refusals(
        rows: readonly Installation[],
        outcomes: ReadonlyMap<Identifier<"installation">, InstallationOutcome>,
    ): Map<Identifier<"installation">, Error> {
        return new Map(
            rows.flatMap((row) => {
                // answer a refusal its row does not record yet
                const outcome = outcomes.get(row.id);
                const refusal =
                    outcome === undefined ? undefined : Installation.refusal(row, outcome);
                const report = Installation.served(outcome);

                return refusal === undefined || Report.isRecorded(row, report, READY_CONDITION)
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
        outcomes: ReadonlyMap<Identifier<"installation">, InstallationOutcome>,
        signal: AbortSignal,
    ): Promise<readonly Installation[]> {
        // read the builds of the revisions served before and now
        const ids = rows.flatMap((row) => [row.current?.id, outcomes.get(row.id)?.revisionId]);
        const revisions = await store.database
            .snapshot()
            .read(installationRevision.table)
            .findMany({ where: { id: { in: ids.filter((id) => typeof id === "string") } } });
        const builds = new Map(revisions.map((each) => [each.id, each.build.id]));

        // report each one's served revision, and why the space serves none of it
        const calls = rows.flatMap((row) => {
            // describe what the space serves of it, and skip one it records already
            const outcome = outcomes.get(row.id);
            const served = outcome?.revisionId ?? null;
            const report = Installation.served(outcome);
            const isReplaced =
                row.current !== null &&
                served !== null &&
                builds.get(row.current.id) !== builds.get(served);
            const isRecorded =
                (row.current?.id ?? null) === served &&
                Report.isRecorded(row, report, READY_CONDITION);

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
                                  previous: isReplaced ? row.current : row.previous,
                              },
                          },
                          READY_CONDITION,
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
        // record the host's image of each planned one following the host with a changed image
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
    refusal(
        installed: Pick<Installation, "desired">,
        { refusal }: InstallationOutcome,
    ): Error | undefined {
        return refusal === null || refusal.reason === "WaitingForTypes"
            ? undefined
            : Installation.blocked(installed, refusal.message);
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
        const deployed = installed.conditions[DEPLOYED_CONDITION];
        const isReached =
            deployed?.status === "true" ||
            deployed?.reason === "WaitingForSpace" ||
            deployed?.reason === "WaitingForPlan";

        return deployed?.observedGeneration === installed.generation && isReached;
    },

    /** Read the revision it runs: the one it deployed last. */
    revision(
        installed: Pick<Installation, "desired" | "deployed" | "current" | "inputs">,
    ): Installation["deployed"] {
        // derive it for a row an earlier release deployed, which records its inputs
        const { desired, deployed, current, inputs } = installed;

        return deployed ?? current ?? (inputs === null ? null : desired);
    },

    /** Report whether deploy applied the latest change. */
    isApplied(installed: Pick<Installation, "conditions" | "generation">): boolean {
        // read the deploy's decision at the latest change, counting a wait for a plan as applied
        const deployed = installed.conditions[DEPLOYED_CONDITION];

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

    /** Report whether its latest change is planned, also where its update waits for approval. */
    isPlanned(installed: Pick<Installation, "generation" | "conditions" | "plan">): boolean {
        // count a waiting or refused update, which leaves the revision it runs
        const planned = installed.conditions[PLANNED_CONDITION];

        return (
            planned?.observedGeneration === installed.generation &&
            (planned.status === "true" || installed.plan !== null)
        );
    },

    /** Report whether its space refuses to serve the generation it targets. */
    isRefused(installed: Pick<Installation, "conditions" | "generation">): boolean {
        const served = installed.conditions[READY_CONDITION];

        return served?.observedGeneration === installed.generation && served.status === "false";
    },

    /** Refuse an installation its space does not serve, retrying only while it installs. */
    unavailable(
        installed: Pick<Installation, "name" | "status" | "conditions" | "generation">,
    ): FamilyError<InstallationReason> {
        // read what keeps it from current
        const cause = installation.cause(installed);
        const condition = cause?.condition ?? null;

        // refuse a suspended installation at once: it serves again only when enabled
        if (installed.status === "suspended") {
            return InstallationError.of(
                "INSTALLATION_BLOCKED",
                `cannot reach installation '${installed.name}': suspended`,
            );
        }
        // retry an installation whose server restarts
        else if (Installation.isRefused(installed)) {
            const served = present(
                installed.conditions[READY_CONDITION],
                "a refused installation's serve condition",
            );

            // refuse a release that cannot change the installation's data at once
            if (served.reason === "MigrationFailed") {
                return InstallationError.of(
                    "MIGRATION_BLOCKED",
                    `cannot serve installation '${installed.name}': ${served.message}`,
                );
            }

            return InstallationError.of(
                "SERVING_UNAVAILABLE",
                `installation '${installed.name}' is unavailable: ${served.message}`,
                { retryAfter: NOT_SERVED_RETRY_MILLISECONDS },
            );
        }
        // refuse a failed installation at once, with its failure
        else if (cause?.progress === "failed" && condition !== null) {
            return InstallationError.of(
                "INSTALLATION_BLOCKED",
                `cannot reach installation '${installed.name}': ${condition.message}`,
            );
        }
        // refuse at once an installation that waits on a person
        else if (cause?.progress === "stalled" && condition !== null) {
            return InstallationError.of(
                present(STALLS.get(condition.reason), `the refusal of '${condition.reason}'`),
                `installation '${installed.name}' is unavailable: ${condition.message}`,
            );
        }
        // retry an installation that installs or is not reconciled yet
        else {
            return InstallationError.of(
                "INSTALLATION_UNAVAILABLE",
                `installation '${installed.name}' is unavailable: this space does not serve it yet`,
                { retryAfter: NOT_SERVED_RETRY_MILLISECONDS },
            );
        }
    },

    /** Decide the serve condition: served, waiting on types, or refused. */
    served(outcome: InstallationOutcome | undefined): Report {
        // decide nothing for one the space has not loaded
        if (outcome === undefined) {
            return {};
        }
        // decide a served one true
        else if (outcome.refusal === null) {
            return { decision: { status: "true", reason: SYNCED, message: "" } };
        }
        // wait on the installation's types
        else if (outcome.refusal.reason === "WaitingForTypes") {
            return { decision: { status: "unknown", ...outcome.refusal } };
        }
        // fail a refused one
        else {
            return { decision: { status: "false", ...outcome.refusal } };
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

        // answer a moving space's installation with where it moves
        const moved =
            id === undefined ? undefined : await Installation.moved(database, id, spaceId);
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
        // refuse an installation its space does not serve yet
        else if (row !== undefined) {
            throw Installation.unavailable(row);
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

        // find one that never served yet, whose protocols are unknown, unless it failed or waits on a person
        const others =
            only === undefined ? await Installation.read(database.snapshot(), spaceId) : [];
        const deploying = others.find(
            (row) =>
                row.deletedAt === null &&
                row.current === null &&
                InstallationError.is(Installation.unavailable(row), "INSTALLATION_UNAVAILABLE"),
        );

        // retry a package it may serve
        if (deploying !== undefined) {
            throw InstallationError.of(
                "INSTALLATION_UNAVAILABLE",
                `package '${packageId}' is unavailable: installation '${deploying.name}' still deploys`,
                { retryAfter: NOT_SERVED_RETRY_MILLISECONDS },
            );
        }
        // refuse a package no installation in the space serves
        else if (only === undefined) {
            throw InstallationError.of(
                "INSTALLATION_NOT_FOUND",
                `installation serving package '${packageId}' in this space not found`,
            );
        }
        // refuse several, reached by their names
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
