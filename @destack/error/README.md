# @destack/error

Declare the errors a package's callers receive, each with a stable reason, an HTTP code and typed data.

## Overview

`@destack/error` is Destack's error model, like gRPC's over HTTP.
You declare the reasons a package fails with, and callers receive each failure in one `Failure` shape.

1. **Families**: declare a package's reasons and their data with `defineErrorFamily`, and throw errors of the reasons.
2. **Reasons**: name each reason `<NOUN>_<CONDITION>`, and the condition sets the HTTP code.
3. **Failures**: send an error as a `Failure`, and check the `Failure` on the caller's side.

For example, this is how you declare a family, throw an error by reason, and check the error after a call.

```ts
import { defineErrorFamily, Failure } from "@destack/error";
import { schema } from "@destack/schema";

// declare the package's reasons and their data
export const NoteError = defineErrorFamily({
    reasons: {
        NOTE_NOT_FOUND: {},
        NOTE_BLOCKED: { data: schema.object({ holder: schema.string() }) },
    },
});

// create an error of a reason with its data
const error = NoteError.of("NOTE_BLOCKED", "cannot edit note 'Plans': 'ada' is editing it", {
    data: { holder: "ada" },
});

// send it as a failure, and raise it again on the caller's side
const failure = Failure.of(error);
const raised = Failure.error(failure);

// check the reason, which types its data
if (NoteError.is(raised, "NOTE_BLOCKED")) {
    console.log(raised.data.holder);
}
```

## Reference

### Families

Each package declares its errors as one family: `defineErrorFamily` lists the reasons, each with a schema for its `data`.
Callers receive the errors of a `"caller"` family as declared, and the errors of a `"host"` family as internal errors; only the host's logs contain the reason.

```ts excerpt src/family.ts
export class ErrorFamily<Reasons extends ReasonDeclarations> {
    /** The package of the reasons. */
    readonly domain: string;
    /** The schema of the family's reason names, such as for a column storing a reason. */
    readonly reason: schema.Schema<keyof Reasons & string, keyof Reasons & string>;
    /** Who the family's failures are for. */
    readonly audience: ErrorAudience;
    /** Create a failure of a reason, and check `data` against the schema of the reason. */
    of<const Reason extends keyof Reasons & string>(
        reason: Reason,
        message: string,
        ...[options]: FailureOptions<ReasonData<Reasons[Reason]>, Reason>
    ): FamilyError<Reason>;
    /** Report whether a thrown or received value is a failure of the family, and type `data`. */
    is<const Reason extends keyof Reasons & string = keyof Reasons & string>(
        value: unknown,
        reason?: Reason,
    ): value is FamilyFailure<Reason, ReasonDetail<Reasons[Reason]>>;
    /** Describe the family's reasons as the manifest lists them. */
    describe(): ReasonDescription[];
}
```

### Reasons

Callers branch on `Failure.reason`, so a reason stays the same once a package ships it.
A reason is `<NOUN>_<CONDITION>`, and the condition sets the code and the message shape, so `NOTE_NOT_FOUND` is a 404 in every package.

| Condition          | Code                      | Message                                           |
| ------------------ | ------------------------- | ------------------------------------------------- |
| `_NOT_FOUND`       | `"NOT_FOUND"`             | `<noun> '<value>' not found`                      |
| `_EXISTS`          | `"CONFLICT"`              | `<noun> '<value>' already exists`                 |
| `_CONFLICT`        | `"CONFLICT"`              | `cannot <verb> <noun> '<value>': <why>`           |
| `_INVALID`         | `"BAD_REQUEST"`           | `<noun> '<value>' is invalid: <why>`              |
| `_REQUIRED`        | `"BAD_REQUEST"`           | `<what> is required`                              |
| `_UNAUTHENTICATED` | `"UNAUTHORIZED"`          | `authentication required: <why>`                  |
| `_DENIED`          | `"FORBIDDEN"`             | `<noun> '<value>' is forbidden: <why>`            |
| `_BLOCKED`         | `"PRECONDITION_FAILED"`   | `cannot <verb> <noun> '<value>': <why>`           |
| `_EXHAUSTED`       | `"TOO_MANY_REQUESTS"`     | `<noun> '<value>' exceeds <limit>`                |
| `_UNSUPPORTED`     | `"NOT_IMPLEMENTED"`       | `<thing> is not supported`                        |
| `_MOVED`           | `"MISDIRECTED_REQUEST"`   | `<noun> '<value>' moved to '<where>'`             |
| `_UNAVAILABLE`     | `"SERVICE_UNAVAILABLE"`   | `<noun> '<value>' is unavailable: <why>`          |
| `_UNREACHABLE`     | `"BAD_GATEWAY"`           | `could not <verb> <noun> '<value>'`               |
| `_CANCELLED`       | `"CLIENT_CLOSED_REQUEST"` | `<what> was cancelled`                            |
| `_BROKEN`          | `"INTERNAL_SERVER_ERROR"` | `<noun> '<value>' <fact that must never be true>` |

### Failures

A failed call returns a `Failure`: JSON with the `code`, `reason` and `data` of the thrown error.
`Failure.error` converts the `Failure` back to the error on the caller's side, and an error without a declared reason becomes an internal error.

```ts excerpt src/failure.ts
const failureSchema = schema.object({
    /** The call error code, such as CONFLICT. */
    code: schema.enum(CallErrorCode.codes),
    /** The failure's stable cause within its domain, such as REVISION_STALE. */
    reason: FailureReason,
    /** The package whose reason it is, such as @destack/object, or http. */
    domain: schema.string().min(1),
    /** The readable message. */
    message: schema.string(),
    /** The structured details. */
    data: schema.json().exactOptional(),
    /** The milliseconds until a retry, as Retry-After states it (RFC 9110 10.2.3). */
    retryAfter: schema.number().nonnegative().exactOptional(),
});

declare const Failure: {
    /** Describe a thrown value as the failure its caller receives. */
    of(error: unknown): Failure;
    /** Raise a received failure again as the error of its family. */
    error(failure: Failure, options?: ErrorOptions): FamilyError;
    /** Read the failure of a failed response, from the body or else from the status and text. */
    async read(response: Pick<Response, "text" | "status">): Promise<Failure>;
    /** Create a failure without a package reason, with the code as the reason. */
    http(code: CallErrorCode, message: string): Failure;
    /** Read the HTTP status of a failure's code. */
    status(failure: Failure): number;
    /** Report whether a thrown value declares a failure other than an internal one. */
    isDeclared(error: unknown): boolean;
    /** Report whether a later attempt may succeed, by the failure's condition. */
    isTransient(failure: Pick<Failure, "code" | "reason" | "domain" | "retryAfter">): boolean;
    /** Report whether a thrown value refuses for good: declared, lasting and uncancelled. */
    isRefusal(error: unknown): error is Error;
};
```

## Examples

### Read a failed response

`Failure.read` reads the failure of a response, and `Failure.error` raises the failure as the declared error.

```ts
import { Failure } from "@destack/error";

declare const url: string;

// raise a failed response as its failure, else read the note
const response = await fetch(url);
if (!response.ok) {
    throw Failure.error(await Failure.read(response));
}
const note = await response.json();
```

### Retry a lost race

`Failure.isTransient` checks whether a retry may succeed, such as after a lost race or with a busy peer (AIP-194).

```ts
import { Failure } from "@destack/error";

declare function attempt(): Promise<void>;

// try once more only after a transient failure
try {
    await attempt();
} catch (error) {
    if (!Failure.isTransient(Failure.of(error))) {
        throw error;
    }
    await attempt();
}
```

## Conventions

### Messages

A message describes what failed and why; messages that several packages share are defined in one method, such as `PermissionReference.forbidden`.

| Rule                                     | Example                                                           |
| ---------------------------------------- | ----------------------------------------------------------------- |
| The noun is the thing acted on.          | `claim 'destack' is forbidden: unresolvable by machine 'release'` |
| The clause states the rule.              | `'x-key' header is invalid: must be base64`                       |
| A missing piece is `missing <what>`.     | `request is invalid: missing client`                              |
| The clause stands alone.                 | `measured key is required: 'sum' fold`                            |
| A subject is its type and name.          | `machine 'release'`                                               |
| Each check has a separate message.       | `token is invalid: must expire after its issue`                   |
| A `BROKEN` message states what it found. | `compiler returned 'ready' for a 'build' request`                 |

## Comparison

### gRPC ErrorInfo

Reasons, domains and data follow gRPC's `ErrorInfo` (AIP-193).
The code is an HTTP status name instead of a gRPC code, and the reason's condition sets it.

| gRPC                 | `@destack/error` | Difference                               |
| -------------------- | ---------------- | ---------------------------------------- |
| `ErrorInfo.reason`   | `reason`         | ends with a condition                    |
| `ErrorInfo.domain`   | `domain`         | the package name                         |
| `ErrorInfo.metadata` | `data`           | any JSON, checked by the reason's schema |
| `Status.code`        | `code`           |                                          |
| `RetryInfo`          | `retryAfter`     |                                          |
