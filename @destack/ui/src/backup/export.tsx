import { type Backup, backup } from "@destack/installation/object";
import installationPackage, { EXPORT_PATH } from "@destack/installation/package";
import { t } from "@destack/locale";
import { ScopePath } from "@destack/object";
import { Duration, Retention, schema } from "@destack/schema";
import { type JSX, useActions, useEnvironment, useLocale, useLookup, useView } from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuMedia,
    DropdownMenuTrigger,
} from "../dropdown-menu/index.ts";
import { Icon } from "../icon/index.ts";
import { useRestoring } from "./backups.ts";
import { useObjectNavigation } from "../object-chip/index.ts";

/** The action that backs up the space. */
const createBackup = backup.action("create");

/** What it answers. */
const Created = schema.looseObject({ id: schema.identifier("backup") });

/** Render the menu of a history, whose export backs up the space and opens that backup. */
export function BackupMenu(): JSX.Element {
    // read the space and its backups
    const locale = useLocale();
    const view = useView();
    const actions = useActions();
    const navigation = useObjectNavigation();
    const { clock } = useEnvironment();
    const isRestoring = useRestoring();
    const run = async () => {
        // back up the space, then open that backup
        const expiresAt = clock.now() + Duration.milliseconds(Retention.week);
        const results = await actions.attempt(createBackup, null, { reason: "export", expiresAt });
        const created = Created.safeParse(results?.[0]).data;
        if (created !== undefined) {
            navigation.open(backup.reference(view().space, created.id), "here");
        }
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger
                render={(attributes) => (
                    <Button
                        {...attributes}
                        size="sm"
                        isIconOnly
                        variant="ghost"
                        aria-label={locale().render(t.context("label")`More actions`)}
                    />
                )}
            >
                <Icon icon="ellipsis" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem
                    disabled={isRestoring()}
                    onSelect={() => void run().catch(reportError)}
                >
                    <DropdownMenuMedia>
                        <Icon icon="download" />
                    </DropdownMenuMedia>
                    {locale().render(t.context("action")`Export`)}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}

/** Render the link that downloads a backup as a file. */
export function BackupDownload(properties: {
    /** The backup. */
    readonly row: Pick<Backup, "id" | "scope" | "copiedAt">;
    /** The look. */
    readonly variant: ButtonProperties["variant"];
}): JSX.Element {
    // load the file beside the page, where a person confirms a fresh sign-in first
    const locale = useLocale();
    const lookup = useLookup();
    const href = () => {
        const { scope, id } = properties.row;
        const base = ScopePath.package(scope, installationPackage.id);

        return lookup.url(`${base}${EXPORT_PATH}/${id}`);
    };

    return (
        <Button
            size="sm"
            variant={properties.variant}
            disabled={properties.row.copiedAt === null}
            render={(attributes) => (
                <a {...attributes} href={href()} target="_blank" rel="noreferrer" />
            )}
        >
            {locale().render(t.context("action")`Download`)}
        </Button>
    );
}
