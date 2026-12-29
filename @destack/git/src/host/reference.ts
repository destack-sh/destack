import type { Environment } from "@destack/environment";
import type { PlainDate } from "@destack/schema";
import { GitReference } from "../storage/index.ts";
import { Git } from "./git.ts";

/** The branches, tags and checkouts of a repository, by name. */
export class ReferenceIndex {
    /** The object of each reference. */
    readonly objects: Map<string, string>;

    /** Index references by name. */
    private constructor(objects: Map<string, string>) {
        this.objects = objects;
    }

    /** Read the references of a repository, without what they point at. */
    static async read(
        path: string,
        environment: Environment<"process" | "host">,
    ): Promise<ReferenceIndex> {
        const listed = await Git.run(
            path,
            [
                "for-each-ref",
                "--format=%(objectname) %(refname)",
                ...Object.values(GitReference.namespaces),
            ],
            environment,
        );
        const lines = listed.split("\n").filter((line) => line !== "");

        return new ReferenceIndex(
            new Map(
                lines.map((line) => {
                    const separator = line.indexOf(" ");

                    return [line.slice(separator + 1), line.slice(0, separator)];
                }),
            ),
        );
    }

    /** Report whether a name has a reference, or a directory beside or above it has the place. */
    isTaken(name: string): boolean {
        return (
            this.objects.has(name) ||
            this.#parent(name) !== undefined ||
            [...this.objects.keys()].some((each) => each.startsWith(`${name}/`))
        );
    }

    /** Write a name beside a present reference, such as refs/heads/main-2026-12-29. */
    beside(name: string, date: PlainDate, count: number): string {
        const parent = this.#parent(name) ?? name;
        const suffix = count === 1 ? date : `${date}-${String(count)}`;

        return `${parent}-${suffix}${name.slice(parent.length)}`;
    }

    /** Find the reference in the place of a directory of a name, as git stores them as files. */
    #parent(name: string): string | undefined {
        return [...this.objects.keys()].find((each) => name.startsWith(`${each}/`));
    }
}
