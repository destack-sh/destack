import { currentLogin, currentSpace, type Login } from "@destack/account/native";
import { Account, DisplayName, NAME_LENGTH, type Region, space } from "@destack/account/object";
import type { SignUp } from "@destack/account/better-auth";
import type { schema } from "@destack/schema";
import type { SpaceAddress } from "@destack/account/address";

import { type ComputerDevice, type SignInMethod } from "@destack/machine/device";
import { CommandOption, type CommandCall, type CommandBody } from "../command/command.ts";
import type { Environment } from "@destack/environment";
import { Prompt } from "../terminal/index.ts";
import type { CommandContext } from "../command/context.ts";
import { CliError } from "../error/index.ts";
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

/** The questions a sign-in asks: the email, the mailed code and a new person's sign-up. */
export class SignInPrompt {
    /** The command line's options. */
    readonly #options: CommandCall["options"];
    /** The lines a person types or a script pipes. */
    readonly #prompt: Pick<Prompt, "ask">;
    /** The environment whose variables, time zone and locale the answers default to. */
    readonly #environment: SignInPromptEnvironment;

    /** Answer from a command line's options, else ask through a prompt, in an environment. */
    constructor(
        options: CommandCall["options"],
        prompt: Pick<Prompt, "ask">,
        environment: SignInPromptEnvironment,
    ) {
        this.#options = options;
        this.#prompt = prompt;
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
        const regionId = this.#given("region") ?? (await this.#prompt.ask(`Region: ${listed}`));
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
        browser: { type: "boolean", description: "Sign in through this computer's browser" },
        email: {
            type: "string",
            description: "Sign in with a code mailed to this address",
            argument: "email",
        },
        handle: {
            type: "string",
            description: "The handle a new person signs up with, such as florian",
            argument: "handle",
        },
        region: {
            type: "string",
            description: "The jurisdiction a new person's account stores data in, such as eu",
            argument: "code",
        },
        name: {
            type: "string",
            description: "The name a new person signs up with",
            argument: "name",
        },
    },
    async run({ options, isJson: json }, context) {
        // read who the terminal acts as, then sign in and enroll this machine
        const client = await context.device();
        const acting = await client.login();
        const login = await signPersonIn(client, options, context);

        // act as the person signed in
        await client.set(currentLogin, login.id);

        // switch to the person's home, unless the same person acted in a space before
        const isSamePerson = acting?.subject.id === login.subject.id;
        let switched: SpaceAddress | undefined;
        if (!isSamePerson || (await client.setting(currentSpace)) === null) {
            const session = await client.session(login.id);
            const account = (await session.personal(session.credential.userId)).id;
            const home = Account.home(account);
            await client.set(currentSpace, home);

            // wait until the home serves its installations
            const spaces = await context.replica({ scope: account }, { type: space });
            await new ObjectWatch(space, spaces, home, context).settle(false, json);
            switched = (await client.locate(home)).address;
        }
        const { terminal } = context;
        const lines = [
            terminal.event("Signed in", "done", `as '${login.name}'`),
            ...(switched === undefined
                ? []
                : [terminal.event("Switched", "done", `to space '${switched}'`)]),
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
                : context.terminal.event("Signed out", "done", `'${row.name}'`),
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

/** Sign a person in through the machine: in the browser, with a mailed code, or a device code. */
async function signPersonIn(
    client: ComputerDevice,
    options: CommandCall["options"],
    context: CommandContext,
): Promise<Login["row"]> {
    // read how the person signs in
    const { environment, terminal } = context;
    const prompt = new SignInPrompt(options, context.terminal.prompt, environment);
    const method = await signInMethod(client, options, prompt);

    // show each step the machine writes until it signs the person in
    return client.signIn(method, async (state, answer) => {
        // open the page in the browser
        if (state.kind === "open") {
            await terminal.printDiagnostic(terminal.event("Opening", "running", state.url));
            await environment.opener.openUrl(state.url);
        }
        // show the code to enter at the page
        else if (state.kind === "enter") {
            await terminal.printDiagnostic(terminal.event("Code", "running", state.userCode));
            await terminal.printDiagnostic(terminal.hint("next", `enter it at ${state.url}`));
        }
        // ask for the mailed code
        else if (state.kind === "waiting") {
            await terminal.printDiagnostic(
                terminal.event("Sent", "done", `a code to '${state.email}'`),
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
function render(
    login: Login["row"],
    acted: string | null,
    terminal: Pick<Terminal, "style" | "isTerminal">,
): string {
    // write each fact under its label, at the margin for a person
    const margin = terminal.isTerminal ? "  " : "";
    const facts = [
        ["name", login.name],
        ["user", login.subject.id],
        ["issuer", login.issuer],
        ["session", login.status],
        ["space", acted ?? "-"],
    ] as const;

    return facts
        .map(([label, value]) => `${margin}${terminal.style("dim", label.padEnd(7))}  ${value}`)
        .join("\n");
}
