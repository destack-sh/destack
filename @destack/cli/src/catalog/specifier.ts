import { PackageName } from "@destack/package";
import { CliError } from "../error/index.ts";

/** The separator of a package specifier's version or tag. */
const VERSION_SEPARATOR = "@";

/** A directory argument: one starting with `.` or `/`, such as `.`, `./site` or `/work/site`. */
const DIRECTORY_PATTERN = /^[./]/u;

/** A package a command names: a release or channel, or a checkout's package directory. */
export type PackageSpecifier =
    | {
          /** A package's release by version, or the release a channel points at. */
          readonly kind: "release";
          /** The package's name, such as @ada/tasks. */
          readonly name: string;
          /** The version or channel asked for, absent for the latest. */
          readonly release: string | null;
      }
    | {
          /** A package directory of a checkout on this computer. */
          readonly kind: "checkout";
          /** The directory, relative to the working directory or absolute. */
          readonly directory: string;
      };

/** Read package specifiers. */
export const PackageSpecifier = {
    /** Read `@scope/name[@version]` or `./dir`. */
    read(text: string): PackageSpecifier {
        // read a checkout's directory by its path
        if (DIRECTORY_PATTERN.test(text)) {
            return { kind: "checkout", directory: text };
        }

        // read a package's version or channel after its name's leading separator
        const separator = text.lastIndexOf(VERSION_SEPARATOR);
        const name = separator > 0 ? text.slice(0, separator) : text;
        if (!PackageName.safeParse(name).success) {
            throw CliError.of(
                "USAGE_INVALID",
                `package '${text}' is invalid: use @scope/name[@version]`,
            );
        }

        return {
            kind: "release",
            name,
            release: separator > 0 ? text.slice(separator + 1) : null,
        };
    },

    /** Read `@scope/name[@version|@channel]`, refusing a checkout. */
    release(text: string): Extract<PackageSpecifier, { readonly kind: "release" }> {
        const specifier = PackageSpecifier.read(text);
        if (specifier.kind !== "release") {
            throw CliError.of(
                "USAGE_INVALID",
                `package '${text}' is invalid: use @scope/name[@version], not a branch`,
            );
        }

        return specifier;
    },
};
