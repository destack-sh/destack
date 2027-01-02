import {
    answer,
    EVERY_SCOPE,
    type MethodCall,
    type MethodCallOf,
    type ObjectType,
    relationship,
    type RowShape,
    Shape,
} from "@destack/object";
import objectPackage from "@destack/object/package";
import { accessRequests, approveAccess, rejectAccess } from "../object/access.ts";
import { approvals } from "../object/approval.ts";
import { change } from "../object/change.ts";
import { mention } from "../object/mention.ts";
import { reactions } from "../object/reaction.ts";
import { reminded } from "../object/reminder.ts";
import { share, spaceShare } from "../object/share.ts";
import { reply, thread } from "../object/thread.ts";
import type { TableCondition } from "@destack/db";
import type { Snapshot } from "@destack/db/database";
import { type AccessContext, Caller, Grant, principal, Role } from "@destack/access";
import { Account, account, agent, group, space, user } from "@destack/account/object";
import { notice } from "../object/notice.ts";
import { subscription } from "../object/subscription.ts";
import type { ServerDefinition } from "@destack/object/server";
import { installation } from "@destack/installation/object";
import type { PackageId } from "@destack/package";
import { NotificationError } from "../error/error.ts";
import { Localization } from "@destack/locale";
import { type Duration, type Identifier, present, schema } from "@destack/schema";
import {
    NOTIFICATION_KIND,
    NotificationDescription,
    NotificationType,
    type NotifyInput,
    type Occurrence,
} from "../notification/notification.ts";
import { Recipient } from "../message/recipient.ts";
import { type ObjectReference, Scope, type Subject } from "@destack/sync";
import notificationHandler from "../object/notification.handler.ts";
import type notificationPackage from "../package.ts";
import { noticeServer } from "./notice.ts";
import { notificationServer } from "./notification.ts";
import { reminderServer } from "./reminder.ts";
import { summaryServer } from "./summary.ts";
import type { NotificationOptions } from "./options.ts";
import { controlState } from "./state.ts";
import { subscriptionServer } from "./subscription.ts";

/** The engine's rules, which every package takes after the rules its release declares. */
export const ENGINE_RULES = [
    change,
    mention,
    share,
    spaceShare,
    thread,
    reply,
    reminded,
    reactions,
    approvals,
    accessRequests,
];

/** The actions on the engine's notices that Home runs as its person alone. */
const PERSONAL_ACTIONS: ReadonlySet<string> = new Set([
    answer.name,
    approveAccess.name,
    rejectAccess.name,
]);

/** The principals who take part in objects. */
const PARTICIPANTS = [user, agent] as const;

/** How long a push service stores a message for an offline browser by default: one day. */
const PUSH_TTL: Duration = { days: 1 };

/** The relation of a group's members. */
const MEMBER = "member";

/** The people of one page of an audience by default, as one transaction of notices. */
const BATCH = 100;

/** The keys reconciled at once by default. */
const CONCURRENCY = 16;

/** The home a store serves: its space and the person whose personal account it is the home of. */
interface Home {
    /** The home space. */
    readonly space: Identifier<"space">;
    /** The person whose home it is. */
    readonly person: Subject;
    /** The groups the person is a member of, in a stable order. */
    readonly groups: readonly string[];
}

/** The notification package's server in a store: its tuning. */
export class NotificationServer {
    /** The people of one page of an audience. */
    readonly batch: number;
    /** The keys each controller reconciles at once. */
    readonly concurrency: number;
    /** How long a push service stores a message for an offline browser. */
    readonly pushTtl: Duration;

    /** Serve notifications with the given tuning, the defaults elsewhere. */
    constructor(options: NotificationOptions) {
        // take each option, else its default
        this.batch = options.batch ?? BATCH;
        this.concurrency = options.concurrency ?? CONCURRENCY;
        this.pushTtl = options.pushTtl ?? PUSH_TTL;
    }

    /** Read a notification the space's installed release declares, refusing an undeclared one. */
    async notification(
        context: Pick<MethodCall, "declarations">,
        packageId: PackageId,
        name: string,
    ): Promise<NotificationType> {
        // take an engine rule of the package
        const engine = ENGINE_RULES.find(
            (rule) => rule.description.package.id === packageId && rule.name === name,
        );
        if (engine !== undefined) {
            return engine;
        }

        // look the notification up in the release's declarations
        const declarations = await context.declarations(NOTIFICATION_KIND, packageId);
        const declared = declarations.find((each) => each.name === name);
        if (declared === undefined) {
            throw NotificationError.of(
                "NOTIFICATION_INVALID",
                `notification '${name}' is invalid: unknown to this package`,
            );
        }

        return NotificationType.of(declared.description);
    }

    /** Read who runs the action of a notice: its caller, or in Home the app that declares it. */
    async caller(
        type: NotificationType,
        context: MethodCallOf<typeof notice, "act">,
    ): Promise<AccessContext> {
        // run the action of a caller acting directly
        const { caller, input, now, scope, target } = context;
        if (caller.actors.length === 0) {
            return caller;
        }
        // require Home of any other caller
        else if (!(await context.canApprove())) {
            throw NotificationError.of(
                "ACTOR_DENIED",
                `action '${input.action}' is forbidden: a notice is answered by its person or in Home`,
            );
        }

        // run a listed action of the engine as the person alone
        const isEngine = ENGINE_RULES.includes(type);
        if (isEngine && PERSONAL_ACTIONS.has(input.action)) {
            return Caller.alone(caller);
        }

        // run any other within the person's grant to the app
        const where = { packageId: target.packageId };
        const installed = present(
            await context.read(installation).findFirst({ where }),
            `the installation of '${target.packageId}'`,
        );
        const parties = {
            delegator: caller.subject,
            delegate: principal.installation.reference(scope, installed.id),
        };
        const reader = context.execution.transaction.view();
        const { actors, grants, permissions } = await Grant.act(reader, parties, now);

        return { ...caller, actors, grants, permissions };
    }

    /** Read the rules on an object type, the ones naming people first. */
    async rules(
        context: Pick<MethodCall, "declarations">,
        type: ObjectType,
    ): Promise<NotificationType[]> {
        // read the declarations unchecked, as a refusal would stop writes, and `act` checks them
        const declared = await context.declarations(NOTIFICATION_KIND, type.package.id);
        const rules = [
            ...declared.map((each) => new NotificationType(each.description)),
            ...ENGINE_RULES,
        ];

        // list the type's rules, those naming people first
        return rules
            .filter(
                ({ description: { on } }) =>
                    on !== undefined && (on.object === "any" || type.isTypeOf(on.object)),
            )
            .toSorted((left, right) => Number(right.isNamed) - Number(left.isNamed));
    }

    /** Notify recipients of a rule, rendered in each person's locale. */
    async notify(
        context: MethodCall,
        rule: NotificationType,
        input: NotifyInput,
        at: Pick<Occurrence, "occurredAt" | "actor">,
    ): Promise<void> {
        // render in each recipient's locale, in the texts of the package declaring the parent's type
        const { package: declaring } = context.requireType(input.parent);
        const packages = [rule.reference.packageId, declaring.id, objectPackage.id];
        const localize = async (person: Subject) =>
            this.localization(context, packages, await Recipient.profile(context, person));
        await rule.notify(localize, context, input, at);
    }

    /** Localize text for a person in packages' catalogs. */
    async localization(
        context: Pick<MethodCall, "catalogs">,
        packageIds: readonly PackageId[],
        profile: Pick<Recipient, "locale" | "timeZone">,
    ): Promise<Localization> {
        // read each package's catalogs once
        const unique = [...new Set(packageIds)];
        const catalogs = await Promise.all(unique.map((packageId) => context.catalogs(packageId)));

        return Localization.of(profile.locale, catalogs.flat(), {
            timeZone: profile.timeZone,
            bidiIsolation: "none",
        });
    }

    /** Define the package's server: its types, their delivery and summaries, and home follows. */
    definition(): ServerDefinition<typeof notificationPackage> {
        return {
            handlers: [notificationHandler],
            objects: {
                notice: noticeServer(this),
                subscription: subscriptionServer,
                notification: notificationServer(this),
                summary: summaryServer(this),
                reminder: reminderServer,
            },
            kinds: [
                {
                    kind: NOTIFICATION_KIND,
                    controllers: (store, description) =>
                        controlState(
                            store,
                            NotificationType.of(NotificationDescription.parse(description)),
                        ),
                },
            ],
            follows: [relationship, space, notice, ...PARTICIPANTS],
            shapes: [...NotificationServer.#homeShapes(), NotificationServer.#participants()],
        };
    }

    /** Follow the profile of each principal who takes part in the space's objects. */
    static #participants(): RowShape {
        return Shape.per(subscription, {
            parameters: async () => undefined,
            where: () => ({ owner: { packageId: principal.user.package.id } }),
            shape: async ({ owner }) => {
                const type = PARTICIPANTS.find((each) => each.identifies(owner.id));

                return type === undefined
                    ? undefined
                    : {
                          scope: Scope.universe.id,
                          queries: [
                              type.query({
                                  scope: EVERY_SCOPE,
                                  where: { id: type.identifier(owner.id) },
                              }),
                          ],
                      };
            },
        });
    }

    /** Follow a home's person's relationships, and their notices and shares in related spaces. */
    static #homeShapes(): readonly RowShape[] {
        return [
            // follow the person's relationships where the store's own space is their home
            Shape.per(space, {
                reads: [account.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => ({ id: { in: home === undefined ? [] : [home.space] } }),
                shape: async (_row, home) =>
                    home === undefined
                        ? undefined
                        : {
                              scope: Scope.universe.id,
                              queries: [
                                  relationship.query({
                                      scope: EVERY_SCOPE,
                                      where: {
                                          subject: {
                                              type: principal.user.name,
                                              id: home.person.id,
                                          },
                                      },
                                  }),
                              ],
                              subject: home.person,
                          },
            }),
            // follow the person's notices and shares in each space a relationship relates them to
            Shape.per(relationship, {
                reads: [account.table, relationship.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => NotificationServer.#personal(home),
                shape: async (row, home) => {
                    const related = NotificationServer.#relatedSpace(row.object);

                    return home === undefined || related === undefined || related === home.space
                        ? undefined
                        : NotificationServer.#received(related, home);
                },
            }),
            // follow each of those spaces itself, whose title emails show
            Shape.per(relationship, {
                reads: [account.table, relationship.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => NotificationServer.#personal(home),
                shape: async (row, home) => {
                    const related = NotificationServer.#relatedSpace(row.object);

                    return home === undefined || related === undefined || related === home.space
                        ? undefined
                        : {
                              scope: Scope.universe.id,
                              queries: [
                                  space.query({ scope: EVERY_SCOPE, where: { id: related } }),
                              ],
                              subject: home.person,
                          };
                },
            }),
            // follow the spaces of an account the person relates to, decided for the person
            Shape.per(relationship, {
                reads: [account.table, relationship.table],
                parameters: (view, home) => NotificationServer.#home(view, home),
                where: (home) => NotificationServer.#personal(home),
                shape: async (row, home) => {
                    const related = schema.identifier("account").safeParse(row.object.id);

                    return home === undefined || !related.success
                        ? undefined
                        : {
                              scope: Scope.universe.id,
                              queries: [
                                  space.query({
                                      scope: EVERY_SCOPE,
                                      where: { scope: related.data },
                                  }),
                              ],
                              subject: home.person,
                          };
                },
            }),
            // follow the person's notices and shares in a space of an account they relate to
            Shape.per(space, {
                reads: [account.table, relationship.table],
                parameters: (view, home) => NotificationServer.#related(view, home),
                where: (home) => ({
                    scope: { in: home === undefined ? [] : home.related },
                    id: { notIn: home === undefined ? [] : [home.space] },
                }),
                shape: async (row, home) =>
                    home === undefined ? undefined : NotificationServer.#received(row.id, home),
            }),
        ];
    }

    /** Read the home the store's space is, with its person, none outside a personal home. */
    static async #home(view: Snapshot, home: string | undefined): Promise<Home | undefined> {
        // read the person whose home the space is
        const person = home === undefined ? undefined : await Account.homeOwner(view, home);
        if (home === undefined || person === undefined) {
            return undefined;
        }

        // read the groups they are a member of
        const memberships = await view.read(relationship.table).findMany({
            where: {
                subject: { id: person.id },
                object: { type: group.name },
                relation: MEMBER,
            },
        });
        const groups = [...new Set(memberships.map(({ object }) => object.id))].toSorted();

        return { space: schema.identifier("space").parse(home), person, groups };
    }

    /** Read the home with the objects its person relates to, such as accounts. */
    static async #related(
        view: Snapshot,
        scope: string | undefined,
    ): Promise<(Home & { readonly related: readonly Identifier<"account">[] }) | undefined> {
        // read the home's person
        const home = await NotificationServer.#home(view, scope);
        if (home === undefined) {
            return undefined;
        }

        // read the objects the person relates to
        const relationships = await view
            .read(relationship.table)
            .findMany({ where: { subject: { id: home.person.id } } });

        // keep the accounts among them
        const related = relationships.flatMap((row) => {
            const parsed = schema.identifier("account").safeParse(row.object.id);

            return parsed.success ? [parsed.data] : [];
        });

        return { ...home, related };
    }

    /** Match a home's person's relationships with spaces and accounts, none outside a home. */
    static #personal(home: Home | undefined): TableCondition<typeof relationship.table> {
        return home === undefined
            ? { id: { in: [] } }
            : {
                  subject: { id: home.person.id },
                  object: { type: { in: [space.name, account.name] } },
              };
    }

    /** Follow a person's notices in a space and what it shares with them or their groups. */
    static #received(scope: string, { person, groups }: Home): Shape {
        return {
            scope,
            queries: [
                notice.query({ where: { recipient: { id: person.id } } }),
                NotificationServer.#shares({ type: principal.user.name, id: person.id }),
                ...(groups.length === 0
                    ? []
                    : [
                          NotificationServer.#shares({
                              type: principal.group.name,
                              id: { in: groups },
                          }),
                      ]),
            ],
            subject: person,
        };
    }

    /** Query the relationships that give some subjects a predefined role on an object. */
    static #shares(subject: {
        readonly type: string;
        readonly id: string | { readonly in: readonly string[] };
    }): ReturnType<typeof relationship.query> {
        // leave out a space's own roles, whose rows a relationship needs beside it
        const roles = [Role.OWNER, Role.EDITOR, Role.COMMENTER, Role.VIEWER];
        const roleId = { in: roles.map(({ id }) => id) };

        return relationship.query({
            where: { subject, object: { type: { ne: space.name } }, roleId },
        });
    }

    /** Read the space a relationship's object is or lives in, absent outside spaces. */
    static #relatedSpace(object: ObjectReference): Identifier<"space"> | undefined {
        // take a space object, else a space its object lives in
        if (space.identifies(object.id)) {
            return space.identifier(object.id);
        } else if (space.identifies(object.scope)) {
            return space.identifier(object.scope);
        }

        return undefined;
    }
}
