import { Account } from "@destack/account/object";
import accountPackage from "@destack/account/package";
import { Installation, installation } from "@destack/installation/object";
import { argument, t } from "@destack/locale";
import { type ConditionOf, EVERY_SCOPE, ObjectAppearance } from "@destack/object";
import type { ObjectClient, ObjectsOf } from "@destack/object/client";
import { PACKAGE_ROLES, PackageId, PackageRole } from "@destack/package";
import registryPackage from "@destack/registry/package";
import type { Package, packageObject } from "@destack/registry/object";
import { type Identifier, schema } from "@destack/schema";
import type { CommandBody } from "../command/command.ts";
import type { CommandContext } from "../command/context.ts";
import { CommandFailure, SentenceError } from "../command/failure.ts";
import { CliError } from "../error/index.ts";
import { Cell } from "../terminal/cell.ts";
import { GAP, INDENT, MARGIN, type Terminal } from "../terminal/index.ts";
import { type DiscoveryType, failureOf, runMethod, YES_OPTION } from "./type.ts";

/** The refusal of a name that no app has. */
const MISSING = t`Could not find the app “${argument("name")}”`;

/** The refusal of a name that several apps have. */
const AMBIGUOUS = t`Several apps are called “${argument("name")}”. Use one of these instead.`;

/** The sentence after an app is added. */
const ADDED = t`“${argument("title")}” added to ${argument("space")}`;

/** The sentence for an app the space has. */
const PRESENT = t`“${argument("title")}” is already in ${argument("space")}`;

/** The sentence after an app is removed. */
const REMOVED = t`“${argument("title")}” removed from ${argument("space")}`;

/** The sentence after a person keeps an app. */
const KEPT = t`“${argument("title")}” stays in ${argument("space")}`;

/** The line below a page of apps, with how many more there are. */
const LEFT = t`${argument("count")} more, find one with “destack install <name>”`;

/** A full name of an app, such as `@destack/tasks`: its account's handle and its name. */
const ADDRESS = /^@([^/]+)\/(.+)$/u;

/** The most apps one read lists, a page of a terminal. */
const PAGE = 20;

/** A package a person may add, with its full name. */
interface PackageEntry {
    /** The package. */
    readonly package: Package;
    /** The full name, such as `@destack/tasks`. */
    readonly address: string;
}

/** What selects packages. */
type PackageCondition = ConditionOf<typeof packageObject, typeof packageObject>;

/** Selects the packages a space installs: apps, and bridges to other services. */
const INSTALLABLE = {
    role: { in: PACKAGE_ROLES.filter((role) => PackageRole.isInstallable(role)) },
} as const satisfies PackageCondition;

/** Selects apps alone, as a list offers them. */
const APPS = { role: "app" } as const satisfies PackageCondition;

/** Where packages are read: the registry's client, and the scope. */
interface PackageSource {
    /** The registry's client. */
    readonly client: ObjectClient<ObjectsOf<typeof registryPackage>>;
    /** The scope to read in. */
    readonly scope: string;
    /** The accounts publishing them. */
    readonly by: PackageCondition;
}

/** The apps a person may add to their space: those published to everybody, and their own. */
export class PackageCatalog {
    /** The command's context. */
    readonly #context: CommandContext;
    /** The packages others published to everybody. */
    readonly #published: PackageSource;
    /** The packages of the person's own account. */
    readonly #own: PackageSource;

    /** Take the packages to read. */
    constructor(published: PackageSource, own: PackageSource, context: CommandContext) {
        this.#published = published;
        this.#own = own;
        this.#context = context;
    }

    /** Open the universe's packages, and those of the person's own account. */
    static async open(context: CommandContext): Promise<PackageCatalog> {
        // read the person's own account
        const session = await context.session();
        const personal = await session.personal(session.credential.userId);
        const home = Account.home(personal.id);
        const own = await context.registryAt(home);
        const by = { account: { id: personal.id } };

        return new PackageCatalog(
            { client: session.client(registryPackage), scope: EVERY_SCOPE, by: { NOT: by } },
            { client: own, scope: home, by },
            context,
        );
    }

    /** Find an app or a bridge by its name or its full name, refusing one that several have. */
    async find(name: string): Promise<PackageEntry | undefined> {
        // match the full name, else the short one
        const [, handle, short] = ADDRESS.exec(name) ?? [];
        const publisher = handle === undefined ? undefined : await this.#publisher(handle);
        if (handle !== undefined && publisher === undefined) {
            return undefined;
        }
        const found = await this.#read({
            name: short ?? name,
            ...(publisher === undefined ? {} : { account: { id: publisher } }),
        });

        // refuse a name of several
        const { terminal } = this.#context;
        if (found.length > 1) {
            const names = found.map((app) => app.address).join(", ");
            const error = CliError.of("USAGE_INVALID", `app '${name}' is invalid: use '${names}'`);
            const sentence = { ...AMBIGUOUS, values: { name } };
            throw terminal.isTerminal
                ? new SentenceError(sentence, undefined, error, names)
                : error;
        }

        return found[0];
    }

    /** Search the apps and bridges by a text. */
    async search(text: string): Promise<readonly PackageEntry[]> {
        return await this.#read({ SEARCH: text });
    }

    /** List the names of apps and bridges that start with a text. */
    async names(start: string): Promise<readonly string[]> {
        return (await this.#read({ name: { startsWith: start } })).map((app) => app.package.name);
    }

    /** List the person's own apps and some by identifier, then others, with how many are left. */
    async list(
        added: readonly PackageId[],
    ): Promise<{ readonly apps: readonly PackageEntry[]; readonly left: number }> {
        // read the person's own, and those of the identifiers
        const [own, present] = await Promise.all([
            this.#rows(this.#own, APPS),
            this.#rows(this.#published, { ...APPS, id: { in: added } }, added.length),
        ]);
        const first = [...new Map([...own, ...present].map((each) => [each.id, each])).values()];

        // read a page of the others, and count what both leave out
        const where = { ...APPS, id: { notIn: first.map((each) => each.id) } };
        const others = await this.#rows(this.#published, where);
        const counts = await Promise.all([
            this.#count(this.#own, where),
            this.#count(this.#published, where),
        ]);

        return {
            apps: [...(await this.#addressed(first)), ...(await this.#addressed(others))],
            left: counts[0] + counts[1] - others.length,
        };
    }

    /** Find the command that adds the app a word means, such as "task" or "calendars". */
    async suggestion(word: string): Promise<string | undefined> {
        // take the word itself, else its plural or its singular
        const words = [word, `${word}s`, word.replace(/s$/u, "")];
        const found = await this.#read({ name: { in: words } });
        const [nearest] = found.toSorted(
            (one, other) => words.indexOf(one.package.name) - words.indexOf(other.package.name),
        );

        return nearest === undefined ? undefined : `destack install ${nearest.package.name}`;
    }

    /** Read a page of the apps and bridges a condition selects, the person's own first. */
    async #read(where: PackageCondition): Promise<PackageEntry[]> {
        const read = await Promise.all([
            this.#rows(this.#own, { AND: [INSTALLABLE, where] }),
            this.#rows(this.#published, { AND: [INSTALLABLE, where] }),
        ]);
        const packages = new Map(read.flat().map((each) => [each.id, each]));

        return await this.#addressed([...packages.values()].slice(0, PAGE));
    }

    /** Read the apps a condition selects among packages, by name and up to a limit. */
    async #rows(
        { client, scope, by }: PackageSource,
        where: PackageCondition,
        limit: number = PAGE,
    ): Promise<readonly Package[]> {
        return limit === 0
            ? []
            : await client.package.findMany({
                  where: { AND: [where, by] },
                  orderBy: { name: "asc" },
                  limit,
                  scope,
              });
    }

    /** Count the apps a condition selects among packages. */
    async #count({ client, scope, by }: PackageSource, where: PackageCondition): Promise<number> {
        const [counted] = await client.package.aggregate({
            where: { AND: [where, by] },
            scope,
            values: { count: { function: "count" } },
        });

        return schema.number().parse(counted?.values.count ?? 0);
    }

    /** Find the account of a handle. */
    async #publisher(handle: string): Promise<Identifier<"account"> | undefined> {
        const accounts = (await this.#context.session()).client(accountPackage);

        return (await accounts.account.findFirst({ where: { handle }, scope: EVERY_SCOPE }))?.id;
    }

    /** Address packages by the publishers the person can see. */
    async #addressed(packages: readonly Package[]): Promise<PackageEntry[]> {
        // read the publishers
        const accounts = (await this.#context.session()).client(accountPackage);
        const publishers = await accounts.account.findMany({
            where: { id: { in: [...new Set(packages.map((each) => each.account.id))] } },
            scope: EVERY_SCOPE,
        });
        const handles = new Map(publishers.map((each) => [each.id, each.handle]));

        // write each full name
        return packages.flatMap((each) => {
            const handle = handles.get(each.account.id);

            return handle === undefined
                ? []
                : [{ package: each, address: `@${handle}/${each.name}` }];
        });
    }

    /** Read how far the space trusts an app, by who publishes it. */
    async trust(app: PackageEntry): Promise<Installation["trust"]> {
        // read the accounts the universe vouches for, and the space's own
        const accounts = (await this.#context.session()).client(accountPackage);
        const [accredited, owner] = await Promise.all([
            accounts.accreditation.findMany({}),
            this.#context.account(),
        ]);
        const trusted = new Set(accredited.map((each) => each.account.id));

        return Installation.trust(app.package.account.id, owner, trusted);
    }
}

/** Open the space's installations. */
async function installations(context: CommandContext): Promise<DiscoveryType> {
    // require the space to serve them
    const entry = (await context.discovery()).noun(installation.typeReference);
    if (entry === undefined) {
        throw CliError.of("NOUN_NOT_FOUND", "noun 'installation' not found");
    }

    return await entry.open(context);
}

/** Read the command that lists an app's main objects, absent for one without any. */
async function stepOf(app: string, context: CommandContext): Promise<string | undefined> {
    // find the app's main type
    const discovery = await context.discovery();
    const main = discovery.main(app);

    return main === undefined ? undefined : `destack ${discovery.word(main, main.plural)}`;
}

/** Draw apps for a person, those of the space with a mark. */
function draw(
    apps: readonly PackageEntry[],
    added: ReadonlySet<string>,
    terminal: Terminal,
): string {
    // title each, with its objects
    const { localization } = terminal;
    const rows = apps.map(({ package: { id, title, description }, address }) => ({
        title: title === null ? address : localization.render(title),
        objects: description === null ? "" : localization.render(description).replace(/\.$/u, ""),
        isAdded: added.has(id),
    }));
    const width = Math.max(0, ...rows.map((row) => Cell.width(row.title)));
    const room = (terminal.columns ?? 0) - INDENT.length - width - GAP.length;

    // write the title before the objects
    const lines = rows.map(({ title, objects, isAdded }) => {
        // mark an app of the space, and fit its objects
        const start = isAdded ? `${MARGIN}${terminal.mark("done")}${MARGIN}` : INDENT;
        const text = Cell.fit(Cell.plain(objects), Math.max(room, 1)).trimEnd();
        const padding = " ".repeat(width - Cell.width(title));
        const detail = text === "" ? "" : `${padding}${GAP}${terminal.style("dim", text)}`;

        return `${start}${terminal.style("bold", title)}${detail}`;
    });

    return lines.join("\n");
}

/** Add an app to the space, or list the apps to add. */
export const installCommand: CommandBody = {
    arguments: [
        {
            name: "app",
            default: "",
            complete: async (context, start) =>
                await (await PackageCatalog.open(context)).names(start),
        },
    ],
    isJson: true,
    async run({ arguments: { app: name = "" }, rest, isJson }, context) {
        // read the apps, and the space's own
        const catalog = await PackageCatalog.open(context);
        const noun = await installations(context);

        // find the packages the space has
        const { terminal } = context;
        const remote = await noun.client(context);
        const rows = await remote.list(installation, {});
        const added = new Set(
            rows.map((row) => schema.looseObject({ packageId: PackageId }).parse(row).packageId),
        );

        // find the app of a name, else search for it
        const isPerson = terminal.isTerminal && !isJson;
        const app = name === "" ? undefined : await catalog.find(name);
        const found =
            name === "" || app !== undefined || !isPerson ? [] : await catalog.search(name);
        const step = () => stepOf(app?.package.name ?? name, context);
        const space = await context.spaceAddress(await context.requireSpace());

        // list the apps to add
        if (name === "") {
            const { apps, left } = await catalog.list([...added]);

            // print them for a program
            if (isJson) {
                const listed = apps.map(({ package: { id, title, description }, address }) => ({
                    name: address,
                    title: title === null ? address : terminal.localization.render(title),
                    description:
                        description === null ? "" : terminal.localization.render(description),
                    isAdded: added.has(id),
                }));
                await terminal.print(JSON.stringify(listed));
            }
            // print their names without a terminal
            else if (!isPerson) {
                await terminal.print(apps.map((each) => each.address).join("\n"));
            }
            // show a person their titles and objects
            else {
                await terminal.print(draw(apps, added, terminal));
                const more = terminal.localization.render(LEFT, { count: String(left) });
                await (left === 0
                    ? undefined
                    : terminal.print(`\n${INDENT}${terminal.style("dim", more)}`));
            }
        }
        // list what a word finds
        else if (app === undefined && found.length > 0) {
            await terminal.print(draw(found, added, terminal));
            const [only, ...others] = found;
            await (only === undefined || others.length > 0
                ? undefined
                : terminal.print(terminal.next(`destack install ${only.package.name}`)));
        }
        // refuse a word that finds none
        else if (app === undefined) {
            const error = CliError.of("PACKAGE_NOT_FOUND", `app '${name}' not found`);
            const sentence = { ...MISSING, values: { name } };
            throw terminal.isTerminal
                ? new SentenceError(
                      sentence,
                      "destack install",
                      error,
                      "You cannot add an app by this name.",
                  )
                : error;
        }
        // tell a person that the space has it
        else if (isPerson && added.has(app.package.id)) {
            const title = terminal.localization.render(app.package.title ?? app.address);
            const present = { ...PRESENT, values: { title, space } };
            await terminal.print(terminal.line("waiting", present));
            const next = await step();
            await (next === undefined ? undefined : terminal.print(terminal.next(next)));
        }
        // add it, and tell the space it is in
        else {
            const title = terminal.localization.render(app.package.title ?? app.address);
            const input = {
                "package-id": app.package.id,
                name: app.package.name,
                trust: await catalog.trust(app),
                wait: true,
            };
            const call = { arguments: {}, options: input, rest, isJson };
            await runMethod(noun, "create", undefined, call, context, {
                title,
                message: { ...ADDED, values: { title, space } },
                next: step,
            });
        }
    },
};

/** Remove an app from the space, which keeps its data. */
export const uninstallCommand: CommandBody = {
    arguments: [{ name: "app", list: "destack installations" }],
    options: YES_OPTION,
    isJson: true,
    async run({ arguments: { app = "" }, options, rest, isJson }, context) {
        // find it
        const { terminal } = context;
        const noun = await installations(context);
        const { row } = await noun.find(app, context).catch((error: unknown) => {
            const isMissing = new CommandFailure(error).code === "NOT_FOUND";
            const sentence = { ...MISSING, values: { name: app } };
            throw isMissing && terminal.isTerminal
                ? new SentenceError(
                      sentence,
                      "destack installations",
                      error,
                      "This space does not have it.",
                  )
                : error;
        });

        // refuse the space's Home before asking
        const call = { arguments: {}, options: { ...options, wait: true }, rest, isJson };
        const title = ObjectAppearance.title(noun.type, row, terminal.localization);
        const values = { title, space: await context.spaceAddress(await context.requireSpace()) };
        try {
            Installation.requireUninstallable(
                schema.looseObject({ name: schema.string() }).parse(row),
            );

            // ask with what stays, then remove it and wait until it is gone
            await runMethod(noun, "delete", app, call, context, {
                title,
                message: { ...REMOVED, values },
                kept: { ...KEPT, values },
            });
        } catch (error) {
            // tell a person which app stays, and a program its failure alone
            const isPlain = !CliError.is(error) && !(error instanceof SentenceError);
            throw terminal.isTerminal && isPlain
                ? await failureOf(noun, "delete", app, error, context)
                : error;
        }
    },
};
