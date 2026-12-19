import { argument, type Localization, plural, t, verbatim } from "@destack/locale";
import type { SpaceAddress } from "@destack/account/address";
import { machine, placement, type Space, space } from "@destack/account/object";
import type { SelectRecord } from "@destack/db";
import type { COMPUTER_TUNNELS, computer } from "@destack/machine/device";
import type { Workbench } from "../workload/workbench.ts";
import { Subscription } from "@destack/object/client";
import { type DeviceClient } from "@destack/object/device";
import { type Identifier, present } from "@destack/schema";
import type { Shell } from "../shell/index.ts";
import { Menu, type MenuEntry } from "./menu.ts";

/** The status line of a computer serving spaces. */
const SERVING = t`${plural(argument("count"), { one: "Serving # space", other: "Serving # spaces" })}`;

/** The status line of a computer moving spaces to or from it. */
const SYNCING = t`${plural(argument("count"), { one: "Syncing # space", other: "Syncing # spaces" })}`;

/** The tray's tooltip: the brand and a status line. */
const TOOLTIP = t`Destack: ${argument("line")}`;

/** How this computer serves its spaces, as its tray shows it. */
export type TrayStatus = "serving" | "syncing" | "paused" | "offline" | "error";

/** Whether a computer's relay tunnel runs, as its record states. */
type ComputerTunnel = (typeof COMPUTER_TUNNELS)[number];

/** A machine as the tray reads it: whether it serves. */
type TrayMachine = Pick<SelectRecord<typeof machine.table>, "status">;

/** A placement as the tray reads it: its space in place, and the machine it moves to. */
type TrayPlacement = Pick<SelectRecord<typeof placement.table>, "id" | "target"> & {
    readonly space: Pick<Space, "id" | "name" | "title"> | null;
};

/** What the tray reads of this computer: its machine, its tunnel and its placements. */
export interface TrayRead {
    /** This computer's machine, absent once it left its account. */
    readonly machine: TrayMachine | undefined;
    /** Whether the machine's relay tunnel runs, as this computer's record states. */
    readonly tunnel: ComputerTunnel;
    /** The placements on the machine and moving to it, each with its space. */
    readonly placements: readonly TrayPlacement[];
}

/** What the tray shows of this computer: its status, the text on hover and the items. */
export interface TrayView {
    /** The status. */
    readonly status: TrayStatus;
    /** The text the tray icon shows on hover. */
    readonly tooltip: string;
    /** The status line and the spaces. */
    readonly entries: readonly MenuEntry[];
}

/** Show how this computer serves its spaces in the tray. */
export class Tray {
    /** This computer's machine and the account's spaces, replicated as the person. */
    readonly #account: DeviceClient<{
        readonly machine: typeof machine;
        readonly placement: typeof placement;
        readonly space: typeof space;
    }>;
    /** The person signed in, whose spaces it opens. */
    readonly #person: Pick<Workbench, "spaceAddress">;
    /** This computer's machine. */
    readonly #machineId: Identifier<"machine">;
    /** This computer's record, stating its tunnel. */
    readonly #computers: DeviceClient<{ readonly computer: typeof computer }>;
    /** The menus showing the items. */
    readonly #menu: Menu;
    /** The native shell showing the status on the tray icon. */
    readonly #shell: Shell;
    /** The language the tray shows in. */
    readonly #localization: Localization;
    /** Float the command palette over a space. */
    readonly #open: (space: SpaceAddress) => Promise<void>;
    /** The tooltip last sent to the shell, absent before the first. */
    #shown: string | undefined;

    /** Show this computer's machine from the account's objects in the tray. */
    constructor(options: {
        readonly account: DeviceClient<{
            readonly machine: typeof machine;
            readonly placement: typeof placement;
            readonly space: typeof space;
        }>;
        readonly computers: DeviceClient<{ readonly computer: typeof computer }>;
        readonly person: Pick<Workbench, "spaceAddress">;
        readonly machineId: Identifier<"machine">;
        readonly menu: Menu;
        readonly shell: Shell;
        readonly localization: Localization;
        readonly open: (space: SpaceAddress) => Promise<void>;
    }) {
        // set the clients, the person, the machine, the menus, the shell, the language and the palette
        this.#account = options.account;
        this.#computers = options.computers;
        this.#person = options.person;
        this.#machineId = options.machineId;
        this.#menu = options.menu;
        this.#shell = options.shell;
        this.#localization = options.localization;
        this.#open = options.open;
        this.#shown = undefined;
    }

    /** Read the status of this computer's machine, its tunnel and the placements on it. */
    static status(read: TrayRead): TrayStatus {
        // fail without a live machine
        const { machine: row, placements } = read;
        if (row === undefined) {
            return "error";
        }
        // pause while the machine drains or is disabled
        else if (row.status !== "enabled") {
            return "paused";
        }
        // go offline while peers cannot reach the machine through its relay
        else if (read.tunnel !== "open") {
            return "offline";
        }
        // sync while a space moves to or from the machine
        else if (placements.some((placed) => placed.target !== null)) {
            return "syncing";
        }
        // serve otherwise
        else {
            return "serving";
        }
    }

    /** Plan what the tray shows of this computer's machine, its placements and their spaces. */
    static view(
        read: TrayRead,
        open: (spaceId: Identifier<"space">) => Promise<void>,
        localization: Localization,
    ): TrayView {
        // describe the status in the host's language
        const status = Tray.status(read);
        const count = { count: read.placements.length };
        const line = {
            serving: localization.render(SERVING, count),
            syncing: localization.render(SYNCING, count),
            paused: localization.render(t.context("option")`Paused`),
            offline: localization.render(t.context("option")`Offline`),
            error: localization.render(t`This computer left its account`),
        }[status];

        // list the spaces by title, marking the ones moving
        const served = read.placements
            .map((placed) => {
                const space = present(placed.space, `the space of placement ${placed.id}`);

                return { placed, space, title: space.title };
            })
            .toSorted((left, right) => left.title.localeCompare(right.title))
            .map(({ placed, space, title }): MenuEntry => ({
                kind: "action",
                id: space.id,
                title:
                    placed.target === null
                        ? title
                        : localization.render(t`${argument("title")} (Syncing)`, { title }),
                run: () => open(space.id),
            }));
        const entries: MenuEntry[] = [{ kind: "label", title: line }, ...served];

        return { status, tooltip: localization.render(TOOLTIP, { line }), entries };
    }

    /** Show the tray as the account's rows change, until aborted or a client fails. */
    async follow(signal: AbortSignal): Promise<void> {
        // watch the machine, its record, and the placements on it and moving to it with their spaces
        const machineId = this.#machineId;
        const account = this.#account;
        const computers = this.#computers;
        const followed = Subscription.latest(
            {
                machine: account.machine.findFirst({ where: { id: machineId } }),
                record: computers.computer.findFirst({
                    where: { machine: { id: machineId } },
                }),
                placements: account.placement.findMany({
                    where: { OR: [{ machine: { id: machineId } }, { target: { id: machineId } }] },
                    with: { space: true },
                }),
            },
            signal,
        );

        // show each change
        for await (const { machine: row, record, placements } of followed) {
            const { tunnel } = present(record, `the record of machine ${machineId}`);
            await this.show({ machine: row, tunnel, placements });
        }
    }

    /** Show the machine's status and its spaces in the tray. */
    async show(read: TrayRead): Promise<void> {
        // send the section and the tooltip
        const open = async (spaceId: Identifier<"space">) =>
            this.#open(await this.#person.spaceAddress(spaceId));
        const view = Tray.view(read, open, this.#localization);
        await this.#menu.set("serving", view.entries);
        await this.#tooltip(view.tooltip);
    }

    /** Show that the account is out of reach, in the status line and on hover. */
    async failed(): Promise<void> {
        // send the line in the section and the tooltip
        const line = this.#localization.render(
            t`Cannot reach your account. Check your connection and try again.`,
        );
        await this.#menu.set("serving", [{ kind: "label", title: line }]);
        await this.#tooltip(this.#localization.render(TOOLTIP, { line }));
    }

    /** Remove the serving section, as nobody is signed in to show it for. */
    async clear(): Promise<void> {
        // empty the section and the tooltip
        await this.#menu.set("serving", []);
        await this.#tooltip(verbatim`Destack`);
    }

    /** Send the tooltip to the shell once it changed, as the menu sends its items. */
    async #tooltip(tooltip: string): Promise<void> {
        if (this.#shown !== tooltip) {
            this.#shown = tooltip;
            await this.#shell.send({ action: "tray.set", tooltip });
        }
    }
}
