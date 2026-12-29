import { argument, t } from "@destack/locale";
import type { Command, CommandBody } from "../command/command.ts";
import { Cell } from "../terminal/cell.ts";
import { BackupRow, Restore, type RestoreDialog } from "./restore.ts";
import { type DiscoveryType, YES_OPTION } from "./type.ts";

/** What the command that restores a backup says. */
const DIALOG: RestoreDialog = {
    question: t`Restore ${argument("space")}?`,
    action: "Restore",
    running: t`Restoring ${argument("space")}`,
    done: t`${argument("space")} restored`,
    declined: t.context("title")`Nothing changed`,
    failed: t`${argument("space")} not restored: ${argument("reason")}`,
};

/** Build the commands of backups, whose creation waits and whose restore shows what changes. */
export function backupCommand(noun: DiscoveryType, command: CommandBody): CommandBody {
    // show a restore before it runs
    const { target } = command;

    return {
        ...command,
        get commands() {
            const { new: added, create: created, ...others } = command.commands ?? {};

            return {
                ...others,
                ...(created === undefined ? {} : { create: waiting(created) }),
                ...(added === undefined ? {} : { new: waiting(added) }),
            };
        },
        ...(target === undefined
            ? {}
            : {
                  target: {
                      ...target,
                      command: (id: string): Command => {
                          const each = target.command(id);

                          return {
                              ...each,
                              commands: {
                                  ...each.commands,
                                  restore: restoreCommand(noun, id),
                                  export: exportCommand(noun, id),
                              },
                          };
                      },
                  },
              }),
    };
}

/** Build a command that waits until its new backup is stored. */
function waiting(command: Command): Command {
    return {
        ...command,
        run: async (call, context) =>
            await command.run?.({ ...call, options: { ...call.options, wait: true } }, context),
    };
}

/** Build the command that writes a backup into a file. */
function exportCommand(noun: DiscoveryType, word: string): Command {
    return {
        description: "Write the backup into a file",
        section: "main",
        arguments: [{ name: "file", default: "" }],
        isJson: true,
        run: async (call, context) => {
            // find the backup, then write it
            const { Export } = await context.module(() => import("./export.ts"));
            const { remote, row } = await noun.find(word, context);
            const { id } = BackupRow.parse(row);
            await new Export({ noun, remote, call, id }, context).run();
        },
    };
}

/** Build the command that restores a backup. */
function restoreCommand(noun: DiscoveryType, word: string): Command {
    return {
        description: "Restore the backup",
        section: "main",
        isJson: true,
        options: YES_OPTION,
        async run({ options, isJson }, context) {
            // find the backup, then restore it
            const { remote, row } = await noun.find(word, context);
            const { id, title, createdAt } = BackupRow.parse(row);
            const spaceId = await context.requireSpace();
            const now = context.environment.clock.now();
            await new Restore({ id, spaceId, remote, isJson, dialog: DIALOG }, context).run({
                isApproved: options["yes"] === true,
                details: [
                    ...(title === null || title === undefined ? [] : [title]),
                    Cell.moment(createdAt, context.terminal, now),
                ],
            });
        },
    };
}
