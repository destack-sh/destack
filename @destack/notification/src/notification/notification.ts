import { type Localization, Message } from "@destack/locale";
import { MethodContext, type MethodContextOf, type ResultOf } from "@destack/object";
import { defineKind, PackageVersion } from "@destack/package";
import { DeclarationReference } from "@destack/package/declare";
import { Duration, JsonValue, present, schema, toJsonSchema, zip } from "@destack/schema";
import { NotificationError } from "../error/error.ts";
import { ObjectReference, ObjectTypeReference, Subject } from "@destack/sync";
import { Notice, notice, NotificationName } from "../object/notice.ts";
import { announcement, type Announcement } from "../object/announcement.ts";
import {
    INTERRUPTION_LEVELS,
    type InterruptionLevel,
    Preference,
} from "../preference/preference.ts";
import {
    NotificationActionDescription,
    type NotificationActionDefinition,
    NotificationContentDefinition,
} from "./content.ts";
import type { Post } from "./post.ts";

/** The largest payload as JSON, in bytes. */
const PAYLOAD_BYTES = 2048;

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
    /** The preference recipients start from. */
    preference: Preference,
});

/** A notification as manifests describe it. */
export const NotificationDescription = NotificationMetadata.extend({
    /** The declaring package. */
    package: PackageVersion,
    /** The payload's JSON Schema. */
    payload: schema.jsonObject(),
    /** The content every channel shows, its arguments the payload's fields. */
    content: NotificationContentDefinition,
    /** The line summarizing a thread's notifications, its argument the count. */
    summary: Message,
    /** The actions, the first the default. */
    actions: schema.array(NotificationActionDescription),
    /** How long after its first occurrence a notification collapses later ones of its thread. */
    collapse: Duration.exactOptional(),
});
/** A declared notification as manifests describe it. */
export type NotificationDescription = schema.Infer<typeof NotificationDescription>;

/** The notification declaration kind, which notification defines and other packages declare. */
export const NOTIFICATION_KIND = defineKind({
    name: "notification",
    description: NotificationDescription,
});

/** The payload fields a notification's messages take as arguments. */
export type PayloadField<Payload extends schema.Schema> = keyof schema.Infer<Payload> & string;

/** A notification's declaration: typed data its build describes. */
export interface NotificationDefinition<Payload extends schema.Schema = schema.Schema> {
    /** The name, in camel case. */
    readonly name: string;
    /** The label settings show, such as "Mentions". */
    readonly title: Message;
    /** What it tells. */
    readonly description: Message;
    /** The payload schema. */
    readonly payload: Payload;
    /** How strongly it interrupts. */
    readonly interruption: InterruptionLevel;
    /** The preference recipients start from. */
    readonly preference: Preference;
    /** The content every channel shows, its arguments the payload's fields. */
    readonly content: NotificationContentDefinition<PayloadField<Payload>>;
    /** The line summarizing a thread's notifications, its argument the count. */
    readonly summary: Message<"count">;
    /** The actions beside it, the first the default. */
    readonly actions?: readonly NotificationActionDefinition<schema.Infer<Payload>>[];
    /** How long after its first occurrence a notification collapses later ones of its thread. */
    readonly collapse?: Duration;
}

/** A declared notification. */
export class NotificationType<Payload extends schema.Schema = schema.Schema> {
    /** The declaring package's release. */
    readonly package: PackageVersion;
    /** The name. */
    readonly name: string;
    /** The declaration beside its actions. */
    readonly definition: Omit<NotificationDefinition<Payload>, "actions">;
    /** The actions, the first the default. */
    readonly actions: readonly NotificationActionDescription[];
    /** The declaration's reference, as its rows store it. */
    readonly reference: DeclarationReference;

    /** Create a declared type and derive its preference setting. */
    constructor(
        owner: PackageVersion,
        definition: Omit<NotificationDefinition<Payload>, "actions">,
        actions: readonly NotificationActionDescription[],
    ) {
        // store the declaration and derive its reference and preference setting
        this.package = owner;
        this.name = definition.name;
        this.definition = definition;
        this.actions = actions;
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

    /** Build the call notifying a post's named recipients or its audience. */
    call(post: Post<schema.Infer<Payload>>) {
        // call in the source's scope, with the source as the parent, the declaration and the payload
        const { source, key, thread } = post;
        const fields = {
            parent: source,
            packageId: this.reference.packageId,
            name: this.name,
            payload: this.payload(post.payload),
            ...(key === undefined ? {} : { key }),
            ...(thread === undefined ? {} : { thread }),
        };

        // record a notice for each named recipient
        if ("recipients" in post) {
            const { recipients, reason } = post;

            return notice.call("notify", {
                ...notice.in(source.scope),
                ...fields,
                recipients: [...recipients],
                reason,
            });
        }
        // announce to an audience
        else {
            const { audience, excluded } = post;

            return announcement.call("announce", {
                ...announcement.in(source.scope),
                ...fields,
                audience,
                ...(excluded === undefined ? {} : { excluded: [...excluded] }),
            });
        }
    }

    /** Describe the notification for manifests. */
    describe(): NotificationDescription {
        const { definition, actions } = this;
        const { name, title, description, interruption, preference, content, summary } = definition;

        return {
            name,
            title,
            description,
            interruption,
            preference,
            package: this.package,
            payload: JsonValue.object(toJsonSchema(definition.payload)),
            content,
            summary,
            actions: [...actions],
            ...(definition.collapse === undefined ? {} : { collapse: definition.collapse }),
        };
    }

    /** List the notification's term: its name, with its payload's shape. */
    vocabulary(): Record<string, JsonValue> {
        const { name, payload } = this.definition;

        return { [name]: { payload: JsonValue.object(toJsonSchema(payload)) } };
    }

    /** Render a notice's fields in its recipient's locale, counting its occurrences. */
    render(payload: JsonValue, count: number, locale: Localization) {
        // fill the messages' arguments from the payload, and the summary's from the count
        const { definition } = this;
        const values = schema.record(schema.string(), schema.json()).parse(payload);
        const { summary } = definition;

        return {
            content: NotificationContentDefinition.render(definition.content, values, locale),
            summary: locale.render(summary, { count }),
            actions: this.actions.map(({ name, title, isDestructive, text }) => ({
                name,
                title: locale.render(title),
                ...(isDestructive === undefined ? {} : { isDestructive }),
                ...(text === undefined ? {} : { text }),
            })),
            interruption: definition.interruption,
            preference: definition.preference,
        };
    }

    /** Parse a payload and require its size within the limit. */
    payload(value: unknown): JsonValue {
        // parse and measure the payload
        const payload = schema.json().parse(this.definition.payload.parse(value));
        const bytes = new TextEncoder().encode(JSON.stringify(payload)).length;
        if (bytes > PAYLOAD_BYTES) {
            throw NotificationError.of(
                "PAYLOAD_INVALID",
                `notification '${this.name}' is invalid: exceeds ${PAYLOAD_BYTES} bytes`,
            );
        }

        return payload;
    }

    /** Record a notice for each named recipient, replacing or joining their existing one. */
    async notify(
        localize: (recipient: Subject) => Promise<Localization>,
        context: MethodContext,
        post: NotifyInput,
        at: { readonly occurredAt: number; readonly actor: Subject },
    ): Promise<ResultOf<typeof notice, "notify">> {
        // require a small payload and recipients other than the caller, each listed once
        const payload = this.payload(post.payload);
        const recipients = NotificationType.#recipients(context, post.recipients);
        if (recipients.length === 0) {
            return {};
        }

        // read the existing notices and each recipient's localization
        const { occurredAt, actor } = at;
        const thread = post.thread ?? post.parent.id;
        const existing = await this.#existing(context, post, recipients, { thread, occurredAt });
        const locales = await Promise.all(recipients.map((recipient) => localize(recipient)));

        // replace or join each existing notice, and post the others in one mutation
        const calls = zip(recipients, locales).map(([recipient, locale]) => {
            const known = existing.get(Subject.key(recipient));

            const occurrence = { payload, locale, thread, occurredAt, actor };

            return known === undefined
                ? this.#post(post, recipient, occurrence)
                : this.#occur(post, known, occurrence);
        });
        await context.mutate(context.caller, calls);

        return {};
    }

    /** Post or replace the announcement of a post to an audience. */
    async announce(
        context: MethodContextOf<typeof announcement, "announce">,
    ): Promise<ResultOf<typeof announcement, "announce">> {
        // require a small payload
        const { parent: source, audience, key } = context.input;
        const payload = this.payload(context.input.payload);

        // read the announcement a keyed one replaces
        const { subject } = context.caller;
        const excluded = (context.input.excluded ?? []).map((each) => Subject.key(each));
        const values = {
            author: Subject.object(subject),
            audience,
            excluded: [...new Set(excluded)],
            thread: context.input.thread ?? source.id,
            payload,
            postedAt: context.now,
            cursor: null,
            expandedAt: null,
        };
        const known = key === undefined ? undefined : await this.#announced(context, source, key);

        // replace it
        if (known !== undefined) {
            await context.mutate(context.caller, [
                announcement.call("replace", { id: known.id, ...values }),
            ]);
        }
        // post one otherwise
        else {
            await context.mutate(context.caller, [
                announcement.call("post", {
                    ...values,
                    parent: source,
                    packageId: this.reference.packageId,
                    name: this.name,
                    ...(key === undefined ? {} : { key }),
                }),
            ]);
        }

        return {};
    }

    /** Answer a notice with an action, sending its call for the recipient after the commit. */
    async act(
        name: string,
        text: string | undefined,
        context: MethodContextOf<typeof notice, "act">,
    ): Promise<ResultOf<typeof notice, "act">> {
        // require a declared action
        const declared = this.actions.find((action) => action.name === name);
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
        const typeOf = (reference: ObjectTypeReference) =>
            context.objects.find(
                (object) =>
                    ObjectTypeReference.key(object.typeReference) ===
                    ObjectTypeReference.key(reference),
            );
        const key = ObjectTypeReference.key(call);
        const called = typeOf(call);
        if (called === undefined) {
            throw NotificationError.of(
                "ACTION_TYPE_NOT_FOUND",
                `function '${key}' of action '${name}' on '${this.name}' not found: this space serves it no more`,
            );
        }

        // perform the action as the person acting, on the target the payload identifies, else on the source
        const action = {
            name,
            call: called.describedCall(name, call, (reference) =>
                present(typeOf(reference), `the type ${ObjectTypeReference.key(reference)}`),
            ),
        };
        const id = NotificationType.#target(row, declared);
        const values = {
            ...(call.target === undefined
                ? {}
                : { [call.target]: { ...called.typeReference, scope: row.scope, id } }),
            ...(text === undefined ? {} : { text }),
        };
        await context.perform(context.caller, action, { values });

        return row;
    }

    /** Read the identifier of an action's target: a payload field, else the notice's source. */
    static #target(row: Notice, action: NotificationActionDescription): string {
        // read the target the payload identifies
        if (action.target !== undefined) {
            const payload = schema.jsonObject().parse(row.payload);

            return schema.string().parse(payload[action.target]);
        }
        // require the source to be of the type the action calls
        else if (
            row.parent.packageId !== action.call.packageId ||
            row.parent.type !== action.call.type
        ) {
            throw new TypeError(
                `action '${action.name}' calls ${action.call.type}, not the source ${row.parent.type}`,
            );
        }

        return row.parent.id;
    }

    /** List each recipient once, leaving out the caller. */
    static #recipients(context: MethodContext, recipients: readonly Subject[]): Subject[] {
        const { subject } = context.caller;
        const others = recipients.filter(
            (recipient) => subject === undefined || !Subject.same(recipient, subject),
        );

        return [
            ...new Map(others.map((recipient) => [Subject.key(recipient), recipient])).values(),
        ];
    }

    /** Read the notices a post replaces by its key, or joins in its thread, by recipient. */
    async #existing(
        context: MethodContext,
        post: NotifyInput,
        recipients: readonly Subject[],
        occurrence: { readonly thread: string; readonly occurredAt: number },
    ): Promise<ReadonlyMap<string, Notice>> {
        // match the source's keyed notice, or the thread's bursts started within the window
        const { parent, key } = post;
        const { thread, occurredAt } = occurrence;
        const since = occurredAt - Duration.milliseconds(this.definition.collapse ?? COLLAPSE);
        const matched =
            key === undefined
                ? { thread, key: { isNull: true } as const, firstOccurredAt: { gte: since } }
                : {
                      parent: { packageId: parent.packageId, type: parent.type, id: parent.id },
                      key,
                  };

        // read them
        const current = await context.read(notice).findMany({
            where: {
                scope: schema.identifier("space").parse(context.scope),
                recipient: { id: { in: recipients.map((recipient) => recipient.id) } },
                packageId: this.reference.packageId,
                name: this.name,
                ...matched,
            },
        });

        // sort by creation so the latest of each recipient wins
        const ordered = current.toSorted((left, right) => left.createdAt - right.createdAt);

        return new Map(ordered.map((row) => [Subject.key(row.recipient), row]));
    }

    /** Build the call posting a recipient's first notice of a post, by its actor. */
    #post(post: NotifyInput, recipient: Subject, occurrence: Occurrence) {
        const { parent, key, reason } = post;

        return notice.call("post", {
            parent,
            recipient: Subject.object(recipient),
            actor: Subject.object(occurrence.actor),
            packageId: this.reference.packageId,
            name: this.name,
            ...(key === undefined ? {} : { key }),
            thread: occurrence.thread,
            reason,
            payload: occurrence.payload,
            firstOccurredAt: occurrence.occurredAt,
            occurredAt: occurrence.occurredAt,
            ...this.render(occurrence.payload, 1, occurrence.locale),
        });
    }

    /** Build the call replacing or joining an existing notice, counting the occurrence. */
    #occur(post: NotifyInput, known: Notice, occurrence: Occurrence) {
        // replace a keyed notice as a fresh occurrence, or join the thread's burst
        const isReplaced = post.key !== undefined;
        const count = isReplaced ? 1 : known.count + 1;

        return notice.call("occur", {
            id: known.id,
            actor: Subject.object(occurrence.actor),
            reason: post.reason,
            payload: occurrence.payload,
            thread: occurrence.thread,
            count,
            firstOccurredAt: isReplaced ? occurrence.occurredAt : known.firstOccurredAt,
            occurredAt: occurrence.occurredAt,
            ...this.render(occurrence.payload, count, occurrence.locale),
        });
    }

    /** Read the announcement of a source under a key, absent before one. */
    async #announced(
        context: MethodContext,
        source: ObjectReference,
        key: string,
    ): Promise<Announcement | undefined> {
        const [known] = await context.read(announcement).findMany({
            where: {
                packageId: this.reference.packageId,
                name: this.name,
                parent: { packageId: source.packageId, type: source.type, id: source.id },
                key,
            },
        });

        return known;
    }
}

/** One occurrence of a post for one recipient. */
interface Occurrence {
    /** The parsed payload. */
    readonly payload: JsonValue;
    /** The recipient's localization. */
    readonly locale: Localization;
    /** The thread it groups in. */
    readonly thread: string;
    /** When it occurred. */
    readonly occurredAt: number;
    /** Who caused it. */
    readonly actor: Subject;
}

/** The notify method's input: a post's source, recipients, reason and payload. */
export type NotifyInput = MethodContextOf<typeof notice, "notify">["input"];
