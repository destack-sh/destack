import { type Environment, type HostCapability, type Listener, Pipe } from "@destack/environment";
import { HOME_SPACE } from "@destack/account/object";
import { Command } from "@destack/machine/process";
import { SpaceMount } from "@destack/object";
import { LocalTransport } from "@destack/email/local";
import { present, schema } from "@destack/schema";
import { Manifest } from "@destack/update";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { chromium, type Page } from "playwright";
import { LOOPBACK } from "../deployment/deployment.ts";
import { LocalUniverse } from "./local.ts";

/** The app the person publishes: an object with a server and a page the build renders. */
const HELLO = fileURLToPath(new URL("../../tests/fixture/hello", import.meta.url));

/** What the app's server answers. */
const GREETING = "hello from the server";

/** The name the app is installed by. */
const INSTALLATION = "hello";

/** The paths of the app's views: one the browser renders, and one the build renders. */
const VIEW_PATHS = ["/", "/about/"];

/** What the note of each view shows once the browser runs it. */
const NOTE = "Shown by the browser";

/** The width the note's own style gives it, in pixels. */
const NOTE_WIDTH = 123;

/** How long a view may take to show its note, in milliseconds. */
const VIEW_MILLISECONDS = 30_000;

/** How long one command may run, in milliseconds: two minutes, the toolchain's fetch in it. */
const COMMAND_MILLISECONDS = 120_000;

/** How long a new space may take to serve its installations, in milliseconds. */
const SERVE_MILLISECONDS = 60_000;

/** How often the machine restarts: its installations load in another order each time. */
const RESTARTS = 5;

/** The interval between reads of a new space's installations, in milliseconds. */
const POLL_MILLISECONDS = 500;

/** The path of a toolchain's blob in the feed. */
const BLOB_PATH = /\/targets\/blobs\/([0-9a-f]{64})$/u;

/** The path of a toolchain's pack in the feed. */
const PACK_PATH = /\/targets\/packs\/[0-9a-f]{64}$/u;

/** An installation as 'installations --json' lists it: its name, space, source and conditions. */
const InstallationRow = schema.looseObject({
    name: schema.string(),
    scope: schema.identifier("space"),
    source: schema.looseObject({ kind: schema.string() }),
    generation: schema.number(),
    conditions: schema.looseObject({
        ready: schema
            .looseObject({ status: schema.string(), observedGeneration: schema.number() })
            .exactOptional(),
    }),
});

/** An installation as 'installations --json' lists it. */
type InstallationRow = schema.Infer<typeof InstallationRow>;

/** An error of the machine's search for updates, whose metadata the served feed lacks. */
const UPDATE_LINE =
    /\/metadata\/|destack\.update\.check|"distribution-|object\.type=distribution /u;

/** An error the machine logs. */
const ERROR_LINE = /^\d{2}:\d{2}:\d{2}\.\d{3} ERROR /u;

/** Check a packed distribution as a new person uses it: `local check <archive> <toolchain>`. */
export async function checkLocal(
    environment: Environment<HostCapability>,
    arguments_: readonly string[],
): Promise<void> {
    // take the distribution's archive and its toolchain, then the universe's flags
    const [archive, toolchain, ...flags] = arguments_;
    if (archive === undefined || toolchain === undefined) {
        throw new Error("use local check <archive> <toolchain> [--universe <name>]");
    }
    const universe = await LocalUniverse.of(flags, environment);

    // make a directory that macOS does not index
    const { files } = environment;
    const temporary = await files.makeTemporaryDirectory("destack-person-");
    await using stack = new AsyncDisposableStack();
    stack.defer(() => files.remove(temporary, { recursive: true, force: true }));
    const directory = join(temporary, "person.noindex");
    await files.mkdir(directory);

    // unpack the archive as the install script does
    await Command.run(environment, ["tar", "-xzf", archive, "-C", directory], {
        timeout: COMMAND_MILLISECONDS,
    });

    // serve the toolchain as the feed does
    const feed = await serveToolchain(toolchain, environment);
    stack.defer(() => feed.stop(true));

    // use it, and print the machine's errors if a step fails
    const person = new Person(directory, universe, feed.url, environment);
    stack.defer(() => person.stop());
    try {
        await person.use();
    } catch (error) {
        const errors = await person.errors();
        errors.forEach((line) => universe.print("machine", line));
        throw error;
    }

    // refuse errors no step failed on
    const errors = await person.errors();
    if (errors.length > 0) {
        throw new Error(`the machine logged errors:\n${errors.join("\n")}`);
    }
}

/** A new person on a computer of their own, with an unpacked distribution. */
class Person {
    /** The directory of the unpacked distribution, the person's home and the machine's state. */
    readonly directory: string;
    /** The universe the person signs in to. */
    readonly universe: LocalUniverse;
    /** The feed's URL. */
    readonly feed: URL;
    /** The person's handle, new to the universe at each check. */
    readonly handle: string;
    /** The host's capabilities. */
    readonly #environment: Environment<HostCapability>;

    /** Use a distribution in a directory at a universe. */
    constructor(
        directory: string,
        universe: LocalUniverse,
        feed: URL,
        environment: Environment<HostCapability>,
    ) {
        // take the computer's directory and what it reaches
        this.directory = directory;
        this.universe = universe;
        this.feed = feed;
        this.handle = `person${environment.clock.now().toString(36)}`;
        this.#environment = environment;
    }

    /** The machine's origin. */
    get #machine(): string {
        return `http://${LOOPBACK}:${this.universe.ports.distribution}`;
    }

    /** The person's email address. */
    get email(): string {
        return `${this.handle}@example.test`;
    }

    /** The machine's directory. */
    get #state(): string {
        return join(this.directory, "state");
    }

    /** The app's checkout. */
    get #checkout(): string {
        return join(this.directory, this.handle, "hello");
    }

    /** The variables of the person's commands. */
    get #variables(): Record<string, string> {
        return {
            PATH: present(this.#environment.process.variables["PATH"], "the PATH"),
            HOME: this.directory,
            DESTACK_DIRECTORY: this.#state,
            DESTACK_PORT: String(this.universe.ports.distribution),
            DESTACK_UNIVERSE_ORIGIN: this.universe.home.universe,
            DESTACK_UPDATE_URL: this.feed.href,
        };
    }

    /** Sign in, restart the machine as updates do, then publish an app and use it. */
    async use(): Promise<void> {
        // sign in to a new space
        await this.signIn();
        await this.requireServing();

        // restart the machine
        for (let restart = 0; restart < RESTARTS; restart += 1) {
            await this.stop();
            await this.run(["self", "start"]);
            await this.requireServing();
        }

        // publish an app, call its server and open its views
        await this.publish();
        await this.greet();
        await this.open();
    }

    /** Sign up with a mailed code. */
    async signIn(): Promise<void> {
        // run the command once, as the system checks a new executable at its first start
        await this.run(["--version"]);

        // start the sign-in with a piped terminal
        const { clock, files, process } = this.#environment;
        const { email, handle } = this;
        const mail = LocalTransport.file(this.universe.mail, files);
        const before = (await mail.codes()).filter((code) => code.email === email).length;
        const signUp = ["--handle", handle, "--name", "Person", "--region", "eu"];
        const child = process.spawn([this.#executable, "login", "--email", email, ...signUp], {
            variables: this.#variables,
            stdin: "pipe",
            stdout: "inherit",
            stderr: "inherit",
            signal: clock.timeout(COMMAND_MILLISECONDS),
        });

        // answer it with the code once it arrives
        const code = await mail.code(email, before, clock);
        const writer = child.stdin.getWriter();
        await writer.write(new TextEncoder().encode(`${code}\n`));
        await writer.close();
        const exit = await child.exited;
        if (exit !== 0) {
            throw new Error(`'destack login' exited with status '${exit}'`);
        }
    }

    /** Wait until every installation the distribution ships serves in the new space. */
    async requireServing(): Promise<void> {
        // list them until each one is ready, refusing those that are not in time
        const { clock } = this.#environment;
        const deadline = clock.now() + SERVE_MILLISECONDS;
        let rows = await this.#installations();
        let waiting = rows.filter((row) => !isReady(row));
        while (rows.length === 0 || waiting.length > 0) {
            if (clock.now() >= deadline) {
                const names = waiting.map((row) => row.name).join(", ");
                throw new Error(`installations '${names}' of a new space do not serve`);
            }
            await clock.sleep(POLL_MILLISECONDS);
            rows = await this.#installations();
            waiting = rows.filter((row) => !isReady(row));
        }

        // ask the machine too, as its rows list what served before a restart
        const { scope } = present(rows[0], "the first shipped installation");
        const refusal = await this.universe.refusal(SpaceMount.url(this.#machine, scope));
        if (refusal !== undefined) {
            throw new Error(`the machine does not serve the new space: '${refusal}'`);
        }
    }

    /** List the installations the distribution ships. */
    async #installations(): Promise<readonly InstallationRow[]> {
        const rows: unknown = JSON.parse(await this.run(["installations", "--json"]));

        return schema
            .array(InstallationRow)
            .parse(rows)
            .filter(({ source }) => source.kind === "distribution");
    }

    /** Make an app with a server and a rendered page, check it, build it and publish it. */
    async publish(): Promise<void> {
        // make it from the template, then replace its sources
        const { files } = this.#environment;
        await this.run(["new", `@${this.handle}/hello`, this.#checkout]);
        await files.remove(join(this.#checkout, "src"), { recursive: true });
        await files.copy(join(HELLO, "src"), join(this.#checkout, "src"));
        await this.#describe();

        // check and build it
        await this.run(["fix", "."]);
        await this.run(["check", "."]);
        await this.run(["build", "."]);

        // commit it, as a release takes a commit
        const author = ["-c", "user.name=Person", "-c", `user.email=${this.email}`];
        await this.#git(["add", "--all"]);
        await this.#git([...author, "commit", "--quiet", "--message", "greet"]);
        await this.run(["publish", ".", "--yes"]);
    }

    /** Install the published app, and call its server. */
    async greet(): Promise<void> {
        // install it and wait until it serves
        await this.run([
            "installations",
            "new",
            "--package-id",
            "hello",
            "--name",
            INSTALLATION,
            "--wait",
        ]);

        // make a greeting, and have the server say it
        const created = await this.run(["greetings", "new", "--json"]);
        const { id } = schema.looseObject({ id: schema.string() }).parse(JSON.parse(created));
        const said: unknown = JSON.parse(await this.run(["greeting", id, "say", "--json"]));
        if (said !== GREETING) {
            throw new Error(`the app's server answered ${JSON.stringify(said)}`);
        }
    }

    /** Open the installed app's views in a browser. */
    async open(): Promise<void> {
        // address the app in the person's home, which the universe's machine serves
        const { universe } = this.universe.deployment;
        const origin = universe.installation(
            { name: INSTALLATION, space: HOME_SPACE, handle: this.handle },
            universe.origin,
        );

        // open each view in a page of its own
        await using browser = await chromium.launch();
        for (const path of VIEW_PATHS) {
            const { href } = new URL(path, origin);
            this.universe.print("check", `open ${href}`);
            await using page = await browser.newPage();
            await this.#view(page, href);
        }
    }

    /** Open a view until it shows its note in the note's style, refusing any error of the page. */
    async #view(page: Page, href: string): Promise<void> {
        // collect the page's errors
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(String(error)));
        page.on("console", (message) => {
            if (message.type() === "error") {
                errors.push(`${message.text()} ${message.location().url}`);
            }
        });

        // wait for the note
        const note = page.getByText(NOTE);
        try {
            await page.goto(href, { timeout: VIEW_MILLISECONDS });
            await note.waitFor({ timeout: VIEW_MILLISECONDS });
        } catch (cause) {
            throw new Error(`view '${href}' does not show its note:\n${errors.join("\n")}`, {
                cause,
            });
        }

        // refuse a note without its style, and an error the note does not need
        const box = await note.boundingBox();
        if (box?.width !== NOTE_WIDTH) {
            throw new Error(`view '${href}' shows its note without its style`);
        } else if (errors.length > 0) {
            throw new Error(`view '${href}' logged errors:\n${errors.join("\n")}`);
        }
    }

    /** Read the errors the machine logged, but those of its search for updates. */
    async errors(): Promise<readonly string[]> {
        // read the log, none before the machine's first start
        const { files } = this.#environment;
        const path = join(this.#state, "machine.log");
        const text = (await files.exists(path)) ? await files.readTextFile(path) : "";

        return text.split("\n").filter((line) => ERROR_LINE.test(line) && !UPDATE_LINE.test(line));
    }

    /** Stop the machine. */
    async stop(): Promise<void> {
        await this.run(["self", "stop"]);
    }

    /** Run a command of the distribution in the app's checkout once it exists. */
    async run(words: readonly string[]): Promise<string> {
        // print the command, then run it to its exit
        const { files, process } = this.#environment;
        this.universe.print("check", ["destack", ...words].join(" "));
        const isCheckedOut = await files.exists(this.#checkout);
        const child = process.spawn([this.#executable, ...words], {
            variables: this.#variables,
            workingDirectory: isCheckedOut ? this.#checkout : this.directory,
            stdin: "ignore",
            stdout: "pipe",
            stderr: "pipe",
            signal: this.#environment.clock.timeout(COMMAND_MILLISECONDS),
        });
        const { code, stdout, stderr } = await child.output();
        const decoder = new TextDecoder();

        // refuse a failed command with what it wrote
        const output = decoder.decode(stdout);
        if (code !== 0) {
            const command = ["destack", ...words].join(" ");
            const written = `${output}${decoder.decode(stderr)}`.trim();
            throw new Error(`'${command}' failed: ${written}`);
        }

        return output;
    }

    /** The distribution's command. */
    get #executable(): string {
        return join(this.directory, "bin/destack");
    }

    /** Run git in the app's checkout. */
    async #git(words: readonly string[]): Promise<void> {
        await Command.run(this.#environment, ["git", "-C", this.#checkout, ...words], {
            variables: this.#variables,
            timeout: COMMAND_MILLISECONDS,
        });
    }

    /** Take the fixture's exports and description into the app's package file. */
    async #describe(): Promise<void> {
        // read both package files, then write the app's with the fixture's fields
        const { files } = this.#environment;
        const read = async (path: string) =>
            schema.looseObject({}).parse(JSON.parse(await files.readTextFile(path)));
        const file = join(this.#checkout, "package.json");
        const { description, exports } = await read(join(HELLO, "package.json"));
        const made = await read(file);
        await files.writeTextFile(file, JSON.stringify({ ...made, description, exports }));

        // describe it in the README too, which starts with the description
        const readme = join(this.#checkout, "README.md");
        const text = await files.readTextFile(readme);
        await files.writeTextFile(
            readme,
            text.replace(String(made["description"]), String(description)),
        );
    }
}

/** Report whether an installation was ready at its last change. */
function isReady({ generation, conditions: { ready } }: InstallationRow): boolean {
    return ready?.status === "true" && ready.observedGeneration === generation;
}

/** Serve a toolchain as the feed does: its pack, and each file as a gzipped blob at its digest. */
async function serveToolchain(
    directory: string,
    environment: Environment<HostCapability>,
): Promise<Listener> {
    // find each file by its digest
    const { compression, files, server } = environment;
    const manifest = await Manifest.read(directory, environment);
    const paths = new Map<string, string>(manifest.files.map((file) => [file.digest, file.path]));

    // answer the pack or a blob, and none of the feed's other files
    return server.http({
        hostname: LOOPBACK,
        port: 0,
        fetch: async (request) => {
            // compress the pack
            const { pathname } = new URL(request.url);
            if (PACK_PATH.test(pathname)) {
                const pack = manifest.pack(directory, files);

                return new Response(Pipe.through(pack, compression.compress("gzip")));
            }

            // find the file by its digest
            const [, digest] = BLOB_PATH.exec(pathname) ?? [];
            const path = digest === undefined ? undefined : paths.get(digest);

            // answer none for a path the toolchain lacks
            if (path === undefined) {
                return new Response(null, { status: 404 });
            }

            // compress its bytes
            const bytes = await files.readFile(join(directory, path));

            return new Response(
                Pipe.through(new Blob([bytes]).stream(), compression.compress("gzip")),
            );
        },
    });
}
