import { binary, defineTable, text, textEnum } from "@destack/db";
import type { CallErrorCode } from "@destack/error";
import { RetryPolicy } from "@destack/environment";
import { OtlpSignal } from "@destack/telemetry/otlp";

/** How a device retries sending its stored telemetry, as the outbox retries its pushes. */
export const OTLP_DELIVERY_RETRY = RetryPolicy.of({ maximumInterval: 60_000 });

/**
 * The most bytes of stored exports, past which the older half goes.
 *
 * A record is about 1 KB of OTLP/JSON, 200 bytes compressed.
 * One a second makes 0.7 MB an hour, so 16 MiB covers some 23 hours without the origin,
 * and stays small beside a person's data in a browser.
 */
export const OTLP_STORAGE_BYTES = 16 * 1024 * 1024;

/** The codes of a malformed export, which no retry fixes. */
export const REFUSED_EXPORT_CODES: ReadonlySet<CallErrorCode> = new Set<CallErrorCode>([
    "BAD_REQUEST",
    "PAYLOAD_TOO_LARGE",
    "UNSUPPORTED_MEDIA_TYPE",
    "UNPROCESSABLE_CONTENT",
]);

/**
 * An OTLP/JSON export request a device stores until its origin takes it.
 *
 * An export whose answer is lost is sent again, so its origin may record it twice.
 */
export const otlpExport = defineTable("otlp_export", {
    /** The export, a UUIDv7 that orders the exports by age. */
    id: text("id").primaryKey(),
    /** The signal it exports. */
    signal: textEnum("signal", OtlpSignal.all).notNull(),
    /** The request's OTLP/JSON body, gzip-compressed. */
    body: binary("body").notNull(),
});
