import { backup } from "@destack/installation/object";
import type { JsonCondition } from "@destack/db";
import { type JSX, type LayoutQuery, useLocale, useRelations } from "@destack/view";
import type { ActivitySessionRow } from "../activity/index.ts";
import { Icon } from "../icon/index.ts";
import { ObjectFilter, useObjectFilter } from "../object-filter/index.ts";
import { Toggle } from "../toggle/index.ts";

/** The condition of the revisions of backups. */
export const BACKUP_REVISIONS = {
    parent: { packageId: backup.typeReference.packageId, type: backup.typeReference.type },
} satisfies JsonCondition;

/** Report whether a revision is of a backup. */
export function isBackupRevision(row: ActivitySessionRow): boolean {
    const { packageId, type } = BACKUP_REVISIONS.parent;

    return row.parent.packageId === packageId && row.parent.type === type;
}

/** Render the button that filters a history by its backups. */
export function BackupFilter(properties: {
    /** The history. */
    readonly query: LayoutQuery<ActivitySessionRow>;
}): JSX.Element {
    const relations = useRelations();
    const { catalog } = properties.query;

    return (
        <ObjectFilter
            filters={catalog.type.filters(catalog.active(), relations())}
            value={properties.query.filter()}
            onValueChange={(condition) => properties.query.setFilter(condition)}
        >
            <BackupFilterToggle />
        </ObjectFilter>
    );
}

/** Render the button itself, on while the filter around it has the condition. */
function BackupFilterToggle(): JSX.Element {
    const locale = useLocale();
    const filter = useObjectFilter();

    return (
        <Toggle
            size="sm"
            variant="outline"
            pressed={filter.has(BACKUP_REVISIONS)}
            onPressedChange={() => filter.toggle(BACKUP_REVISIONS)}
        >
            <Icon icon="database-backup" />
            {locale().capitalize(locale().render(backup.source.title, { count: 2 }))}
        </Toggle>
    );
}
