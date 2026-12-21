import { principal } from "@destack/access";
import { type Localization, Message } from "@destack/locale";
import {
    ActionCall,
    type InstanceOf,
    MethodCall,
    type MethodCallOf,
    type ObjectType,
    type ResultOf,
    type Revision,
    textNode,
} from "@destack/object";
import { defineKind, PackageId, PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { canonicalize, Duration, JsonValue, schema, zip } from "@destack/schema";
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
        /** Every user who reads the source. */
        kind: schema.literal("readers"),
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

/** How each audience treats its people: named before others, and subscribed to the source. */
const AUDIENCES: Record<
    Audience["kind"],
    { readonly isNamed: boolean; readonly isSubscribing: boolean }
> = {
    subscribers: { isNamed: false, isSubscribing: false },
    readers: { isNamed: false, isSubscribing: false },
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
        | { readonly kind: "readers" }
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
            else if (object !== "any" && object.definition.tracked === undefined) {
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
    /** The rule sending it from revisions. */
    on: NotificationRule,
});
/** A declared notification as manifests describe it. */
export type NotificationDescription = schema.Infer<typeof NotificationDescription>;

/** The notification declaration kind, which notification defines and other packages declare. */
export const NOTIFICATION_KIND = defineKind({
    name: "notification",
    description: NotificationDescription,
});

/** A notification's declaration: typed data its build describes. */
export interface NotificationDefinition<Object extends ObjectType = ObjectType> {
    /** The name, in camel case. */
    readonly name: string;
    /** The label settings show, such as "Mentions". */
    readonly title: Message;
    /** The description settings show, such as "Someone mentions you". */
    readonly description: Message;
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
    /** The rule sending it from revisions. */
    readonly on: NotificationRuleDefinition<Object>;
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
        return { [this.name]: { on: this.description.on } };
    }

    /** Check whether the rule holds for a revision. */
    holds(revision: Pick<Revision, "kind">, fields: Revision["fields"]): boolean {
        // match the kind or the changed field
        const { when } = this.description.on;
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

    /** Check whether the rule names its people, which go before other rules' people. */
    get isNamed(): boolean {
        return AUDIENCES[this.description.on.audience.kind].isNamed;
    }

    /** Check whether the rule follows a field's value. */
    get isField(): boolean {
        return typeof this.description.on.when !== "string";
    }

    /** Check whether the rule subscribes the people it names. */
    get isSubscribing(): boolean {
        return AUDIENCES[this.description.on.audience.kind].isSubscribing;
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
        const { audience } = this.description.on;
        if (audience.kind === "subscribers") {
            return this.#subscribers(context, source, audience, revision, page);
        }
        // read every user who reads the source
        else if (audience.kind === "readers") {
            return this.#readers(context, source, page);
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

            return this.#named(context, source, people, "shared");
        }
    }

    /** Render a notice's fields in its recipient's locale, counting its occurrences. */
    render(input: NotifyInput, occurrence: Occurrence, count: number) {
        // fill the headline and the summary
        const { content, summary, actions, interruption } = this.description;
        const { change, body, locale } = occurrence;

        return {
            title: locale.render(content.title, { title: change.title, actor: input.actorTitle }),
            body,
            summary: locale.render(summary, { count }),
            actions: actions.map(({ name, title, isDestructive, text }) => ({
                name,
                title: locale.render(title),
                ...(isDestructive === undefined ? {} : { isDestructive }),
                ...(text === undefined ? {} : { text }),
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
        const calls = zip(recipients, locales).flatMap(([recipient, locale]) => {
            // read the recipient's notice and occurrence
            const known = existing.get(Subject.key(recipient));
            const occurrence = {
                ...at,
                locale,
                change: input.change(locale),
                body: input.body(locale),
            };

            // post a first notice
            if (known === undefined) {
                return [this.#post(input, recipient, occurrence)];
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

    /** Answer a notice with an action, sending its call for the recipient after the commit. */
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

        // read the action's call on the source
        const action = { name, call: ActionCall.from(name, called, call) };
        const values = {
            ...(call.target === undefined
                ? {}
                : { [call.target]: { ...row.parent, scope: row.scope } }),
            ...(text === undefined ? {} : { text }),
        };

        // run it as the person acting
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

    /** Read a page of the users who read the source. */
    async #readers(context: MethodCall, source: ObjectReference, page: Page): Promise<Batch> {
        // list the user principals with the read permission
        const subjects = await context.lookup(
            { packageId: PackageId.parse(source.packageId), type: source.type, name: "read" },
            source,
            {
                type: { packageId: principal.user.definition.packageId, type: principal.user.name },
                page,
            },
        );
        const addressees = subjects.map((owner) => ({
            owner,
            reason: "subscribed" as const,
            thread: source.id,
        }));
        const last = subjects.at(-1);

        return {
            addressees,
            after:
                subjects.length < page.limit || last === undefined ? undefined : Subject.key(last),
        };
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
        // skip a revision that neither creates nor edits a text
        if (revision.kind !== "create" && revision.texts.length === 0) {
            return [];
        }

        // read the principals the texts mention
        const { packageId, type, id } = source;
        const nodes = await context.read(textNode).findMany({
            where: { parent: { packageId, type, id }, type: "mention" },
        });
        const mentions = nodes.map(({ value }) => Subject.parse(value));

        // notify each mentioned principal, and the members of each mentioned set
        const expanded = await Promise.all(
            mentions.map(async (subject) =>
                subject.relation === undefined ? [subject] : await this.#members(context, subject),
            ),
        );
        const found = expanded
            .flat()
            .filter((subject) => PRINCIPALS.some((kind) => kind.is(subject)));

        // leave out people notified before
        const earlier = await context.read(notice).findMany({
            where: {
                parent: source,
                packageId: this.reference.packageId,
                name: this.name,
                revisionId: { ne: revision.id },
            },
        });
        const known = new Set(earlier.map((each) => Subject.key(each.recipient)));
        const unique = new Map(found.map((subject) => [Subject.key(subject), subject]));

        return [...unique.values()].filter((subject) => !known.has(Subject.key(subject)));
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
        const { audience } = this.description.on;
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
        // read the recipients' notices
        const since = occurredAt - Duration.milliseconds(this.description.collapse ?? COLLAPSE);
        const current = await context.read(notice).findMany({
            where: {
                scope: schema.identifier("space").parse(context.scope),
                recipient: { id: { in: input.recipients.map((recipient) => recipient.id) } },
                packageId: this.reference.packageId,
                name: this.name,
                thread: input.thread,
                firstOccurredAt: { gte: since },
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
            packageId: this.reference.packageId,
            name: this.name,
            revisionId: input.revisionId,
            thread: input.thread,
            reason: input.reason,
            change: occurrence.change,
            firstOccurredAt: occurrence.occurredAt,
            occurredAt: occurrence.occurredAt,
            ...this.render(input, occurrence, 1),
        });
    }

    /** Build the call updating a notice. */
    #occur(input: NotifyInput, known: Notice, occurrence: Occurrence) {
        // count a new revision of the burst
        const count = known.revisionId === input.revisionId ? known.count : known.count + 1;

        return notice.call("occur", {
            id: known.id,
            actor: Subject.object(occurrence.actor),
            revisionId: input.revisionId,
            reason: input.reason,
            change: occurrence.change,
            count,
            occurredAt: occurrence.occurredAt,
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
    /** The principals it notifies. */
    readonly recipients: readonly Subject[];
    /** Why they receive it. */
    readonly reason: Reason;
    /** Render its change in a recipient's locale. */
    readonly change: (locale: Localization) => Change;
    /** The revision it is about. */
    readonly revisionId: string;
    /** The thread it collapses in. */
    readonly thread: string;
    /** Render the body in a recipient's locale. */
    readonly body: (locale: Localization) => string;
    /** The title of who caused it, as headlines show it. */
    readonly actorTitle: string;
}
