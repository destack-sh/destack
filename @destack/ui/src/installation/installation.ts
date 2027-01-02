import { HOME_INSTALLATION } from "@destack/account/object";
import { installation } from "@destack/installation/object";
import type { FindResult } from "@destack/object";
import { type Accessor, createMemo, useClient, useQuery } from "@destack/view";

/** An installation with the fields that a person may read. */
export type InstallationItem = FindResult<typeof installation>;

/** Read the installations of the space by package, without Home. */
export function useInstallations(): Accessor<ReadonlyMap<string, InstallationItem>> {
    // read the one installation that a space has of each package
    const client = useClient({ installation });
    const rows = useQuery(() =>
        client.installation.findMany({ where: { name: { ne: HOME_INSTALLATION } } }),
    );

    return createMemo(() => new Map(rows().map((row) => [row.packageId, row])));
}
