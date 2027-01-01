import { argument, t } from "@destack/locale";
import { currentLogin, currentSpace, type Login } from "@destack/account/native";
import { Account, DisplayName, NAME_LENGTH, type Region, space } from "@destack/account/object";
import type { SignUp } from "@destack/account/authentication";
import type { schema } from "@destack/schema";

import { type ComputerDevice, type SignInMethod } from "@destack/machine/device";
import { MachineError } from "@destack/machine/error";
import { CommandOption, type CommandCall, type CommandBody } from "../command/command.ts";
import type { Environment } from "@destack/environment";
import { Prompt } from "../terminal/index.ts";
import type { CommandContext } from "../command/context.ts";
import { SentenceError } from "../command/failure.ts";
import { CliError } from "../error/index.ts";
import { SignInScreen } from "./screen.ts";
import { ObjectWatch } from "../catalog/status.ts";
import type { Terminal } from "../terminal/index.ts";

/** The environment variables a script answers sign-in with, by option. */
const ENVIRONMENT = {
    email: "DESTACK_EMAIL",
    handle: "DESTACK_HANDLE",
    region: "DESTACK_REGION",
    name: "DESTACK_NAME",
} as const;

/** The environment values a sign-in's answers default to: its variables, time zone and locale. */
export type SignInPromptEnvironment = Pick<
    Environment<"process">,
    "process" | "timeZone" | "locale"
>;

/** The terminal a sign-in asks on. */
interface SignInTerminal extends Pick<Terminal, "isInteractive"> {
    /** The prompt that asks. */
    readonly prompt: Pick<Prompt, "ask" | "choose">;
}

/** The refusal of a sign-in. */
const DENIED = t`Could not sign in`;

/** The questions a sign-in asks: the email, the mailed code and a new person's sign-up. */
export class SignInPrompt {
    /** The command line's options. */
    readonly #options: CommandCall["options"];
    /** The lines a person types or a script pipes. */
    readonly #prompt: SignInTerminal["prompt"];
    /** Whether a person answers with keys. */
    readonly #isInteractive: boolean;
    /** The environment whose variables, time zone and locale the answers default to. */
    readonly #environment: SignInPromptEnvironment;

    /** Answer from a command line's options, else ask through a prompt, in an environment. */
    constructor(
        options: CommandCall["options"],
        { prompt, isInteractive }: SignInTerminal,
        environment: SignInPromptEnvironment,
    ) {
        // set the options, the prompt and the environment
        this.#options = options;
        this.#prompt = prompt;
        this.#isInteractive = isInteractive;
        this.#environment = environment;
    }

    /** Report whether the person signs in with a mailed code: an email given. */
    isEmail(): boolean {
        return this.#given("email") !== undefined;
    }

    /** Read the email address. */
    async email(): Promise<string> {
        return this.#given("email") ?? (await this.#prompt.ask("Email"));
    }

    /** Read a new person's sign-up from their handle, nothing for a person signing in. */
    async signUp(
        regions: () => Promise<readonly Pick<Region, "code" | "name">[]>,
    ): Promise<schema.Input<typeof SignUp> | undefined> {
        // sign a person in without a handle
        const handle = this.#given("handle");
        if (handle === undefined) {
            return undefined;
        }

        // ask for the region among the universe's, refusing another
        const offered = await regions();
        const listed = offered.map((region) => `${region.code} (${region.name})`).join(", ");
        const regionId = this.#given("region") ?? (await this.#region(offered, listed));
        if (!offered.some((region) => region.code === regionId)) {
            throw CliError.of(
                "USAGE_INVALID",
                `region '${regionId}' is invalid: choose one of '${listed}'`,
            );
        }

        // ask for the name, refusing one no account takes
        const name = this.#given("name") ?? (await this.#prompt.ask("Name"));
        if (!DisplayName.safeParse(name).success) {
            throw CliError.of(
                "USAGE_INVALID",
                `name is invalid: has ${name.length} characters, not 1 to ${NAME_LENGTH}`,
            );
        }

        // take the time zone and locale this terminal runs in
        const { timeZone, locale } = this.#environment;

        return { name, handle, regionId, timeZone, locale };
    }

    /** Take the only region, else ask for one, by its code where no person answers with keys. */
    async #region(
        regions: readonly Pick<Region, "code" | "name">[],
        listed: string,
    ): Promise<string> {
        // take the only one
        const [only, ...others] = regions;
        if (only !== undefined && others.length === 0) {
            return only.code;
        }

        // offer each by its name and code
        const choices = regions.map(({ code, name }) => ({
            value: code,
            title: name,
            detail: code,
        }));

        return this.#isInteractive
            ? await this.#prompt.choose({ title: "Region", choices })
            : await this.#prompt.ask(`Region: ${listed}`);
    }

    /** Read the mailed code. */
    code(): Promise<string> {
        return this.#prompt.ask("Code");
    }

    /** Read an option's value, else its environment variable, absent for neither. */
    #given(option: keyof typeof ENVIRONMENT): string | undefined {
        const variable = this.#environment.process.variables[ENVIRONMENT[option]];

        return CommandOption.string(this.#options[option], option) ?? variable;
    }
}

/** Sign a person in with a device code, through the browser, or with a mailed code. */
export const loginCommand: CommandBody = {
    isJson: true,
    options: {
        browser: { type: "boolean", description: "Use the browser" },
        email: {
            type: "string",
            example: "you@example.com",
        },
        handle: {
            type: "string",
            example: "florian",
        },
        region: {
            type: "string",
            example: "eu",
        },
        name: {
            type: "string",
            example: "Florian",
        },
    },
    async run({ options, isJson: json }, context) {
        // read who the terminal acts as, then sign in and enroll this machine
        const client = await context.device();
        const acting = await client.login();
        const isHomeless = (await client.setting(currentSpace)) === null;
        const { environment, terminal } = context;
        const prompt = new SignInPrompt(options, terminal, environment);
        const method = await signInMethod(client, options, prompt);
        await using screen = SignInScreen.isShown(context, json)
            ? new SignInScreen(context, acting === undefined || isHomeless)
            : undefined;
        const signingIn =
            screen === undefined
                ? signPersonIn(client, method, prompt, context)
                : screen.signIn(client, method);
        const login = await signingIn.catch((error: unknown) => {
            // tell a person where a refusal leaves them
            throw terminal.isTerminal && MachineError.is(error, "SIGN_IN_DENIED")
                ? new SentenceError(DENIED, "destack login", error)
                : error;
        });

        // act as the person signed in
        await client.set(currentLogin, login.id);

        // switch to the person's home, unless the same person acted in a space before
        const isSamePerson = acting?.subject.id === login.subject.id;
        let switched: string | undefined;
        if (!isSamePerson || isHomeless) {
            // open the home as the person
            const open = async (isQuiet: boolean) => {
                // act in the home
                const session = await client.session(login.id);
                const account = (await session.personal(session.credential.userId)).id;
                const home = Account.home(account);
                await client.set(currentSpace, home);

                // wait until the home serves its installations
                const spaces = await context.replica({ scope: account }, { type: space });
                await new ObjectWatch(space, spaces, home, context).settle(false, isQuiet);

                return (await client.locate(home)).address;
            };
            switched = await (screen === undefined ? open(json) : screen.open(() => open(true)));
        }

        // welcome the person on the screen
        if (screen !== undefined) {
            await screen.welcome(login.name);

            return;
        }

        // tell a program what changed
        const lines = [
            terminal.line(
                "done",
                { ...t`Signed in as “${argument("name")}”`, values: { name: login.name } },
                switched,
            ),
        ];
        await context.terminal.print(
            json ? JSON.stringify({ login, space: switched ?? null }) : lines.join("\n"),
        );
    },
};

/** Sign the person out of this machine. */
export const logoutCommand: CommandBody = {
    isJson: true,
    async run({ isJson: json }, context) {
        // sign out the person the terminal acts as, one whose login ended too
        const device = await context.device();
        const row = (await device.person()) ?? (await context.signedIn()).row;
        await device.signOut(row);
        await context.terminal.print(
            json
                ? JSON.stringify({ id: row.id })
                : context.terminal.line("done", {
                      ...t`“${argument("name")}” signed out`,
                      values: { name: row.name },
                  }),
        );
    },
};

/** Show the person signed in on this machine and the space the terminal acts in. */
export const whoamiCommand: CommandBody = {
    isJson: true,
    async run({ isJson: json }, context) {
        // read the person and the address of the space
        const { row } = await context.signedIn();
        const acting = await context.space();
        const address = acting === undefined ? null : await context.spaceAddress(acting);
        await context.terminal.print(
            json
                ? JSON.stringify({ ...row, space: address })
                : render(row, address, context.terminal),
        );
    },
};

/** Sign a person in through the machine, printing a line for each step. */
async function signPersonIn(
    client: ComputerDevice,
    method: SignInMethod,
    prompt: SignInPrompt,
    { environment, terminal }: CommandContext,
): Promise<Login["row"]> {
    // show each step the machine writes until it signs the person in
    return client.signIn(method, async (state, answer) => {
        // open the page in the browser
        if (state.kind === "open") {
            await terminal.printDiagnostic(
                terminal.line("running", "Opening your browser", state.url),
            );
            await environment.opener.openUrl(state.url);
        }
        // show the code to enter at the page
        else if (state.kind === "enter") {
            await terminal.printDiagnostic(
                terminal.line("running", `Enter ${state.userCode} at ${state.url}`),
            );
        }
        // refuse the only code a program gives
        else if (state.kind === "waiting" && state.refusal !== undefined) {
            throw MachineError.of(
                "SIGN_IN_DENIED",
                `sign-in '${state.email}' is forbidden: code is '${state.refusal}'`,
            );
        }
        // ask for the mailed code
        else if (state.kind === "waiting") {
            await terminal.printDiagnostic(
                terminal.line("done", `We sent a code to ${state.email}`),
            );
            await answer(await prompt.code());
        }
    });
}

/** Read how a person signs in: the browser, a mailed code with any sign-up, or a device code. */
async function signInMethod(
    client: ComputerDevice,
    options: CommandCall["options"],
    prompt: SignInPrompt,
): Promise<SignInMethod> {
    // sign in through the browser
    if (options["browser"] === true) {
        return { kind: "browser" };
    }
    // sign in with a mailed code, or sign a new person up with their handle
    else if (prompt.isEmail()) {
        const email = await prompt.email();
        const signUp = await prompt.signUp(() => client.regions());

        return signUp === undefined ? { kind: "email", email } : { kind: "signUp", email, signUp };
    }
    // sign in or up with a device code the person enters in any browser
    else {
        return { kind: "code" };
    }
}

/** Render a login with its issuer and state, and the space the terminal acts in. */
function render(login: Login["row"], acted: string | null, terminal: Terminal): string {
    // write the name and the space for a person
    if (terminal.isTerminal) {
        return terminal.values([
            ["name", login.name],
            ["space", acted ?? "None"],
        ]);
    }

    return terminal.values([
        ["name", login.name],
        ["user", login.subject.id],
        ["issuer", login.issuer],
        ["session", login.status],
        ["space", acted ?? "-"],
    ]);
}
