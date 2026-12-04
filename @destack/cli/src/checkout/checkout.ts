import { readPackageJson } from "@destack/build/local";
import { relative } from "node:path";
import type { PackageJson } from "@destack/package";
import { PackageName } from "@destack/package";
import { InstallationTarget } from "../catalog/installation.ts";
import { Claim, PackageDirectory } from "@destack/object";
import { account } from "@destack/account/object";
import { GitAuthor } from "@destack/git";
import { type Commit, type Identifier, schema } from "@destack/schema";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
import type { WorkingTreeSource } from "@destack/machine/checkout";
import installationPackage from "@destack/installation/package";
import accountPackage from "@destack/account/package";

/** The path of a repository at the universe's forge: `/@handle/name.git` below its origin. */
const REPOSITORY_PATH = /^\/(@[^/]+\/[^/]+)\.git$/u;

/** A directory's checkout on this computer, which pushes its working tree to its repository. */
export class LocalCheckout {
    /** The checkout registered on this computer's machine. */
    readonly id: Identifier<"checkout">;
    /** The machine administering the checkout. */
    readonly machine: Identifier<"machine">;
    /** The directory's path below the checkout's root, `.` for the root. */
    readonly path: PackageDirectory;
    /** The directory's canonical absolute path on this computer. */
    readonly directory: string;
    /** The root of the checkout's working tree on this computer. */
    readonly root: string;
    /** The package the directory declares. */
    readonly package: PackageJson["package"];
    /** The forge repository the working tree's origin points at. */
    readonly repository: Identifier<"repository">;
    /** The name of the repository, such as `@ada/apps`. */
    readonly name: string;
    /** The author of the commits the checkout's pushes make. */
    readonly author: GitAuthor;

    /** Take a checkout's directory and repository. */
    private constructor(
        fields: Pick<
            LocalCheckout,
            | "id"
            | "machine"
            | "path"
            | "directory"
            | "root"
            | "package"
            | "repository"
            | "name"
            | "author"
        >,
    ) {
        // set the checkout, its directory, its package and its repository
        this.id = fields.id;
        this.machine = fields.machine;
        this.path = fields.path;
        this.directory = fields.directory;
        this.root = fields.root;
        this.package = fields.package;
        this.repository = fields.repository;
        this.name = fields.name;
        this.author = fields.author;
    }

    /** Read this computer's sandbox space, where development runs, refusing one not provisioned. */
    static async sandbox(context: CommandContext): Promise<Identifier<"space">> {
        // read the machine as its account records it
        const computer = await (await context.device()).loopback.computer();
        const accountId = computer.enrollment?.accountId;
        const session = await context.session();
        const machine =
            accountId === undefined
                ? undefined
                : await session
                      .client(accountPackage)
                      .machine.get({ scope: accountId, id: computer.machine.id });

        // refuse a computer without its sandbox
        const sandbox = machine?.sandbox?.id;
        if (sandbox === undefined) {
            throw CliError.of(
                "SPACE_REQUIRED",
                "sandbox of this computer is required: sign in on it to enroll it with its spaces",
            );
        }

        return schema.identifier("space").parse(sandbox);
    }

    /** Open the checkout of a package directory, registering it once, in a fork when asked. */
    static async open(
        directory: string,
        isFork: boolean,
        context: CommandContext,
    ): Promise<LocalCheckout> {
        // find the checkout of the directory, registering its working tree when none has it
        const client = await context.device();
        const canonical = await context.environment.files.realPath(directory);
        const machineId = (await client.loopback.computer()).machine.id;
        const register = (source: WorkingTreeSource) =>
            client.machine().checkout.create({
                machineId,
                directory: canonical,
                source,
            });
        const registered = await register({ kind: "existing" });

        // read the package, and the repository of the universe's remote while the universe has it, else the package's or the fork's
        const packageJson = await readPackageJson(canonical, context.environment.files);
        const session = await context.session();
        const universe = new URL(session.universe);
        const personal = await session.personal(session.credential.userId);
        const author = GitAuthor.of(personal);
        const { handle } = personal;
        const forked = `@${handle}/${PackageName.split(packageJson.package.name).local}`;
        const remembered = LocalCheckout.#repository(registered.remote, universe);
        const isRemembered =
            remembered !== undefined && (await LocalCheckout.#isHosted(remembered, context));
        const name = isRemembered ? remembered : isFork ? forked : packageJson.package.name;
        const { client: registry, home, account: holder } = await context.forge(name);
        const local = PackageName.split(name).local;
        const [listed] = await registry.repository.findMany({
            scope: home,
            where: { account: holder, name: local },
            limit: 1,
        });

        // create the repository where it is missing, and point the working tree's remote of the universe at it
        const found =
            listed ??
            (await registry.repository.create({
                spaceId: home,
                account: holder,
                name: local,
                visibility: packageJson.publishConfig?.access === "public" ? "public" : "private",
                hosting: "platform",
            }));
        const remote = new URL(`/${name}.git`, universe).href;
        const opened =
            registered.remote === remote ? registered : await register({ kind: "connect", remote });
        const below = relative(opened.directory, canonical);

        return new LocalCheckout({
            id: opened.id,
            machine: machineId,
            path: PackageDirectory.of(below),
            directory: canonical,
            root: opened.directory,
            package: packageJson.package,
            repository: found.id,
            name,
            author,
        });
    }

    /** Push the working tree as it is, or HEAD with no uncommitted change, to the reference. */
    async push(context: CommandContext, of: "tree" | "head"): Promise<{ readonly commit: Commit }> {
        // lease the repository to write as the person, and push with the lease
        const client = await context.device();
        const { client: registry, home } = await context.forge(this.name);
        const lease = await registry.repository.push({ spaceId: home, id: this.repository });
        const pushed = await client.machine().checkout.push({
            machineId: this.machine,
            id: this.id,
            lease,
            of,
            author: this.author,
        });

        return { commit: pushed.commit };
    }

    /** Build a pushed commit in the space, again when its last build failed. */
    async build(commit: Commit, context: CommandContext): Promise<Identifier<"build">> {
        // create the build in the space, which answers a live build of the same source
        const space = await context.requireSpace();
        const device = await context.device();
        const stack = await context.package(installationPackage, await device.locate(space));
        const created = await stack.build.create({
            spaceId: space,
            source: { kind: "commit", repository: this.repository, commit, directory: this.path },
        });

        return created.id;
    }

    /** Push the working tree, and describe the installation of its build. */
    async target(context: CommandContext): Promise<InstallationTarget> {
        // push the working tree and build its commit in the space
        const { commit } = await this.push(context, "tree");
        const built = await this.build(commit, context);

        // install that build
        const { id, name } = this.package;

        return new InstallationTarget({
            packageId: id,
            source: { kind: "build", build: built },
            fallback: PackageName.split(name).local,
            output: { package: name, repository: this.name, commit, directory: this.path },
            detail: `${name} from checkout '${this.path}' · updates on each push`,
        });
    }

    /** Read the repository a universe's remote points at, as `@handle/name`, absent elsewhere. */
    static #repository(remote: string | null, universe: URL): string | undefined {
        // take a repository below the universe's origin
        const origin = remote === null ? null : URL.parse(remote);

        return origin?.origin === universe.origin
            ? REPOSITORY_PATH.exec(origin.pathname)?.[1]
            : undefined;
    }

    /** Report whether the universe hosts a repository: its account holds the handle and has it. */
    static async #isHosted(name: string, context: CommandContext): Promise<boolean> {
        // find the account holding the handle, none after the universe forgot it
        const { handle, local } = PackageName.split(name);
        const session = await context.session();
        const owner = await session
            .client(accountPackage)
            .claim.owner(Claim.key(account, "handle", [handle]));
        if (owner === null) {
            return false;
        }

        // find the repository in the account's forge
        const { client: registry, home, account: holder } = await context.registry(name);
        const items = await registry.repository.findMany({
            scope: home,
            where: { account: holder, name: local },
            limit: 1,
        });

        return items.length > 0;
    }
}
