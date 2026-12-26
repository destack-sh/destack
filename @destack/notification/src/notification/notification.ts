import { principal } from "@destack/access";
import accountPackage from "@destack/account/package";
import { IconName } from "@destack/icon";
import { type Localization, Message } from "@destack/locale";
import { Condition, type JsonCondition, Now, type TableCondition } from "@destack/db";
import {
    ActionCall,
    type InstanceOf,
    MethodCall,
    type MethodCallOf,
    type ObjectType,
    type ResultOf,
    type Revision,
    textNode,
    TITLE_LINE,
} from "@destack/object";
import { Mention } from "@destack/object/markdown";
import installationPackage from "@destack/installation/package";
import objectPackage from "@destack/object/package";
import { defineKind, PackageId, PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { canonicalize, Duration, JsonValue, present, schema, zip } from "@destack/schema";
import { NotificationError } from "../error/error.ts";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import {
    INTERRUPTION_LEVELS,
    type InterruptionLevel,
    type Change,
    Notice,
    notice,
    NotificationName,
} from "../object/notice.ts";
import {
    NotificationActionDescription,
    type NotificationActionDefinition,
    NotificationContentDefinition,
} from "./content.ts";
import { REASONS, type Reason, Subscription, subscription } from "../object/subscription.ts";

/** The principal kinds a mention notifies. */
const PRINCIPALS = [principal.user, principal.agent];

/** The principals one page of a set's members reads: 1000 keys of about 100 bytes, some 100 KB. */
const MEMBERS = 1000;

/** The default collapse window: a quarter hour, the default email delay. */
const COLLAPSE: Duration = { minutes: 15 };

/** A notification's metadata. */
export const NotificationMetadata = schema.object({
    /** The name, in camel case. */
    name: NotificationName,
    /** The label settings show. */
    title: Message,
    /** What it tells. */
    description: Message,
    /** The icon of what happened, absent in releases before notifications had one. */
    icon: IconName.exactOptional(),
    /** How strongly it interrupts. */
    interruption: schema.enum(INTERRUPTION_LEVELS),
});

/** The change a rule reacts to. */
export const NotificationChange = schema.union([
    schema.enum(["create", "update", "grant", "change"]),
    schema.object({
        /** The field. */
        field: schema.string().min(1),
        /** The value the field changes to, any value when absent. */
        is: schema.json().exactOptional(),
    }),
]);
/** The change a rule reacts to. */
export type NotificationChange = schema.Infer<typeof NotificationChange>;

/** The people a rule notifies. */
export const Audience = schema.discriminatedUnion("kind", [
    schema.object({
        /** The subscribers of the source and its holders. */
        kind: schema.literal("subscribers"),
        /** The lowest level that hears it. */
        level: schema.enum(["participating", "all"]),
        /** The fields naming the holders whose subscribers hear it. */
        via: schema.array(schema.string().min(1)),
    }),
    schema.object({
        /** The person a subject field of the source names. */
        kind: schema.literal("field"),
        /** The subject field naming the person. */
        field: schema.string().min(1),
        /** Why the person hears of it. */
        reason: schema.enum(REASONS),
    }),
    schema.object({
        /** Every user with a permission on the source. */
        kind: schema.literal("permission"),
        /** The permission, such as `read` or `approve`. */
        permission: schema.string().min(1),
        /** Why they hear of it. */
        reason: schema.enum(REASONS),
    }),
    schema.object({
        /** The people the revision's texts start to mention. */
        kind: schema.literal("mentioned"),
    }),
    schema.object({
        /** The person the revision's share grants. */
        kind: schema.literal("shared"),
    }),
]);
/** The people a rule notifies. */
export type Audience = schema.Infer<typeof Audience>;

/** The people a state tells. */
export const StateAudience = schema.discriminatedUnion("kind", [
    schema.object({
        /** The person who created the object. */
        kind: schema.literal("creator"),
    }),
    schema.object({
        /** The person a subject field of the object names. */
        kind: schema.literal("field"),
        /** The subject field naming the person. */
        field: schema.string().min(1),
        /** Why the person hears of it. */
        reason: schema.enum(REASONS),
    }),
    schema.object({
        /** Every user with a permission on the object but the one who created it. */
        kind: schema.literal("permission"),
        /** The permission, such as `approve`. */
        permission: schema.string().min(1),
        /** Why they hear of it. */
        reason: schema.enum(REASONS),
    }),
    schema.object({
        /** Every user with a permission on one of the rows but the one who created it. */
        kind: schema.literal("rows"),
        /** The permission, such as `decide`. */
        permission: schema.string().min(1),
        /** Why they hear of it. */
        reason: schema.enum(REASONS),
    }),
    schema.object({
        /** The person a subject field of each row names, but for a row of their own. */
        kind: schema.literal("rowField"),
        /** The subject field naming the person. */
        field: schema.string().min(1),
        /** Why the person hears of it. */
        reason: schema.enum(REASONS),
    }),
]);
/** The people a state tells. */
export type StateAudience = schema.Infer<typeof StateAudience>;

/** A state a notification tells of, as an app declares it: an object, and the rows that count. */
export interface NotificationStateDefinition<
    Object extends ObjectType = ObjectType,
    Rows extends ObjectType = ObjectType,
    Parent extends ObjectType = ObjectType,
> {
    /** The type of the objects it tells of, or any type. */
    readonly object: Object | "any";
    /** The condition an object meets, which may compare its times to `now`. */
    readonly where?: TableCondition<Object["table"]>;
    /** The one object inside a scope that has its notices, the object itself when absent. */
    readonly parent?: {
        /** The object's type. */
        readonly object: Parent;
        /** The condition the one object meets. */
        readonly where: TableCondition<Parent["table"]>;
    };
    /** The rows that make the state while any is left, the object alone when absent. */
    readonly rows?: {
        /** The rows' type. */
        readonly object: Rows;
        /** The field referring to the object, the parent by default. */
        readonly by?: keyof InstanceOf<Rows> & string;
        /** The field with an emoji to show in place of the icon, the icon when absent. */
        readonly emoji?: keyof InstanceOf<Rows> & string;
        /** The rows that count, every row when absent. */
        readonly where?: TableCondition<Rows["table"]>;
    };
    /** Who hears of it. */
    readonly audience:
        | { readonly kind: "creator" }
        | {
              readonly kind: "field";
              readonly field: keyof InstanceOf<Object> & string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "permission";
              readonly permission: string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "rows";
              readonly permission: string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "rowField";
              readonly field: keyof InstanceOf<Rows> & string;
              readonly reason: Reason;
          };
}

/** A state a notification tells of: an object, and the rows that make it. */
export const NotificationState = Object.assign(
    schema.object({
        /** The type of the objects it tells of, or any type. */
        object: schema.union([schema.literal("any"), ObjectTypeReference]),
        /** The condition an object meets. */
        where: Condition.schema.exactOptional(),
        /** The object inside a scope that the notices of the scope are on. */
        parent: schema
            .object({
                /** The object's type. */
                object: ObjectTypeReference,
                /** The condition the one object meets. */
                where: Condition.schema,
            })
            .exactOptional(),
        /** The rows that make the state while any is left. */
        rows: schema
            .object({
                /** The rows' type. */
                object: ObjectTypeReference,
                /** The field referring to the object. */
                by: schema.string().min(1),
                /** The field with an emoji to show in place of the icon. */
                emoji: schema.string().min(1).exactOptional(),
                /** The rows that count. */
                where: Condition.schema.exactOptional(),
            })
            .exactOptional(),
        /** Who hears of it. */
        audience: StateAudience,
    }),
    {
        /** Read a condition's entry as a time relative to now, absent for any other value. */
        time(entry: unknown): Now | undefined {
            const placeholder = schema.object({ placeholder: schema.string() }).safeParse(entry);

            return placeholder.success ? Now.parse(placeholder.data.placeholder) : undefined;
        },

        /** Describe a state for manifests, following only the given packages' types. */
        describe(
            name: string,
            state: NotificationStateDefinition,
            followed: readonly string[],
        ): NotificationState {
            // refuse another package's types
            const { object, where, parent, rows, audience } = state;
            const foreign = [object, parent?.object, rows?.object].find(
                (each) =>
                    each !== undefined && each !== "any" && !followed.includes(each.package.id),
            );
            if (foreign !== undefined && foreign !== "any") {
                throw new TypeError(
                    `state of '${name}' reads '${foreign.name}' of another package`,
                );
            }
            // refuse a state every object of any type is always in
            else if (object === "any" && rows === undefined) {
                throw new TypeError(`state of '${name}' needs rows, as it tells of any object`);
            }
            // refuse a condition on the fields of any type
            else if (object === "any" && where !== undefined) {
                throw new TypeError(`state of '${name}' has a condition on objects of any type`);
            }
            // refuse a parent for the notices of an object that is no scope
            else if (
                parent !== undefined &&
                (object === "any" || object.declared.isScope !== true)
            ) {
                throw new TypeError(
                    `state of '${name}' has a parent for objects that are no scope`,
                );
            }
            // refuse the time in a parent, whose passing changes no parent
            else if (parent !== undefined && timesIn(Condition.json(parent.where)) > 0) {
                throw new TypeError(`state of '${name}' compares its parent to now`);
            }
            // refuse the time in rows, whose passing changes no row
            else if (rows?.where !== undefined && timesIn(Condition.json(rows.where)) > 0) {
                throw new TypeError(`state of '${name}' compares its rows to now`);
            }
            // refuse the time anywhere but in a comparison at the top of the condition
            else if (where !== undefined && !isTimedAtTop(Condition.json(where))) {
                throw new TypeError(`state of '${name}' compares to now below its condition's top`);
            }
            // refuse people of rows it does not read
            else if (
                (audience.kind === "rows" || audience.kind === "rowField") &&
                rows === undefined
            ) {
                throw new TypeError(`state of '${name}' tells people of rows it does not read`);
            }

            return {
                object: object === "any" ? "any" : object.typeReference,
                ...(where === undefined ? {} : { where: Condition.json(where) }),
                ...(parent === undefined
                    ? {}
                    : {
                          parent: {
                              object: parent.object.typeReference,
                              where: Condition.json(parent.where),
                          },
                      }),
                ...(rows === undefined
                    ? {}
                    : {
                          rows: {
                              object: rows.object.typeReference,
                              by: rows.by ?? "parent",
                              ...(rows.emoji === undefined ? {} : { emoji: rows.emoji }),
                              ...(rows.where === undefined
                                  ? {}
                                  : { where: Condition.json(rows.where) }),
                          },
                      }),
                audience,
            };
        },
    },
);
/** A state a notification tells of: an object, and the rows that make it. */
export type NotificationState = schema.Infer<typeof NotificationState>;

/** The comparisons a state's condition bounds a field by. */
const BOUNDS = ["lt", "lte", "gt", "gte"] as const;

/** How each audience treats its people. */
const AUDIENCES: Record<
    Audience["kind"],
    { readonly isNamed: boolean; readonly isSubscribing: boolean }
> = {
    subscribers: { isNamed: false, isSubscribing: false },
    permission: { isNamed: false, isSubscribing: false },
    field: { isNamed: true, isSubscribing: true },
    mentioned: { isNamed: true, isSubscribing: true },
    shared: { isNamed: true, isSubscribing: false },
};

/** A rule as a notification declares it. */
export interface NotificationRuleDefinition<Object extends ObjectType = ObjectType> {
    /** The object type, or any tracked type. */
    readonly object: Object | "any";
    /** The changes it follows. */
    readonly when:
        | "create"
        | "update"
        | "grant"
        | "change"
        | { readonly field: keyof InstanceOf<Object> & string; readonly is?: JsonValue };
    /** Who it notifies. */
    readonly audience:
        | {
              readonly kind: "subscribers";
              readonly level: "participating" | "all";
              readonly via: readonly ((keyof InstanceOf<Object> & string) | "parent")[];
          }
        | {
              readonly kind: "field";
              readonly field: keyof InstanceOf<Object> & string;
              readonly reason: Reason;
          }
        | {
              readonly kind: "permission";
              readonly permission: string;
              readonly reason: Reason;
          }
        | { readonly kind: "mentioned" }
        | { readonly kind: "shared" };
}

/** A rule sending a notification from revisions. */
export const NotificationRule = Object.assign(
    schema.object({
        /** The object type, or any tracked type. */
        object: schema.union([schema.literal("any"), ObjectTypeReference]),
        /** The changes it follows. */
        when: NotificationChange,
        /** Who it notifies. */
        audience: Audience,
    }),
    {
        /** Describe a rule for manifests, following only the given packages' types. */
        describe(
            name: string,
            rule: NotificationRuleDefinition,
            followed: readonly string[],
        ): NotificationRule {
            // list the fields the rule names
            const { object, when, audience } = rule;
            const fields = [
                ...(typeof when === "string" ? [] : [when.field]),
                ...(audience.kind === "field" ? [audience.field] : []),
                ...(audience.kind === "subscribers"
                    ? audience.via.filter((each) => each !== "parent")
                    : []),
            ];
            const missing =
                object === "any"
                    ? undefined
                    : fields.find((each) => object.fields[each] === undefined);

            // refuse another package's type
            if (object !== "any" && !followed.includes(object.package.id)) {
                throw new TypeError(
                    `rule of '${name}' follows '${object.name}' of another package`,
                );
            }
            // refuse an untracked type
            else if (object !== "any" && object.declared.tracked === undefined) {
                throw new TypeError(
                    `rule of '${name}' follows '${object.name}', which is not tracked`,
                );
            }
            // refuse a field the type lacks
            else if (object !== "any" && missing !== undefined) {
                throw new TypeError(
                    `rule of '${name}' names field '${missing}', which '${object.name}' lacks`,
                );
            }

            return {
                object: object === "any" ? "any" : object.typeReference,
                when,
                audience:
                    audience.kind === "subscribers"
                        ? { ...audience, via: [...audience.via] }
                        : audience,
            };
        },
    },
);
/** A rule sending a notification from revisions. */
export type NotificationRule = schema.Infer<typeof NotificationRule>;

/** A notification as manifests describe it. */
export const NotificationDescription = NotificationMetadata.extend({
    /** The declaring package. */
    package: PackageVersion,
    /** The content every channel shows. */
    content: NotificationContentDefinition,
    /** The line summarizing a thread's notifications, its argument the count. */
    summary: Message,
    /** The actions, the first the default. */
    actions: schema.array(NotificationActionDescription),
    /** How long after its first occurrence a notification collapses later ones of its thread. */
    collapse: Duration.exactOptional(),
    /** The rule sending it from revisions, absent for a state. */
    on: NotificationRule.exactOptional(),
    /** The state it tells of while it lasts, absent for a rule. */
    while: NotificationState.exactOptional(),
});
/** A declared notification as manifests describe it. */
export type NotificationDescription = schema.Infer<typeof NotificationDescription>;

/** The notification declaration kind, which notification defines and other packages declare. */
export const NOTIFICATION_KIND = defineKind({
    name: "notification",
    description: NotificationDescription,
});

/** A notification's declaration: typed data its build describes. */
export interface NotificationDefinition<
    Object extends ObjectType = ObjectType,
    Rows extends ObjectType = ObjectType,
    Parent extends ObjectType = ObjectType,
> {
    /** The name, in camel case. */
    readonly name: string;
    /** The label settings show, such as "Mentions". */
    readonly title: Message;
    /** The description settings show, such as "Someone mentions you". */
    readonly description: Message;
    /** The icon of what happened, such as an at sign for a mention. */
    readonly icon: IconName;
    /** How the notification alerts. */
    readonly interruption: InterruptionLevel;
    /** The content every channel shows. */
    readonly content: NotificationContentDefinition;
    /** The line summarizing a thread's notifications, its argument the count. */
    readonly summary: Message<"count">;
    /** The actions beside it, the first the default. */
    readonly actions?: readonly NotificationActionDefinition[];
    /** How long after its first occurrence a notification collapses later ones of its thread. */
    readonly collapse?: Duration;
    /** The rule sending it once something happened, instead of a state. */
    readonly on?: NotificationRuleDefinition<Object>;
    /** The state it tells of while it lasts, instead of a rule. */
    readonly while?: NotificationStateDefinition<Object, Rows, Parent>;
}

/** A declared notification. */
export class NotificationType {
    /** The declaring package's release. */
    readonly package: PackageVersion;
    /** The name. */
    readonly name: string;
    /** The declaration as manifests describe it. */
    readonly description: NotificationDescription;
    /** The declaration's reference, as its rows store it. */
    readonly reference: DeclarationReference;

    /** Create a declared type from its description. */
    constructor(description: NotificationDescription) {
        // store the description
        this.package = description.package;
        this.name = description.name;
        this.description = description;
        this.reference = DeclarationReference.of(this);
    }

    /** Read a package's notification, refusing one that names another package's types. */
    static of(description: NotificationDescription): NotificationType {
        // list the types it tells of and calls
        const { name, on, while: state, actions } = description;
        const types = [
            ...[on?.object, state?.object].filter((type) => type !== "any"),
            state?.parent?.object,
            state?.rows?.object,
            ...actions.map((action) => action.call),
        ];

        // refuse one of another package, which only a build made by hand has
        const followed = NotificationType.packages(description.package.id);
        const foreign = types.find(
            (type) => type !== undefined && !followed.includes(type.packageId),
        );
        if (foreign !== undefined) {
            const key = ObjectTypeReference.key(foreign);
            throw NotificationError.of(
                "NOTIFICATION_INVALID",
                `notification '${name}' is invalid: names '${key}' of another package`,
            );
        }

        return new NotificationType(description);
    }

    /** List the packages whose types a package's notifications tell of and call. */
    static packages(owner: PackageId): readonly PackageId[] {
        return owner === subscription.package.id
            ? [
                  owner,
                  principal.user.package.id,
                  accountPackage.id,
                  installationPackage.id,
                  objectPackage.id,
              ]
            : [owner];
    }

    /** Serialise the notification as its reference. */
    toJSON(): DeclarationReference {
        return this.reference;
    }

    /** Report whether a row belongs to this declaration. */
    is(row: Pick<Notice, "packageId" | "name">): boolean {
        return row.packageId === this.reference.packageId && row.name === this.name;
    }

    /** Describe the notification for manifests. */
    describe(): NotificationDescription {
        return this.description;
    }

    /** List the notification's term. */
    vocabulary(): Record<string, JsonValue> {
        const { on, while: state } = this.description;

        return { [this.name]: state === undefined ? { on: on ?? null } : { while: state } };
    }

    /** Read the state it tells of, refusing a notification without one. */
    get state(): NotificationState {
        return present(this.description.while, `the state of notification '${this.name}'`);
    }

    /** Read the rule that sends it from revisions, refusing a notification without one. */
    get rule(): NotificationRule {
        return present(this.description.on, `the rule of notification '${this.name}'`);
    }

    /** Check whether the rule holds for a revision. */
    holds(revision: Pick<Revision, "kind">, fields: Revision["fields"]): boolean {
        // match the kind or the changed field
        const { when } = this.rule;
        if (typeof when === "string") {
            return when === "change" || when === revision.kind;
        }
        const field = fields[when.field];
        const after = field?.after ?? null;
        const isChanged = field !== undefined || revision.kind === "create";

        // match the value
        return (
            isChanged &&
            (when.is === undefined ? after !== null : canonicalize(after) === canonicalize(when.is))
        );
    }

    /** Check whether the rule names its people. */
    get isNamed(): boolean {
        return AUDIENCES[this.rule.audience.kind].isNamed;
    }

    /** Check whether the rule follows a field's value. */
    get isField(): boolean {
        return typeof this.rule.when !== "string";
    }

    /** Check whether the rule subscribes the people it names. */
    get isSubscribing(): boolean {
        return AUDIENCES[this.rule.audience.kind].isSubscribing;
    }

    /** Read a page of the people the rule notifies. */
    async audience(
        context: MethodCall,
        source: ObjectReference,
        row: Readonly<Record<string, unknown>>,
        revision: Revision,
        page: Page,
    ): Promise<Batch> {
        // read the subscribers
        const { audience } = this.rule;
        if (audience.kind === "subscribers") {
            return this.#subscribers(context, source, audience, revision, page);
        }
        // read every user who reads the source
        else if (audience.kind === "permission") {
            const { permission, reason } = audience;
            const owners = await permitted(context, source, permission, page);
            const last = owners.at(-1);

            return {
                addressees: owners.map((owner) => ({ owner, reason, thread: source.id })),
                after:
                    owners.length < page.limit || last === undefined
                        ? undefined
                        : Subject.key(last),
            };
        }
        // read the person the field names
        else if (audience.kind === "field") {
            const named = row[audience.field];
            const owners = named === null || named === undefined ? [] : [Subject.parse(named)];

            return this.#named(context, source, owners, audience.reason);
        }
        // read the mentioned people
        else if (audience.kind === "mentioned") {
            const mentioned = await this.#mentioned(context, source, revision);

            return this.#named(context, source, mentioned, "mention");
        }
        // read the person a new share grants
        else {
            const share = revision.share;
            const isNew = share !== null && share !== undefined && share.before === null;
            const people = isNew && principal.user.is(share.subject) ? [share.subject] : [];

            return this.#named(context, source, people, "share");
        }
    }

    /** Render a notice's fields in its recipient's locale, counting its occurrences. */
    render(input: NotifyInput, occurrence: Occurrence, count: number) {
        // fill the headline and the summary
        const { content, summary, actions, icon, interruption } = this.description;
        const { change, body, locale } = occurrence;
        const linked = Mention.link(input.parent, TITLE_LINE.plain(change.title));
        const headline = locale.render(input.title ?? content.title, {
            title: linked,
            actor: input.actor(locale),
            change: input.kind ?? "changed",
        });

        // start the text with the object's title where the headline leaves it out
        const isTitled = headline.includes(linked);
        const lines = [...(isTitled ? [] : [TITLE_LINE.plain(change.title)]), body];

        return {
            title: headline,
            body: lines.filter((line) => line !== "").join("\n"),
            icon: input.emoji === undefined ? { icon: icon ?? "bell" } : { emoji: input.emoji },
            summary: locale.render(summary, { count }),
            actions: actions.map(({ name, title, isDestructive, text }) => ({
                name,
                title: locale.render(title),
                ...(isDestructive === undefined ? {} : { isDestructive }),
                ...(text === undefined
                    ? {}
                    : {
                          text: {
                              placeholder: locale.render(text.placeholder),
                              button: locale.render(text.button),
                          },
                      }),
            })),
            interruption,
        };
    }

    /** Record a notice for each recipient. */
    async notify(
        localize: (recipient: Subject) => Promise<Localization>,
        context: MethodCall,
        input: NotifyInput,
        at: { readonly occurredAt: number; readonly actor: Subject },
    ): Promise<void> {
        // read the existing notices and each recipient's localization
        const { recipients } = input;
        const existing = await this.#existing(context, input, at.occurredAt);
        const locales = await Promise.all(recipients.map((recipient) => localize(recipient)));

        // post, update or skip each recipient's notice
        const isExpired = notice.lifecycle.phase(at, context.now) === "expired";
        const calls = zip(recipients, locales).flatMap(([recipient, locale]) => {
            // read the recipient's notice and occurrence
            const known = existing.get(Subject.key(recipient));
            const occurrence = {
                ...at,
                locale,
                change: input.change(locale),
                body: input.body(locale),
            };

            // post a first notice, unless it is past its expiry
            if (known === undefined) {
                return isExpired ? [] : [this.#post(input, recipient, occurrence)];
            }
            // skip a current notice
            else if (this.#isCurrent(known, input, occurrence)) {
                return [];
            }
            // update an older notice
            else {
                return [this.#occur(input, known, occurrence)];
            }
        });
        if (calls.length > 0) {
            await context.mutate(context.caller, calls);
        }
    }

    /** Answer a notice with an action on its object, or on the one row it tells of. */
    async act(
        name: string,
        text: string | undefined,
        context: MethodCallOf<typeof notice, "act">,
    ): Promise<ResultOf<typeof notice, "act">> {
        // require a declared action
        const declared = this.description.actions.find((action) => action.name === name);
        if (declared === undefined) {
            throw NotificationError.of(
                "ACTION_INVALID",
                `action '${name}' is invalid: unknown to notification '${this.name}'`,
            );
        }
        // require text exactly where the action asks for it
        else if ((declared.text === undefined) !== (text === undefined)) {
            throw NotificationError.of(
                "TEXT_INVALID",
                `action '${name}' of '${this.name}' is invalid: takes text exactly when it declares text`,
            );
        }

        // find the type the action calls among the served ones
        const row = context.target;
        const { call } = declared;
        const key = ObjectTypeReference.key(call);
        const called = context.objects.find((object) => object.isTypeOf(call));
        if (called === undefined) {
            throw NotificationError.of(
                "ACTION_TYPE_NOT_FOUND",
                `function '${key}' of action '${name}' on '${this.name}' not found: this space serves it no more`,
            );
        }

        // act on the row a notice of rows tells of, else on the object
        const { while: state } = this.description;
        const told = state?.audience.kind === "rows" ? state.rows?.object : undefined;
        const isRow = told !== undefined && called.isTypeOf(told);
        const target = isRow ? { ...told, id: row.thread } : row.parent;

        // run it as the person acting
        const action = { name, call: ActionCall.from(name, called, call) };
        const values = {
            ...(call.target === undefined
                ? {}
                : { [call.target]: { ...target, scope: row.scope } }),
            ...(text === undefined ? {} : { text }),
        };
        await context.perform(context.caller, action, { values });

        return row;
    }

    /** Read a page of the subscribers who hear a revision. */
    async #subscribers(
        context: MethodCall,
        source: ObjectReference,
        audience: Extract<Audience, { kind: "subscribers" }>,
        revision: Revision,
        page: Page,
    ): Promise<Batch> {
        // read a page of subscriptions
        const { declared, ancestors } = await this.holders(context, source);
        const reached = [source, ...declared];
        const holders = [...reached, ...ancestors];
        const keys = holders.map((holder) => ObjectReference.key(holder));
        const where = { parent: { in: holders } };
        const after =
            page.after === undefined
                ? {}
                : { id: { gt: schema.identifier("subscription").parse(page.after) } };
        const rows = await context.read(subscription).findMany({
            where: { ...where, ...after },
            orderBy: { id: "asc" },
            limit: page.limit,
        });

        // read each person's subscriptions
        const owners = rows.map((entry) => entry.owner);
        const theirs = await context.read(subscription).findMany({
            where: { ...where, owner: { in: owners } },
        });

        // pick each person's closest subscription
        const depth = (entry: Subscription) => keys.indexOf(ObjectReference.key(entry.parent));
        const closest = new Map<string, Subscription>();
        for (const entry of theirs.filter((each) => Subscription.reaches(each, reached))) {
            const known = closest.get(Subject.key(entry.owner));
            if (known === undefined || depth(entry) < depth(known)) {
                closest.set(Subject.key(entry.owner), entry);
            }
        }

        // address each person who hears the rule
        const occurred = { name: this.name, occurredAt: revision.endedAt };
        const addressees = rows.flatMap((entry): Addressee[] =>
            closest.get(Subject.key(entry.owner))?.id === entry.id &&
            Subscription.hears(entry, occurred, audience.level)
                ? [{ owner: entry.owner, reason: entry.reason, thread: entry.parent.id }]
                : [],
        );

        return { addressees, after: rows.length < page.limit ? undefined : rows.at(-1)?.id };
    }

    /** Read the people a rule names directly. */
    async #named(
        context: MethodCall,
        source: ObjectReference,
        owners: readonly Subject[],
        reason: Reason,
    ): Promise<Batch> {
        // skip a person ignoring the source
        const ignoring = await context.read(subscription).findMany({
            where: { parent: source, owner: { in: owners }, level: "ignored" },
        });
        const ignored = new Set(ignoring.map((entry) => Subject.key(entry.owner)));
        const addressees = owners
            .filter((owner) => !ignored.has(Subject.key(owner)))
            .map((owner) => ({ owner, reason, thread: source.id }));

        return { addressees, after: undefined };
    }

    /** Read the principals the texts newly mention. */
    async #mentioned(
        context: MethodCall,
        source: ObjectReference,
        revision: Revision,
    ): Promise<Subject[]> {
        // skip a revision without text changes
        if (revision.kind !== "create" && revision.texts.length === 0) {
            return [];
        }

        // read the principals the texts mention
        const { packageId, type, id } = source;
        const nodes = await context.read(textNode).findMany({
            where: { parent: { packageId, type, id }, type: "mention" },
        });

        // notify each mentioned principal who reads the text, and the members of each mentioned set
        const expanded = await Promise.all(
            nodes.map(async ({ field, value }) => {
                const subject = Subject.parse(value);
                const people =
                    subject.relation === undefined
                        ? [subject]
                        : await this.#members(context, subject);

                return await this.#readers(context, source, field, people);
            }),
        );
        const found = expanded
            .flat()
            .filter((subject) => PRINCIPALS.some((kind) => kind.is(subject)));

        // leave out people notified before
        const earlier = await context.read(notice).findMany({
            where: { parent: source, packageId: this.reference.packageId, name: this.name },
        });
        const known = new Set(earlier.map((each) => Subject.key(each.recipient)));
        const unique = new Map(found.map((subject) => [Subject.key(subject), subject]));

        return [...unique.values()].filter((subject) => !known.has(Subject.key(subject)));
    }

    /** List the principals who may read a text field of the source. */
    async #readers(
        context: MethodCall,
        source: ObjectReference,
        field: string,
        people: readonly Subject[],
    ): Promise<readonly Subject[]> {
        // take everyone without a guard
        const type = context.requireType(source);
        const guard = type.guards[field];
        if (guard === undefined) {
            return people;
        }

        // check the guard for each principal
        const permission = type.permission(guard);
        const readable = await Promise.all(
            people.map(async (person) => await context.permits(person, permission, source)),
        );

        return people.filter((_person, index) => readable[index] === true);
    }

    /** Read every principal in a subject set, through its nested sets, page by page. */
    async #members(context: MethodCall, set: Subject): Promise<Subject[]> {
        const members: Subject[] = [];
        for (let after: string | undefined, isDone = false; !isDone;) {
            // read the next page after the last member
            const page = await context.expand(set, {
                ...(after === undefined ? {} : { after }),
                limit: MEMBERS,
            });
            members.push(...page);

            // stop after a short page
            const last = page.at(-1);
            isDone = page.length < MEMBERS || last === undefined;
            after = last === undefined ? undefined : Subject.key(last);
        }

        return members;
    }

    /** Read a source's holders and ancestors, nearest first. */
    async holders(
        context: MethodCall,
        source: ObjectReference,
    ): Promise<{ readonly declared: ObjectReference[]; readonly ancestors: ObjectReference[] }> {
        // read the declared holders
        const { audience } = this.rule;
        const via = audience.kind === "subscribers" ? audience.via : [];
        const row = await this.#row(context, source);
        const seen = new Set([ObjectReference.key(source)]);
        const declared = this.#unseen(
            via.map((field) => row?.[field]),
            seen,
        );

        // walk up the parents
        const ancestors: ObjectReference[] = [];
        const pending = [source, ...declared];
        for (let next = pending.shift(); next !== undefined; next = pending.shift()) {
            const parents = this.#unseen([(await this.#row(context, next))?.["parent"]], seen);
            ancestors.push(...parents);
            pending.push(...parents);
        }

        return { declared, ancestors };
    }

    /** Read an object's row, absent when missing. */
    async #row(
        context: MethodCall,
        reference: ObjectReference,
    ): Promise<Readonly<Record<string, unknown>> | undefined> {
        const type = context.objects.find((object) => object.policy.is(reference));

        return type === undefined
            ? undefined
            : await context.read(type.table).findFirst({ where: { id: reference.id } });
    }

    /** Read the unseen references among some values. */
    #unseen(values: readonly unknown[], seen: Set<string>): ObjectReference[] {
        return values.flatMap((value) => {
            // skip an absent value and a seen object
            const holder =
                value === null || value === undefined ? undefined : ObjectReference.parse(value);
            if (holder === undefined || seen.has(ObjectReference.key(holder))) {
                return [];
            }
            seen.add(ObjectReference.key(holder));

            return [holder];
        });
    }

    /** Check whether a notice is current. */
    #isCurrent(known: Notice, input: NotifyInput, occurrence: Occurrence): boolean {
        // compare a state by its count, which a person leaving lowers without an occurrence
        if (input.revisionId === undefined) {
            return (
                known.count === input.count &&
                known.occurredAt >= occurrence.occurredAt &&
                canonicalize(known.change) === canonicalize(occurrence.change)
            );
        }

        // compare the same revision by fields, another by time
        const isSame = known.revisionId === input.revisionId;

        return isSame
            ? known.occurredAt === occurrence.occurredAt &&
                  known.reason === input.reason &&
                  canonicalize(known.change) === canonicalize(occurrence.change)
            : known.occurredAt >= occurrence.occurredAt;
    }

    /** Read each recipient's notice of the revision or its thread. */
    async #existing(
        context: MethodCall,
        input: NotifyInput,
        occurredAt: number,
    ): Promise<ReadonlyMap<string, Notice>> {
        // read the recipients' notices, a state's one whatever its age
        const isState = input.revisionId === undefined;
        const since = occurredAt - Duration.milliseconds(this.description.collapse ?? COLLAPSE);
        const current = await context.read(notice).findMany({
            where: {
                scope: schema.identifier("space").parse(context.scope),
                recipient: { id: { in: input.recipients.map((recipient) => recipient.id) } },
                packageId: this.reference.packageId,
                name: this.name,
                thread: input.thread,
                ...(isState ? {} : { firstOccurredAt: { gte: since } }),
            },
        });

        // prefer the revision's own notice
        const ordered = current.toSorted(
            (left, right) =>
                Number(left.revisionId === input.revisionId) -
                    Number(right.revisionId === input.revisionId) ||
                left.createdAt - right.createdAt,
        );

        return new Map(ordered.map((row) => [Subject.key(row.recipient), row]));
    }

    /** Build the call posting a recipient's first notice, by its actor. */
    #post(input: NotifyInput, recipient: Subject, occurrence: Occurrence) {
        return notice.call("post", {
            parent: input.parent,
            recipient: Subject.object(recipient),
            actor: Subject.object(occurrence.actor),
            host: input.host,
            packageId: this.reference.packageId,
            name: this.name,
            ...(input.revisionId === undefined ? {} : { revisionId: input.revisionId }),
            thread: input.thread,
            reason: input.reason,
            change: occurrence.change,
            firstOccurredAt: occurrence.occurredAt,
            occurredAt: occurrence.occurredAt,
            count: input.count ?? 1,
            ...this.render(input, occurrence, input.count ?? 1),
        });
    }

    /** Build the call updating a notice. */
    #occur(input: NotifyInput, known: Notice, occurrence: Occurrence) {
        // take a state's count, else count a new revision of the burst
        const count =
            input.count ?? (known.revisionId === input.revisionId ? known.count : known.count + 1);

        return notice.call("occur", {
            id: known.id,
            actor: Subject.object(occurrence.actor),
            ...(input.revisionId === undefined ? {} : { revisionId: input.revisionId }),
            reason: input.reason,
            change: occurrence.change,
            count,
            // keep the time of a state somebody left, which nobody hears of again
            occurredAt: Math.max(known.occurredAt, occurrence.occurredAt),
            ...this.render(input, occurrence, count),
        });
    }
}

/** A person a rule notifies. */
export interface Addressee {
    /** The person. */
    readonly owner: Subject;
    /** Why the person is notified. */
    readonly reason: Reason;
    /** The object their notices collapse under. */
    readonly thread: string;
}

/** A page of an audience: after a position, up to a count. */
export interface Page {
    /** The position the page starts after, absent for the first. */
    readonly after?: string;
    /** The most entries the page reads. */
    readonly limit: number;
}

/** One page of an audience. */
export interface Batch {
    /** The people to notify. */
    readonly addressees: readonly Addressee[];
    /** The position the next page starts after, absent once the audience is read. */
    readonly after: string | undefined;
}

/** One occurrence for one recipient. */
export interface Occurrence {
    /** The recipient's localization. */
    readonly locale: Localization;
    /** The change in the recipient's locale. */
    readonly change: Change;
    /** The body in the recipient's locale. */
    readonly body: string;
    /** When it occurred. */
    readonly occurredAt: number;
    /** Who caused it. */
    readonly actor: Subject;
}

/** What notifying writes for its recipients. */
export interface NotifyInput {
    /** The object it is about. */
    readonly parent: ObjectReference;
    /** The object everything on it is about: the page of a comment, else the object itself. */
    readonly host: ObjectReference;
    /** What the change did, for a headline to vary with, a change where absent. */
    readonly kind?: "renamed" | "changed";
    /** The principals it notifies. */
    readonly recipients: readonly Subject[];
    /** Why they receive it. */
    readonly reason: Reason;
    /** The headline in place of the notification's own. */
    readonly title?: Message<"title" | "actor" | "change">;
    /** Render its change in a recipient's locale. */
    readonly change: (locale: Localization) => Change;
    /** The revision it is about, absent for a state. */
    readonly revisionId?: string;
    /** How many people a state is of, absent for a revision. */
    readonly count?: number;
    /** The emoji it shows in place of the notification's icon. */
    readonly emoji?: string;
    /** The thread it collapses in. */
    readonly thread: string;
    /** Render the body in a recipient's locale. */
    readonly body: (locale: Localization) => string;
    /** Render who caused it in a recipient's locale, as headlines show it. */
    readonly actor: (locale: Localization) => string;
}

/** Count the times relative to now anywhere in a condition. */
function timesIn(entry: unknown): number {
    // count a time, else the times of a list's or a condition's entries
    if (NotificationState.time(entry) !== undefined) {
        return 1;
    } else if (typeof entry !== "object" || entry === null) {
        return 0;
    }

    return Object.values(entry).reduce<number>((count, each) => count + timesIn(each), 0);
}

/** Report whether a condition compares to now only as a bound of a field at its top. */
function isTimedAtTop(where: JsonCondition): boolean {
    const bounds = Object.values(where).flatMap((entry) =>
        Condition.is(entry)
            ? BOUNDS.filter((bound) => NotificationState.time(entry[bound]) !== undefined)
            : [],
    );

    return bounds.length === timesIn(where);
}

/** List a page of the users with a permission on an object. */
export function permitted(
    context: MethodCall,
    source: ObjectReference,
    permission: string,
    page: Page,
): Promise<readonly Subject[]> {
    const { packageId } = principal.user.definition;

    return context.lookup(
        { packageId: PackageId.parse(source.packageId), type: source.type, name: permission },
        source,
        { type: { packageId, type: principal.user.name }, page },
    );
}
