import { type JsonValue, present, schema } from "@destack/schema";
import { type CallErrorCode, type DomainError, ERROR_CONDITIONS, ErrorCondition } from "./error.ts";
import { Failure } from "./failure.ts";

/** A reason a family declares: the schema of its data; its condition sets its call error code. */
export interface ReasonDeclaration {
    /** The schema of the structured details the failure carries, none when absent. */
    readonly data?: schema.Schema<JsonValue>;
    /** The text people read for a refusal of the reason, none when absent. */
    readonly description?: unknown;
}

/** The reasons a family declares, by name. */
export type ReasonDeclarations = Readonly<Record<string, ReasonDeclaration>>;

/** The data a declared reason takes, as its schema reads it, absent without a data schema. */
export type ReasonData<Declaration extends ReasonDeclaration> =
    Declaration["data"] extends schema.Schema<JsonValue>
        ? schema.Input<Declaration["data"]>
        : undefined;

/** The data a failure of a declared reason carries, as its schema parsed it. */
export type ReasonDetail<Declaration extends ReasonDeclaration> =
    Declaration["data"] extends schema.Schema<JsonValue>
        ? schema.Infer<Declaration["data"]>
        : undefined;

/** The options of a failure, required with the data any of its reasons needs. */
export type FailureOptions<Data> = [Exclude<Data, undefined>] extends [never]
    ? [options?: ErrorOptions & { readonly data?: never }]
    : [options: ErrorOptions & { readonly data: Exclude<Data, undefined> }];

/** A reason as the manifest lists it: its domain, name and call error code (AIP-193). */
export const ReasonDescription = Failure.pick({ domain: true, reason: true, code: true });
/** A reason as the manifest lists it. */
export type ReasonDescription = schema.Infer<typeof ReasonDescription>;

/** A thrown failure of one reason a family declares, raised here or decoded from a call. */
export type FamilyFailure<
    Reason extends string = string,
    Data extends JsonValue | undefined = JsonValue | undefined,
> = Error & {
    /** The package whose reason it is. */
    readonly domain: string;
    /** The failure's stable cause within its package. */
    readonly reason: Reason;
    /** The call error code a caller receives. */
    readonly code: CallErrorCode;
    /** The structured details. */
    readonly data: Data;
};

/** Who a family's failures are for: callers, or the host alone, which callers see as internal. */
export type ErrorAudience = "caller" | "host";

/** A failure of one reason a family declares, as a caller receives it. */
export class FamilyError<
    Reason extends string = string,
    Data extends JsonValue | undefined = JsonValue | undefined,
>
    extends Error
    implements DomainError
{
    /** The package whose reason it is. */
    readonly domain: string;
    /** The failure's stable cause within its package. */
    readonly reason: Reason;
    /** The call error code a caller receives. */
    readonly code: CallErrorCode;
    /** The structured details, checked against the reason's schema, absent without one. */
    readonly data: Data;
    /** Who the failure is for, as its family declares. */
    readonly audience: ErrorAudience;

    /** Create a failure of a family's reason. */
    constructor(
        failure: {
            readonly domain: string;
            readonly reason: Reason;
            readonly code: CallErrorCode;
            readonly data: Data;
            readonly audience: ErrorAudience;
        },
        message: string,
        options?: ErrorOptions,
    ) {
        // keep the message and cause, and the failure's domain, reason, code and data
        super(message, options);
        this.name = "FamilyError";
        this.domain = failure.domain;
        this.reason = failure.reason;
        this.code = failure.code;
        this.data = failure.data;
        this.audience = failure.audience;
    }

    /** Convert the failure to the call error a caller receives. */
    toCallError(): Failure {
        const failure = {
            code: this.code,
            reason: this.reason,
            domain: this.domain,
            message: this.message,
        };

        return this.data === undefined ? failure : { ...failure, data: this.data };
    }
}

/** A package's errors: one declaration of every reason it fails with, read by its manifest. */
export class ErrorFamily<Reasons extends ReasonDeclarations> {
    /** The package whose reasons they are. */
    readonly domain: string;
    /** The declared reasons, by name. */
    readonly reasons: Reasons;
    /** The schema of the family's reason names, such as for a column storing a reason. */
    readonly reason: schema.Schema<keyof Reasons & string, keyof Reasons & string>;
    /** Who the family's failures are for. */
    readonly audience: ErrorAudience;
    /** The call error code of each reason, read from its condition once. */
    readonly #codes: ReadonlyMap<string, CallErrorCode>;

    /** Create a family of a package's declared reasons, for an audience. */
    constructor(domain: string, reasons: Reasons, audience: ErrorAudience) {
        // keep the domain, the reasons, the audience and the schema of the reasons' names
        this.domain = domain;
        this.reasons = reasons;
        this.audience = audience;
        this.reason = schema.enum(
            Object.keys(reasons).filter((name): name is keyof Reasons & string =>
                Object.hasOwn(reasons, name),
            ),
        );

        // read each reason's code once
        this.#codes = new Map(Object.keys(reasons).map((name) => [name, ErrorFamily.code(name)]));
    }

    /** Create a failure of a reason, with the data its schema checks when it declares one. */
    of<const Reason extends keyof Reasons & string>(
        reason: Reason,
        message: string,
        ...[options]: FailureOptions<ReasonData<Reasons[Reason]>>
    ): FamilyError<Reason> {
        // check the data against the reason's schema
        const declared = present<ReasonDeclaration>(this.reasons[reason], `the reason ${reason}`);
        const data = declared.data?.parse(options?.data);

        return new FamilyError(
            {
                domain: this.domain,
                reason,
                code: present(this.#codes.get(reason), `the code of ${reason}`),
                data,
                audience: this.audience,
            },
            message,
            options?.cause === undefined ? undefined : { cause: options.cause },
        );
    }

    /** Report whether a thrown value is a failure of this family, raised or decoded. */
    is<const Reason extends keyof Reasons & string = keyof Reasons & string>(
        value: unknown,
        reason?: Reason,
    ): value is FamilyFailure<Reason, ReasonDetail<Reasons[Reason]>> {
        // read the value as the failure its caller receives
        if (!(value instanceof Error)) {
            return false;
        }
        const failure = Failure.of(value);

        // match the domain and reason
        const declared = Object.hasOwn(this.reasons, failure.reason)
            ? this.reasons[failure.reason]
            : undefined;
        if (failure.domain !== this.domain || declared === undefined) {
            return false;
        }

        // require the declared data
        const isData = declared.data === undefined || declared.data.safeParse(failure.data).success;

        return isData && (reason === undefined || failure.reason === reason);
    }

    /** Read the text people read for a failure of one of the family's reasons. */
    description(failure: Failure): DescriptionOf<Reasons> | undefined {
        // skip another domain's failure and an unknown reason
        if (failure.domain !== this.domain || !Object.hasOwn(this.reasons, failure.reason)) {
            return undefined;
        }

        // oxlint-disable-next-line typescript/consistent-type-assertions, typescript/no-unsafe-type-assertion -- DescriptionOf reads the same declarations
        return this.reasons[failure.reason]?.description as DescriptionOf<Reasons> | undefined;
    }

    /** Describe the family's reasons as the manifest lists them. */
    describe(): ReasonDescription[] {
        return Object.keys(this.reasons).map((reason) => ({
            domain: this.domain,
            reason,
            code: ErrorFamily.code(reason),
        }));
    }

    /** Read the call error code a reason answers, by its condition. */
    static code(reason: string): CallErrorCode {
        return ERROR_CONDITIONS[ErrorCondition.of(reason)];
    }
}

/** The text people read for the reasons of a family. */
export type DescriptionOf<Reasons extends ReasonDeclarations> =
    Reasons[keyof Reasons] extends infer Declared
        ? Declared extends { readonly description?: infer Description }
            ? unknown extends Description
                ? never
                : Exclude<Description, undefined>
            : never
        : never;

/** The reasons a family declares. */
export type ReasonOf<Family> =
    Family extends ErrorFamily<infer Reasons> ? keyof Reasons & string : never;

/** Declare a package's error family: its reasons, each `<NOUN>_<CONDITION>`, with their data. */
export function defineErrorFamily<const Reasons extends ReasonDeclarations>(
    options: {
        /** The reasons, each `<NOUN>_<CONDITION>`, with the schema of its data. */
        readonly reasons: Reasons & {
            readonly [Name in keyof Reasons]: Name extends `${string}_${ErrorCondition}`
                ? ReasonDeclaration
                : never;
        };
        /** Who the failures are for, callers by default. */
        readonly audience?: ErrorAudience;
    },
    module?: { readonly package: { readonly name: string } },
): ErrorFamily<Reasons> {
    // require the declaring package the module transform passes
    if (module === undefined) {
        throw new TypeError("defineErrorFamily needs the module metadata its transform passes");
    }

    return new ErrorFamily<Reasons>(
        module.package.name,
        options.reasons,
        options.audience ?? "caller",
    );
}
