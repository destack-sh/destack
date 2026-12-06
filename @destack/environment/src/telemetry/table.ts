import type {
    Attributes,
    HrTime,
    Link,
    SpanContext,
    SpanKind,
    SpanStatusCode,
} from "@opentelemetry/api";
import { type InstrumentationScope, millisToHrTime } from "@opentelemetry/core";
import type { Resource } from "@opentelemetry/resources";
import type { ReadableSpan, Span, SpanProcessor, TimedEvent } from "@opentelemetry/sdk-trace";
import { present } from "@destack/schema";
import { Clock } from "../clock/clock.ts";

/** A span's start and end on the host's clock, in fractional UTC epoch milliseconds. */
export interface HostTime {
    /** When the span started. */
    readonly start: number;
    /** When the span ended. */
    readonly end: number;
}

/** The ended spans of a world, column by column, with their names, keys and texts interned. */
export class SpanTable implements SpanProcessor {
    /** The interned names, attribute keys and string values, each text once. */
    readonly #texts = new Map<string, string>();
    /** The resources and instrumentation scopes the spans name, each once. */
    readonly #origins: { readonly resource: Resource; readonly scope: InstrumentationScope }[] = [];
    /** The origin of each resource and scope, by resource and scope name. */
    readonly #originsOf = new Map<Resource, Map<InstrumentationScope, number>>();

    /** Each span's name. */
    readonly #names: string[] = [];
    /** Each span's kind. */
    readonly #kinds: SpanKind[] = [];
    /** Each span's context. */
    readonly #contexts: SpanContext[] = [];
    /** Each span's parent's context, absent for a root. */
    readonly #parents: (SpanContext | undefined)[] = [];
    /** Each span's origin, as an index into the origins. */
    readonly #originIndexes: number[] = [];
    /** Each span's start, end and duration, six numbers a span as seconds and nanoseconds. */
    readonly #times: number[] = [];
    /** Each span's host start and end, two numbers a span, NaN for a span another process ended. */
    readonly #hostTimes: number[] = [];
    /** Each span's status code. */
    readonly #codes: SpanStatusCode[] = [];
    /** Each span's first attribute, as an index into the keys and values, and one past the last. */
    readonly #offsets: number[] = [0];
    /** The attribute keys of every span, in order. */
    readonly #keys: string[] = [];
    /** The attribute values of every span, in order. */
    readonly #values: Exclude<Attributes[string], undefined>[] = [];

    /** The rare parts of a span, by span: status messages, links, events and dropped counts. */
    readonly #rare = new Map<number, Rare>();
    /** Each running span with the host time it started at, by span identifier. */
    readonly #running = new Map<string, { readonly span: Span; readonly start: number }>();
    /** The index of each ended span, by span identifier. */
    readonly #indexes = new Map<string, number>();

    /** The spans ended so far. */
    get length(): number {
        return this.#names.length;
    }

    /** Note a span's host start. */
    onStart(span: Span): void {
        this.#running.set(span.spanContext().spanId, { span, start: SpanTable.#now() });
    }

    /** Add an ended span with its host start and end. */
    onEnd(span: ReadableSpan): void {
        // take the host start of a span this process started
        const { spanId } = span.spanContext();
        const running = this.#running.get(spanId);
        this.#running.delete(spanId);

        // add it, timed on the host when it ran here
        this.add(
            span,
            running === undefined ? undefined : { start: running.start, end: SpanTable.#now() },
        );
    }

    /** Add an ended span, with its host time when it ran on this host. */
    add(span: ReadableSpan, host: HostTime | undefined): void {
        // add its name, kind, context, parent and origin
        const index = this.#names.length;
        this.#names.push(this.#intern(span.name));
        this.#kinds.push(span.kind);
        this.#contexts.push(span.spanContext());
        this.#parents.push(span.parentSpanContext);
        this.#originIndexes.push(this.#origin(span.resource, span.instrumentationScope));
        this.#indexes.set(span.spanContext().spanId, index);

        // add its world times and host times, and its status
        this.#times.push(...span.startTime, ...span.endTime, ...span.duration);
        this.#hostTimes.push(host?.start ?? Number.NaN, host?.end ?? Number.NaN);
        this.#codes.push(span.status.code);

        // add its attributes, interning keys and texts
        for (const [key, value] of Object.entries(span.attributes)) {
            if (value !== undefined) {
                this.#keys.push(this.#intern(key));
                this.#values.push(typeof value === "string" ? this.#intern(value) : value);
            }
        }
        this.#offsets.push(this.#keys.length);

        // keep the rare parts of a span that has them
        const rare = {
            message: span.status.message,
            links: span.links,
            events: span.events,
            dropped: [
                span.droppedAttributesCount,
                span.droppedEventsCount,
                span.droppedLinksCount,
            ] as const,
        };
        const isRare =
            rare.message !== undefined ||
            rare.links.length > 0 ||
            rare.events.length > 0 ||
            rare.dropped.some((count) => count > 0);
        if (isRare) {
            this.#rare.set(index, rare);
        }
    }

    /** Read an ended span, on the world's clock. */
    span(index: number): ReadableSpan {
        return this.#read(index, undefined);
    }

    /** Read an ended span on the host's clock where it ran here, else on its own. */
    hostSpan(index: number): ReadableSpan {
        return this.#read(index, this.hostTime(index));
    }

    /** Read a span's host start and end, absent for a span another process ended. */
    hostTime(index: number): HostTime | undefined {
        const start = present(this.#hostTimes[index * 2], "the span's host start");
        const end = present(this.#hostTimes[index * 2 + 1], "the span's host end");

        return Number.isNaN(start) ? undefined : { start, end };
    }

    /** Find an ended span's index by its identifier, absent for none. */
    indexOf(spanId: string): number | undefined {
        return this.#indexes.get(spanId);
    }

    /** List the running spans, oldest first, with their attributes and host time so far. */
    running(): string[] {
        // label each span by its name and attributes, with the host time since its start
        const now = SpanTable.#now();

        return [...this.#running.values()].map(({ span, start }) => {
            const { name, attributes } = span;
            const elapsed = Math.round(now - start);

            return `${name} ${JSON.stringify(attributes)} running ${elapsed} ms`;
        });
    }

    /** Flush nothing, as the spans stay in memory. */
    forceFlush(): Promise<void> {
        return Promise.resolve();
    }

    /** Stop nothing, as the spans stay in memory. */
    shutdown(): Promise<void> {
        return Promise.resolve();
    }

    /** Read an ended span as OpenTelemetry's readable span, on the host's clock when given. */
    #read(index: number, host: HostTime | undefined): ReadableSpan {
        // read its columns and rare parts
        const context = present(this.#contexts[index], "the span's context");
        const parent = this.#parents[index];
        const origin = present(
            this.#origins[present(this.#originIndexes[index], "the span's origin")],
            "the origin",
        );
        const rare = this.#rare.get(index);
        const message = rare?.message;
        const [droppedAttributes, droppedEvents, droppedLinks] = rare?.dropped ?? [0, 0, 0];

        // read its times, the host's when given
        const world = {
            start: this.#hrTime(index * 6),
            end: this.#hrTime(index * 6 + 2),
            duration: this.#hrTime(index * 6 + 4),
        };
        const timed = host === undefined ? world : SpanTable.#hrTimes(host);

        // collect its attributes in order
        const attributes: Attributes = {};
        const from = present(this.#offsets[index], "the span's first attribute");
        const to = present(this.#offsets[index + 1], "the span's last attribute");
        for (let each = from; each < to; each += 1) {
            attributes[present(this.#keys[each], "the attribute's key")] = this.#values[each];
        }

        return {
            name: present(this.#names[index], "the span's name"),
            kind: present(this.#kinds[index], "the span's kind"),
            spanContext: () => context,
            ...(parent === undefined ? {} : { parentSpanContext: parent }),
            startTime: timed.start,
            endTime: timed.end,
            duration: timed.duration,
            status: {
                code: present(this.#codes[index], "the span's status"),
                ...(message === undefined ? {} : { message }),
            },
            attributes,
            links: rare?.links ?? [],
            events: rare?.events ?? [],
            ended: true,
            resource: origin.resource,
            instrumentationScope: origin.scope,
            droppedAttributesCount: droppedAttributes,
            droppedEventsCount: droppedEvents,
            droppedLinksCount: droppedLinks,
        };
    }

    /** Read a time of the world's as seconds and nanoseconds, from its place in the times. */
    #hrTime(offset: number): HrTime {
        return [
            present(this.#times[offset], "the time's seconds"),
            present(this.#times[offset + 1], "the time's nanoseconds"),
        ];
    }

    /** Intern a text, answering its one copy. */
    #intern(text: string): string {
        // answer the copy interned before
        const interned = this.#texts.get(text);
        if (interned !== undefined) {
            return interned;
        }

        // intern the text itself
        this.#texts.set(text, text);

        return text;
    }

    /** Find or add a resource and scope's origin, answering its index. */
    #origin(resource: Resource, scope: InstrumentationScope): number {
        // read the resource's scopes
        const scopes = this.#originsOf.get(resource) ?? new Map<InstrumentationScope, number>();
        this.#originsOf.set(resource, scopes);

        // find the scope's origin, else add it
        const known = scopes.get(scope);
        if (known !== undefined) {
            return known;
        }
        const index = this.#origins.length;
        this.#origins.push({ resource, scope });
        scopes.set(scope, index);

        return index;
    }

    /** Convert a host start and end into OpenTelemetry's start, end and duration. */
    static #hrTimes(host: HostTime): {
        readonly start: HrTime;
        readonly end: HrTime;
        readonly duration: HrTime;
    } {
        return {
            start: millisToHrTime(host.start),
            end: millisToHrTime(host.end),
            duration: millisToHrTime(host.end - host.start),
        };
    }

    /** Read the host's time in fractional epoch milliseconds on its monotonic clock. */
    static #now(): number {
        return performance.timeOrigin + Clock.monotonic.now();
    }
}

/** The parts few spans have: a status message, links, events and dropped counts. */
interface Rare {
    /** The status message, absent for none. */
    readonly message: string | undefined;
    /** The links. */
    readonly links: Link[];
    /** The events. */
    readonly events: TimedEvent[];
    /** The dropped attributes, events and links. */
    readonly dropped: readonly [number, number, number];
}
