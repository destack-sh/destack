import type { Command, CommandGroup } from "./command.ts";
import type { CommandContext } from "./context.ts";
import { completionCommand } from "../device/completion.ts";

/** The groups of the start page, each by what its commands act on. */
const GROUPS: readonly CommandGroup[] = [
    { commands: ["search", "install", "undo"] },
    { title: "Package", commands: ["new", "dev", "test", "publish"] },
    { title: "Account", commands: ["login", "logout", "status", "switch", "setting"] },
];

/** The root's commands by their words. */
const COMMANDS = {
    // the person and the space the terminal acts in
    login: {
        description: "Sign in or sign up",
        isSignedIn: false,
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).loginCommand,
    },
    signup: {
        description: "Sign up",
        isHidden: true,
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).loginCommand,
    },
    logout: {
        description: "Sign out",
        isSignedIn: true,
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).logoutCommand,
    },
    whoami: {
        description: "Show your account",
        load: async (context) =>
            (await context.module(() => import("../device/login.ts"))).whoamiCommand,
    },
    status: {
        description: "Show your account and computer",
        load: async (context) =>
            (await context.module(() => import("../device/status.ts"))).statusCommand,
    },
    mcp: {
        description: "Connect an agent",
        load: async (context) =>
            (await context.module(() => import("../device/mcp.ts"))).mcpCommand,
    },
    switch: {
        description: "Switch space",
        isSignedIn: true,
        load: async (context) =>
            (await context.module(() => import("../device/switch.ts"))).switchCommand,
    },
    search: {
        description: "Search the space",
        load: async (context) =>
            (await context.module(() => import("../device/search.ts"))).searchCommand,
    },
    undo: {
        description: "Undo the last change",
        load: async (context) =>
            (await context.module(() => import("../catalog/undo.ts"))).undoCommand,
    },
    install: {
        description: "Add an app",
        load: async (context) =>
            (await context.module(() => import("../catalog/package.ts"))).installCommand,
    },
    uninstall: {
        description: "Remove an app",
        load: async (context) =>
            (await context.module(() => import("../catalog/package.ts"))).uninstallCommand,
    },
    export: {
        description: "Write the space into a file",
        load: async (context) =>
            (await context.module(() => import("../catalog/export.ts"))).exportCommand,
    },
    import: {
        description: "Bring a file into a space",
        load: async (context) =>
            (await context.module(() => import("../catalog/import.ts"))).importCommand,
    },
    batch: {
        description: "Run changes together",
        load: async (context) =>
            (await context.module(() => import("../device/batch.ts"))).batchCommand,
    },

    // the nouns taking more than their type's methods
    setting: {
        description: "Change settings",
        load: async (context) =>
            (await context.module(() => import("../catalog/setting.ts"))).settingCommand,
    },

    // this computer's checkouts and their repositories
    new: {
        description: "Create a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/new.ts"))).newCommand,
    },
    add: {
        description: "Add packages",
        load: async (context) =>
            (await context.module(() => import("../checkout/dependency.ts"))).addCommand,
    },
    remove: {
        description: "Remove packages",
        load: async (context) =>
            (await context.module(() => import("../checkout/dependency.ts"))).removeCommand,
    },
    upgrade: {
        description: "Upgrade packages",
        load: async (context) =>
            (await context.module(() => import("../checkout/dependency.ts"))).upgradeCommand,
    },
    dev: {
        description: "Develop a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/dev.ts"))).devCommand,
    },
    build: {
        description: "Build a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/dev.ts"))).buildCommand,
    },
    check: {
        description: "Check a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/check.ts"))).checkCommand,
    },
    fix: {
        description: "Fix a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/check.ts"))).fixCommand,
    },
    test: {
        description: "Test a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/check.ts"))).testCommand,
    },
    publish: {
        description: "Publish a package",
        load: async (context) =>
            (await context.module(() => import("../checkout/dev.ts"))).publishCommand,
    },
    git: {
        description: "Connect git",
        load: async (context) =>
            (await context.module(() => import("../device/git.ts"))).gitCommand,
    },

    // the desktop, this distribution and its completion
    open: {
        description: "Open the space, a link or an object",
        load: async (context) =>
            (await context.module(() => import("../device/open.ts"))).openCommand,
    },
    self: {
        description: "Manage Destack",
        load: async (context) =>
            (await context.module(() => import("../device/self.ts"))).selfCommand,
    },
    completion: {
        description: "Print shell completions",
        ...completionCommand,
    },
} as const satisfies Readonly<Record<string, Command>>;

/** The command line's root: its commands, and the nouns of the space it acts in. */
export const root: Command = {
    description: "Destack",
    commands: COMMANDS,
    groups: GROUPS,
    // find a noun in the listing, else in the stores, and list cached nouns before describing stores
    resolve: async (word, context) =>
        (await context.discovery()).command(word) ?? (await context.discover()).command(word),
    names: async (context) => {
        const listed = (await context.discovery()).plurals(Object.keys(COMMANDS));

        return listed.length > 0
            ? listed
            : (await context.discover()).plurals(Object.keys(COMMANDS));
    },
    unavailable,
    alternative: async (word, context) => {
        const { PackageCatalog } = await context.module(() => import("../catalog/package.ts"));

        return await (await PackageCatalog.open(context)).suggestion(word);
    },
};

/** Refuse a signed-out person, and a person outside a space, where a space's nouns are missing. */
async function unavailable(context: CommandContext): Promise<void> {
    await context.signedIn();
    await context.requireSpace();
}
