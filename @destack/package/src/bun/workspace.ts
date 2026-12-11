import { join, relative, resolve } from "node:path";
import type { FileSystem } from "@destack/environment";
import { schema } from "@destack/schema";
import { BunLockfile } from "./lockfile.ts";

/** The extensions of the TypeScript modules a package keeps. */
const MODULE_EXTENSIONS = [".ts", ".tsx"] as const;

/** The name a package's manifest gives it. */
const PackageName = schema.looseObject({ name: schema.string().min(1) });

/** The exports a package's manifest declares. */
const PackageExports = schema.looseObject({
    exports: schema.record(schema.string(), schema.unknown()).exactOptional(),
});

/** One package of a workspace. */
export interface WorkspaceMember {
    /** The package directory relative to the workspace root with the root as ".". */
    readonly directory: string;
    /** The package name. */
    readonly name: string;
    /** The directories of the members it depends on through any dependency group. */
    readonly dependencies: readonly string[];
}

/** A Bun workspace: its root and its member packages, as its lockfile records them. */
export class Workspace {
    /** The absolute directory with the lockfile. */
    readonly root: string;
    /** The member packages, the root included when it is named. */
    readonly members: readonly WorkspaceMember[];
    /** Whether a lockfile pins its dependencies, which a lone package's links elsewhere lack. */
    readonly isLocked: boolean;

    /** Store a workspace's members. */
    private constructor(root: string, members: readonly WorkspaceMember[], isLocked: boolean) {
        this.root = root;
        this.members = members;
        this.isLocked = isLocked;
    }

    /** Read the workspace enclosing a directory: its lockfile's, else a lone package's own. */
    static async read(directory: string, files: FileSystem): Promise<Workspace | undefined> {
        // read the lockfile of the enclosing workspace, else take a lone package as one of its own
        const lockfile = await BunLockfile.read(directory, files);
        if (lockfile === undefined) {
            return await Workspace.#alone(directory, files);
        }

        // read the members the lockfile records
        const named = Object.entries(lockfile.workspaces).flatMap(([path, member]) => {
            const location = path === "" ? "." : path;

            return member.name === undefined ? [] : [{ path: location, name: member.name, member }];
        });

        // link each member to the members its workspace dependencies name
        const directories = new Map(named.map(({ path, name }) => [name, path]));
        const members = named.map(({ path, name, member }) => {
            const specifiers = {
                ...member.optionalDependencies,
                ...member.peerDependencies,
                ...member.devDependencies,
                ...member.dependencies,
            };
            const dependencies = Object.entries(specifiers).flatMap(([dependent, specifier]) => {
                const dependency = directories.get(dependent);

                return specifier.startsWith("workspace:") && dependency !== undefined
                    ? [dependency]
                    : [];
            });

            return { directory: path, name, dependencies };
        });

        return new Workspace(lockfile.directory, members, true);
    }

    /** Read a lone package as its own workspace, as an app checked out by itself is. */
    static async #alone(directory: string, files: FileSystem): Promise<Workspace | undefined> {
        // take a directory with a named package as the root and only member
        const manifest = join(directory, "package.json");
        if (!(await files.exists(manifest))) {
            return undefined;
        }
        const { name } = PackageName.parse(JSON.parse(await files.readTextFile(manifest)));

        return new Workspace(
            resolve(directory),
            [{ directory: ".", name, dependencies: [] }],
            false,
        );
    }

    /** List a member and every member it depends on, directly or through others. */
    dependencies(directory: string): string[] {
        return this.#walk(directory, (member) => member.dependencies);
    }

    /** List the members nested below a directory, from the workspace root. */
    nested(directory: string): string[] {
        const member = relative(this.root, directory);

        return this.members
            .map((each) => each.directory)
            .filter((each) => each !== "." && (member === "" || each.startsWith(`${member}/`)));
    }

    /** List a member's existing changed modules, from the member, leaving out nested members'. */
    async modules(
        directory: string,
        files: readonly string[],
        system: FileSystem,
    ): Promise<string[]> {
        // take the modules below the member and outside the members nested in it
        const member = relative(this.root, directory);
        const nested = this.nested(directory);
        const below = files.filter(
            (file) =>
                (member === "" || file.startsWith(`${member}/`)) &&
                !nested.some((each) => file.startsWith(`${each}/`)) &&
                MODULE_EXTENSIONS.some((extension) => file.endsWith(extension)),
        );

        // keep the existing ones, leaving out deleted modules
        const modules: string[] = [];
        for (const file of below) {
            if (await system.exists(join(this.root, file))) {
                modules.push(relative(member, file));
            }
        }

        return modules;
    }

    /** List the absolute path of each member's TypeScript export module. */
    async exports(system: FileSystem): Promise<string[]> {
        const listed = await Promise.all(
            this.members.map(async (member) => {
                // read the member's manifest, refusing a member without one
                const directory = join(this.root, member.directory);
                const path = join(directory, "package.json");
                if (!(await system.exists(path))) {
                    throw new TypeError(`member '${member.name}' is invalid: missing package.json`);
                }
                const manifest = PackageExports.parse(JSON.parse(await system.readTextFile(path)));

                // take each module export, past patterns and type declarations
                return Object.entries(manifest.exports ?? {}).flatMap(([subpath, target]) =>
                    typeof target === "string" &&
                    !subpath.includes("*") &&
                    /(?<!\.d)\.tsx?$/u.test(target)
                        ? [join(directory, target)]
                        : [],
                );
            }),
        );

        return listed.flat();
    }

    /** Walk the members one leads to along an edge, the member included. */
    #walk(directory: string, next: (member: WorkspaceMember) => readonly string[]): string[] {
        // walk depth first from the member and visit each member once
        const members = new Map(this.members.map((member) => [member.directory, member]));
        const visited = new Set<string>();
        const pending = [directory];
        for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
            const member = members.get(current);
            if (member === undefined || visited.has(current)) {
                continue;
            }
            visited.add(current);
            pending.push(...next(member));
        }

        return [...visited];
    }
}

/** Find the nearest directory with a Bun lockfile, the directory itself without one. */
export async function locateWorkspace(directory: string, files: FileSystem): Promise<string> {
    return (await BunLockfile.locate(directory, files)) ?? resolve(directory);
}
