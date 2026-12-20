import {
    CallErrorCode,
    DomainError,
    defineErrorFamily,
    FamilyError,
    type ReasonOf,
} from "@destack/error";
import { schema } from "@destack/schema";
import { relative } from "node:path";
import { stripVTControlCharacters } from "node:util";

/** The place a bundle error points at, absent for an error of the whole bundle. */
const BundleLocation = schema.object({
    /** The module's absolute path. */
    file: schema.string(),
    /** The line, counted from one. */
    line: schema.number(),
    /** The column, counted from zero. */
    column: schema.number(),
});

/** An error a Rolldown bundle failure aggregates. */
const BundleEntry = schema.looseObject({
    message: schema.string(),
    loc: BundleLocation.exactOptional(),
    id: schema.string().exactOptional(),
    plugin: schema.string().exactOptional(),
    hook: schema.string().exactOptional(),
});

/** The errors a Rolldown bundle failure aggregates. */
const BundleErrors = schema.array(BundleEntry).min(1);

/** The build package's failures, each reason with the call error code it answers. */
export const BuildError = defineErrorFamily({
    reasons: {
        // not found
        BLOB_NOT_FOUND: {},
        BUNDLE_NOT_FOUND: {},
        GRAPH_NOT_FOUND: {},
        MANIFEST_NOT_FOUND: {},
        MEMBER_NOT_FOUND: {},
        STORE_NOT_FOUND: {},

        // conflict
        ATTACHMENT_CONFLICT: {},
        SOURCE_CONFLICT: {},

        // invalid
        ASSET_INVALID: {},
        BUNDLE_INVALID: {},
        CACHE_DIRECTORY_INVALID: {},
        CATALOG_INVALID: {},
        DECLARATION_INVALID: {},
        DEPENDENCY_INVALID: {},
        DIGEST_INVALID: {},
        ENTRY_INVALID: {},
        EXTENSION_INVALID: {},
        INSPECTION_INVALID: {},
        LINK_INVALID: {},
        LOCKFILE_INVALID: {},
        MANIFEST_BLOB_INVALID: {},
        MANIFEST_INVALID: {},
        OBJECT_INVALID: {},
        OUTPUT_INVALID: {},
        RUNTIME_MODULE_INVALID: {},
        TIMEOUT_INVALID: {},

        // unsupported
        BUNDLE_UNSUPPORTED: {},
        MANIFEST_FORMAT_UNSUPPORTED: {},

        // unavailable
        STORE_UNAVAILABLE: {},

        // unreachable
        COMPILER_UNREACHABLE: {},
        STORE_UNREACHABLE: {},

        // cancelled
        BUILD_CANCELLED: {},

        // broken
        BUNDLE_BROKEN: {},
        CHECKOUT_BROKEN: {},
        COMPILER_BROKEN: {},
        INVARIANT_BROKEN: {},
        STORE_BROKEN: {},
    },
    audience: "host",
});

/** A stable cause of build failures. */
export type BuildReason = ReasonOf<typeof BuildError>;

/** Report a build extension's failure, keeping a package's own failure and a bundle failure. */
export function extensionFailureOf(cause: unknown, directory: string): Error {
    // keep a package's declared failure, such as a web or view refusal, as it is
    if (DomainError.is(cause)) {
        return cause;
    }
    // report the bundle failure of a compiling extension
    else if (isBundleFailure(cause)) {
        return bundleFailureOf(cause, directory);
    }
    // report any other failure as the extension's
    else {
        const message = cause instanceof Error ? cause.message : String(cause);

        return BuildError.of("EXTENSION_INVALID", message, { cause });
    }
}

/** Report a failed bundle by its errors located in a package, keeping a plugin's failure. */
export function bundleFailureOf(error: unknown, directory: string): Error {
    // find a family failure a plugin threw among the errors a Rolldown bundle failure aggregates
    const errors: unknown = error instanceof Error ? Reflect.get(error, "errors") : undefined;
    const entries: unknown[] = Array.isArray(errors) ? errors : [];
    const declared = entries.find((entry): entry is FamilyError => entry instanceof FamilyError);

    // restore its code, which Rolldown moves to pluginCode when it marks a hook's error
    if (declared !== undefined) {
        const code: unknown = Reflect.get(declared, "pluginCode") ?? declared.code;
        if (typeof code !== "string" || !CallErrorCode.is(code)) {
            return BuildError.of(
                "INVARIANT_BROKEN",
                `the bundler lost the code of '${declared.reason}'`,
                {
                    cause: error,
                },
            );
        }
        const { domain, reason, data, audience } = declared;

        return new FamilyError({ domain, reason, code, data, audience }, declared.message, {
            cause: declared.cause,
        });
    }

    // read each error's own keys, as Error hides its message, without those set to undefined
    const keys = Object.keys(BundleEntry.shape);
    const defined = entries.map((entry) =>
        typeof entry === "object" && entry !== null
            ? Object.fromEntries(
                  keys
                      .map((key): [string, unknown] => [key, Reflect.get(entry, key)])
                      .filter(([, value]) => value !== undefined),
              )
            : entry,
    );
    const parsed = BundleErrors.safeParse(Array.isArray(errors) ? defined : errors);
    if (!parsed.success) {
        const message = error instanceof Error ? error.message : String(error);

        return BuildError.of("BUNDLE_INVALID", message, { cause: error });
    }
    const reasons = parsed.data.map((entry) => locate(entry, directory));

    return BuildError.of("BUNDLE_INVALID", reasons.join("\n"), { cause: error });
}

/** Read a bundle error as its place, module or hook, and its first telling line. */
function locate(entry: schema.Infer<typeof BundleEntry>, directory: string): string {
    // name the module and the plugin's hook of an error without a place, or keep one of the whole bundle
    if (entry.loc === undefined) {
        const module = entry.id === undefined ? undefined : relative(directory, entry.id);
        const parts = [module, entry.plugin, entry.hook, entry.message];

        return parts.filter((part) => part !== undefined).join(": ");
    }

    // skip a heading line that only counts the errors under it, and the code frame after the reason
    const lines = stripVTControlCharacters(entry.message)
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "");
    const reason = lines.find((line) => !line.endsWith(":")) ?? entry.message;
    const { file, line, column } = entry.loc;

    return `${relative(directory, file)}:${String(line)}:${String(column + 1)}: ${reason}`;
}

/** Report whether a failure is a Rolldown bundle failure, which aggregates its errors. */
function isBundleFailure(error: unknown): boolean {
    return error instanceof Error && BundleErrors.safeParse(Reflect.get(error, "errors")).success;
}
