import { satisfies, subset, validRange } from "semver";
import * as z from "zod";

/** A version: a calendar release such as 2026.9.0, or source on its way to one: 2026.9.1-dev. */
const VERSION = /^(\d{4})\.([1-9]|1[0-2])\.(0|[1-9]\d*)(-dev)?$/u;

/** The digits of a version's year. */
const YEAR_DIGITS = 4;

/** The schema of a package version, which the version's verbs write through. */
const versionSchema = z.string().regex(VERSION, {
    error: (issue) =>
        `version '${String(issue.input)}' is invalid: must be a release such as 2026.9.0 or source such as 2026.9.1-dev`,
});

/** A package version: a release such as 2026.9.0, or source on its way to one. */
export const Version = Object.assign(versionSchema, {
    /** Report whether a version is a release, not source on its way to one. */
    isRelease(version: string): boolean {
        return !components(version).isSource;
    },

    /** Report whether a version meets a dependency spec: a range by its release, or any tag. */
    meets(version: string, spec: string): boolean {
        // take a spec that is no range as a tag, as npm does, which the registry resolves
        if (validRange(spec) === null) {
            return true;
        }

        // meet it as the version itself, or a source version as the release it is on its way to
        const isSource = VERSION.exec(version)?.[4] !== undefined;
        const options = { includePrerelease: true };

        return (
            satisfies(version, spec, options) ||
            (isSource && satisfies(Version.release(version), spec, options))
        );
    },

    /** Narrow a dependency spec to a version's release or later. */
    narrow(spec: string, oldest: string): string {
        // take every later release the spec allows
        const later = `>=${Version.release(oldest)}`;
        const range = validRange(spec);
        if (range === null || subset(later, range)) {
            return later;
        }

        // narrow each alternative of the range
        return range
            .split("||")
            .map((each) => `${each} ${later}`)
            .join(" || ");
    },

    /** Order versions by release, source just before the release it is on its way to. */
    compare(left: string, right: string): number {
        // find the first differing calendar number
        const first = components(left);
        const second = components(right);
        const differences = [
            first.year - second.year,
            first.month - second.month,
            first.release - second.release,
        ];
        const difference = differences.find((each) => each !== 0);
        if (difference !== undefined) {
            return Math.sign(difference);
        }

        // order source before its release
        return Number(second.isSource) - Number(first.isSource);
    },

    /** Read the release a version is, or the one source is on its way to. */
    release(version: string): string {
        const { year, month, release } = components(version);

        return write(year, month, release);
    },

    /** Write a release of the UTC month a time lies in, by its number. */
    at(time: number, release: number): string {
        const date = new Date(time);

        return write(date.getUTCFullYear(), date.getUTCMonth() + 1, release);
    },

    /** Write the first release of the UTC month a time lies in. */
    first(at: number): string {
        return Version.at(at, 0);
    },

    /** Read the next release after a release, in its year and month. */
    next(version: string): string {
        const { year, month, release, isSource } = components(version);
        if (isSource) {
            throw new TypeError(`version '${version}' is not a release`);
        }

        return write(year, month, release + 1);
    },

    /** Read the release after the newest one at a time: the next this month, else the first. */
    after(newest: string | undefined, now: number): string {
        // start this month at its first release, and follow a release of this month or a later one
        const first = Version.first(now);
        const isThisMonth = newest !== undefined && Version.compare(newest, first) >= 0;

        return isThisMonth ? Version.next(newest) : first;
    },

    /** Write the version of source after a release at a time, marked as source. */
    source(release: string, now: number): string {
        return `${Version.after(release, now)}-dev`;
    },
});

/** A package version. */
export type Version = z.infer<typeof Version>;

/** Write a release's calendar numbers as a version, its year in four digits. */
function write(year: number, month: number, release: number): string {
    return `${String(year).padStart(YEAR_DIGITS, "0")}.${month}.${release}`;
}

/** The versions from an oldest to a newest, both included. */
export const VersionRange = z.strictObject({
    /** The oldest version in the range. */
    oldest: Version,
    /** The newest version in the range. */
    newest: Version,
});

/** The versions from an oldest to a newest, both included. */
export type VersionRange = z.infer<typeof VersionRange>;

/** Read a version's calendar numbers, and whether it is source on its way to that release. */
function components(version: string) {
    // read the calendar numbers and the source mark
    const [, year, month, release, source] = VERSION.exec(version) ?? [];
    if (year === undefined) {
        throw new TypeError(`version '${version}' is invalid: must be a release or source of one`);
    }

    return {
        year: Number(year),
        month: Number(month),
        release: Number(release),
        isSource: source !== undefined,
    };
}
