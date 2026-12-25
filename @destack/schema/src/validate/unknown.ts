import type * as z from "zod";
import type { $ZodIssue } from "zod/v4/core";

/** The path of a field in a value. */
type Path = readonly PropertyKey[];

/**
 * Parse a value that another release wrote, skipping the fields that the schema does not know.
 *
 * It throws the schema's error for a value that is invalid without them too.
 */
export function skipUnknown<Validator extends z.ZodType>(
    validator: Validator,
    value: unknown,
): z.output<Validator> {
    // parse again without the unknown fields of each round, as some hide others
    let known = value;
    let parsed = validator.safeParse(known);
    while (!parsed.success) {
        const given = known;
        const paths = unknownPaths(parsed.error.issues).filter((path) => hasPath(given, path));
        if (paths.length === 0) {
            throw parsed.error;
        }
        known = without(known, paths);
        parsed = validator.safeParse(known);
    }

    return parsed.data;
}

/** Report whether a value has a field at a path, which a schema's own changes may add. */
function hasPath(value: unknown, path: Path): boolean {
    let at = value;
    for (const key of path) {
        if (typeof at !== "object" || at === null || !Object.hasOwn(at, key)) {
            return false;
        }
        at = Reflect.get(at, key);
    }

    return true;
}

/** List the paths of the unknown fields that some issues report. */
function unknownPaths(issues: readonly $ZodIssue[]): Path[] {
    return issues.flatMap((issue): Path[] => {
        // take the fields of an object
        if (issue.code === "unrecognized_keys") {
            return issue.keys.map((key) => [...issue.path, key]);
        }
        // take the fewest fields that make one option of a union valid
        else if (issue.code === "invalid_union") {
            const options = issue.errors
                .map((errors) => ({ errors, paths: unknownPaths(errors) }))
                .filter(({ errors, paths }) => paths.length > 0 && errors.every(isUnknown))
                .toSorted((one, other) => one.paths.length - other.paths.length);

            return (options[0]?.paths ?? []).map((path) => [...issue.path, ...path]);
        } else {
            return [];
        }
    });
}

/** Report whether an issue is about unknown fields alone. */
function isUnknown(issue: $ZodIssue): boolean {
    return (
        issue.code === "unrecognized_keys" ||
        (issue.code === "invalid_union" && unknownPaths([issue]).length > 0)
    );
}

/** Copy a value without the fields at some paths. */
function without(value: unknown, paths: readonly Path[]): unknown {
    // keep a value that no path leads into
    if (paths.length === 0 || typeof value !== "object" || value === null) {
        return value;
    }

    // copy each entry without the fields below it
    const below = Map.groupBy(paths, ([key]) => String(key));
    const entries = Object.entries(value).flatMap(([key, each]): [string, unknown][] => {
        const own = below.get(key) ?? [];
        const isDropped = own.some((path) => path.length === 1);

        return isDropped
            ? []
            : [
                  [
                      key,
                      without(
                          each,
                          own.map((path) => path.slice(1)),
                      ),
                  ],
              ];
    });

    return Array.isArray(value) ? entries.map(([, each]) => each) : Object.fromEntries(entries);
}
