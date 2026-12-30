import { readPackageJson } from "@destack/build/local";
import { relative } from "node:path";
import type { PackageJson } from "@destack/package";
import { PackageName } from "@destack/package";
import { Claim, PackageDirectory } from "@destack/object";
import { account } from "@destack/account/object";
import type { UniverseOrigin } from "@destack/account/address";
import { repository } from "@destack/registry/object";
import { GitAuthor } from "@destack/git";
import type { Commit, Identifier } from "@destack/schema";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import type registryPackage from "@destack/registry/package";
import { CliError } from "../error/index.ts";
import type { CommandContext } from "../command/context.ts";
import type { WorkingTreeSource } from "@destack/machine/checkout";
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

    /** Read the person's sandbox space on this computer, refusing one not provisioned. */
    static async sandbox(context: CommandContext): Promise<Identifier<"space">> {
        // ask this computer's machine for the person's sandbox
        const device = await context.device();

        return await device.space((await context.signedIn()).row.id, "sandbox");
    }

    /** Open the checkout of a package directory, registering it once, in a fork when asked. */
    static async open(
        directory: string,
        isFork: boolean,
        context: CommandContext,
    ): Promise<LocalCheckout> {
        // refuse a directory without an app
        await context.requirePackage(directory);

        // find the checkout of the directory, registering its working tree when none has it
        const client = await context.device();
        const canonical = await context.environment.files.realPath(directory);
        const machineId = (await client.loopback.read()).machine;
        const register = (source: WorkingTreeSource) =>
            client.machine().checkout.create({
                machineId,
                directory: canonical,
                source,
            });
        const registered = await register({ kind: "existing" });

        // read the package, and the repository of the universe's remote while the universe has it, else the package's or the fork's
        const packageJson = await readPackageJson(canonical, await context.engine());
        const session = await context.session();
        const universe = await session.credential.issuer.universe();
        const personal = await session.personal(session.credential.userId);
        const author = GitAuthor.of(personal);
        const { handle } = personal;
        const forked = `@${handle}/${PackageName.split(packageJson.package.name).local}`;
        const remembered = LocalCheckout.#repository(registered.remote, universe);
        const isRemembered =
            remembered !== undefined && (await LocalCheckout.#isHosted(remembered, context));
        const name = isRemembered ? remembered : isFork ? forked : packageJson.package.name;
        const { client: registry, home, account: holder } = await context.registry(name);
        const local = PackageName.split(name).local;
        const [listed] = await registry.repository.findMany({
            scope: home,
            where: { account: holder, name: local },
            limit: 1,
        });

        // create the repository where it is missing, and point the working tree's remote at its address
        const found =
            listed ??
            (await registry.repository.create({
                spaceId: home,
                account: holder,
                name: local,
                visibility: packageJson.publishConfig?.access === "public" ? "public" : "private",
                hosting: "platform",
            }));
        const remote = await LocalCheckout.address(registry, home, found.id, name);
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

    /** Read the address of a repository, refusing one whose name another repository has. */
    static async address(
        registry: ObjectClient<ObjectsOf<typeof registryPackage>>,
        spaceId: Identifier<"space">,
        id: string,
        name: string,
    ): Promise<string> {
        const address = await registry.repository.address({ spaceId, id });
        if (address === null) {
            throw CliError.of(
                "COMMAND_BLOCKED",
                `cannot check out '${name}': another repository has the name`,
            );
        }

        return address;
    }

    /** Push the working tree as it is, or HEAD with no uncommitted changes, to the reference. */
    async push(context: CommandContext, of: "tree" | "head"): Promise<Commit> {
        // lease the repository to write as the person, and push with the lease
        const client = await context.device();
        const { client: registry, home } = await context.registry(this.name);
        const lease = await registry.repository.push({ spaceId: home, id: this.repository });
        const pushed = await client.machine().checkout.push({
            machineId: this.machine,
            id: this.id,
            lease,
            of,
            author: this.author,
        });

        return pushed.commit;
    }

    /** Read the repository a universe's remote points at, as `@handle/name`, absent elsewhere. */
    static #repository(remote: string | null, universe: UniverseOrigin): string | undefined {
        // take a repository below the universe's origin or its home pages origin
        const origin = remote === null ? null : URL.parse(remote);
        const isUniverse =
            origin !== null &&
            (origin.origin === universe.origin || origin.origin === universe.pages);

        return isUniverse ? REPOSITORY_PATH.exec(origin.pathname)?.[1] : undefined;
    }

    /** Report whether the universe hosts a repository: its account holds the handle and has it. */
    static async #isHosted(name: string, context: CommandContext): Promise<boolean> {
        // find the account holding the handle, none after the universe forgot it
        const { handle, local } = PackageName.split(name);
        const claims = (await context.session()).client(accountPackage).claim;
        const owner = await claims.owner(Claim.key(account, "handle", [handle]));
        if (owner === null) {
            return false;
        }

        // find the account's claim on the repository's name
        const claimed = await claims.owner(Claim.key(repository, "name", [owner.objectId, local]));

        return claimed !== null;
    }
}
