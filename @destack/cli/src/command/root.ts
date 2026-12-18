import type { Command } from "./command.ts";
import type { CommandContext } from "./context.ts";
import { completionCommand } from "../device/completion.ts";

/** The journeys the root's help lists its commands under, in the order a person meets them. */
const JOURNEYS = [
    {
        title: "you",
        commands: ["login", "logout", "whoami", "status", "mcp", "self", "completion"],
    },
    { title: "spaces", commands: ["switch", "search"] },
    {
        title: "apps",
        commands: [
            "installations",
            "install",
            "uninstall",
            "purge",
            "open",
            "plan",
            "approve",
            "reject",
        ],
    },
    { title: "share", commands: ["share", "invited", "accept"] },
    {
        title: "build",
        commands: [
            "new",
            "add",
            "remove",
            "update",
            "dev",
            "check",
            "fix",
            "test",
            "build",
            "publish",
            "git",
        ],
    },
    { title: "settings", commands: ["setting", "settings"] },
] as const;

/** The root's commands by their words. */
const COMMANDS = {
    // the person and the space the terminal acts in
    login: {
        description:
            "Sign in or up with a device code, enrolling this machine; --browser signs in through the browser, --email with a mailed code, which --handle signs a new person up with",
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).loginCommand,
    },
    logout: {
        description: "Sign out of this machine",
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).logoutCommand,
    },
    whoami: {
        description: "Show the person signed in on this machine and the space the terminal acts in",
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).whoamiCommand,
    },
    status: {
        description: "Show this computer's machine status, signed-in account, and active space",
        load: async (context) =>
            (await context.module(() => import("../device/status.ts"))).statusCommand,
    },
    mcp: {
        description: "Serve the Model Context Protocol over stdio for the active space",
        load: async (context) =>
            (await context.module(() => import("../device/mcp.ts"))).mcpCommand,
    },
    switch: {
        description:
            "Switch the space command lines act in, stored as this computer's space setting",
        load: async (context) =>
            (await context.module(() => import("../device/switch.ts"))).switchCommand,
    },
    search: {
        description:
            "Search objects across the active space (titles, properties, and rich-text bodies); --watch streams updates",
        load: async (context) =>
            (await context.module(() => import("../device/search.ts"))).searchCommand,
    },

    // the nouns taking more than their type's methods
    setting: {
        description: "Get, set or reset a setting at the scope --scope selects",
        load: async (context) =>
            (await context.module(() => import("../catalog/setting.ts"))).settingCommand,
    },
    settings: {
        description: "List the setting values at the scope --scope selects",
        load: async (context) =>
            (await context.module(() => import("../catalog/setting.ts"))).settingsCommand,
    },

    // the space's packages, and its stack
    install: {
        description:
            "Install a package, following its latest release or a tag, or staying on a version",
        load: async (context) =>
            (await context.module(() => import("../catalog/installation.ts"))).installCommand,
    },
    uninstall: {
        description:
            "Uninstall a package, or the installation of a name, keeping its data unless purged",
        load: async (context) =>
            (await context.module(() => import("../catalog/installation.ts"))).uninstallCommand,
    },
    purge: {
        description: "Delete the data the space keeps of a package no installation runs",
        load: async (context) =>
            (await context.module(() => import("../catalog/installation.ts"))).purgeCommand,
    },
    share: {
        description: "Invite a person to the space, by @handle or email, as a role",
        load: async (context) =>
            (await context.module(() => import("../catalog/invitation.ts"))).shareCommand,
    },
    invited: {
        description: "List the invitations to you",
        load: async (context) =>
            (await context.module(() => import("../catalog/invitation.ts"))).invitedCommand,
    },
    accept: {
        description: "Accept an invitation to you, which destack invited lists",
        load: async (context) =>
            (await context.module(() => import("../catalog/invitation.ts"))).acceptCommand,
    },
    plan: {
        description: "Show an installation, its resources and the plan it waits on",
        load: async (context) =>
            (await context.module(() => import("../catalog/installation.ts"))).planCommand,
    },
    approve: {
        description: "Approve the plan an installation waits on",
        load: async (context) =>
            (await context.module(() => import("../catalog/installation.ts"))).approveCommand,
    },
    reject: {
        description: "Reject the plan an installation waits on",
        load: async (context) =>
            (await context.module(() => import("../catalog/installation.ts"))).rejectCommand,
    },

    // this computer's checkouts and their repositories
    new: {
        description:
            "Make a package from a template in a new repository, checked out under ~/Destack",
        load: async (context) =>
            (await context.module(() => import("../checkout/new.ts"))).newCommand,
    },
    add: {
        description:
            "Add packages to the checkout's package, a Destack scope's from the universe, else from npm",
        load: async (context) =>
            (await context.module(() => import("../checkout/dependency.ts"))).addCommand,
    },
    remove: {
        description: "Remove packages from the checkout's package",
        load: async (context) =>
            (await context.module(() => import("../checkout/dependency.ts"))).removeCommand,
    },
    update: {
        description: "Update the checkout's package's dependencies within their ranges",
        load: async (context) =>
            (await context.module(() => import("../checkout/dependency.ts"))).updateCommand,
    },
    dev: {
        description: "Install a checkout's package in the space and push it on each change",
        load: async (context) =>
            (await context.module(() => import("../checkout/dev.ts"))).devCommand,
    },
    build: {
        description: "Build a checkout's package in the space, following its phases",
        load: async (context) =>
            (await context.module(() => import("../checkout/dev.ts"))).buildCommand,
    },
    check: {
        description: "Check a package's formatting, types and lints with its pinned toolchain",
        load: async (context) =>
            (await context.module(() => import("../checkout/check.ts"))).checkCommand,
    },
    fix: {
        description: "Write a package's generated settings, format it and fix its lints",
        load: async (context) =>
            (await context.module(() => import("../checkout/check.ts"))).fixCommand,
    },
    test: {
        description:
            "Run a package's tests with its pinned toolchain, unit and scenario by default",
        load: async (context) =>
            (await context.module(() => import("../checkout/check.ts"))).testCommand,
    },
    publish: {
        description: "Build a checkout's package in the space and publish it to the registry",
        load: async (context) =>
            (await context.module(() => import("../checkout/dev.ts"))).publishCommand,
    },
    git: {
        description: "Push and pull Destack repositories with git as you",
        load: async (context) =>
            (await context.module(() => import("../device/git.ts"))).gitCommand,
    },

    // the desktop, this distribution and its completion
    open: {
        description:
            "Open a link, or an object by its identifier, in a desktop window or the browser",
        load: async (context) =>
            (await context.module(() => import("../device/open.ts"))).openCommand,
    },
    self: {
        description: "Install, start, stop, update and uninstall this Destack distribution",
        load: async (context) =>
            (await context.module(() => import("../device/self.ts"))).selfCommand,
    },
    completion: {
        description: "Print the completion script of a shell: bash, zsh or fish",
        ...completionCommand,
    },
} as const satisfies Readonly<Record<string, Command>>;

/** The command line's root: its commands, and the nouns of the space it acts in. */
export const root: Command = {
    description: `Destack ${import.meta.destack.package.version}: destack <nouns> to list, destack <noun> <id> [method] to get and call`,
    commands: COMMANDS,
    journeys: JOURNEYS,
    // find a noun in the listing, else in the stores, and list the stores' nouns
    resolve: async (word, context) =>
        (await context.discovery()).command(word) ?? (await context.discover()).command(word),
    names: async (context) => (await context.discover()).plurals(Object.keys(COMMANDS)),
    unavailable: (context) => unavailable(context),
};

/** Refuse a signed-out person, and explain the nouns a command line lacks outside a space. */
async function unavailable(context: CommandContext): Promise<string | undefined> {
    // refuse a signed-out person
    await context.signedIn();

    // point a person outside a space at switching to one
    return (await context.space()) === undefined
        ? "switch to a space with destack switch <space> for its commands"
        : undefined;
}
