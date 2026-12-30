import { type Backup, backup } from "@destack/installation/object";
import installationPackage, { EXPORT_PATH } from "@destack/installation/package";
import { t } from "@destack/locale";
import { ScopePath } from "@destack/object";
import { schema } from "@destack/schema";
import {
    createSignal,
    type JSX,
    useActions,
    useEnvironment,
    useLocale,
    useLookup,
    useView,
} from "@destack/view";
import { Button, type ButtonProperties } from "../button/index.ts";
import { useRestoring } from "./backups.ts";
import { useObjectNavigation } from "../object-chip/index.ts";

/** How long a backup made for a file is stored: a day, as its file is downloaded at once. */
const EXPORT_MILLISECONDS = 86_400_000;

/** The action that backs up the space. */
const createBackup = backup.action("create");

/** What it answers. */
const Created = schema.looseObject({ id: schema.identifier("backup") });

/** Render the button that backs up the space for a file, and opens that backup. */
export function BackupExportButton(properties: {
    /** The look. */
    readonly variant: ButtonProperties["variant"];
}): JSX.Element {
    // back up the space, then open that backup
    const locale = useLocale();
    const view = useView();
    const actions = useActions();
    const navigation = useObjectNavigation();
    const { clock } = useEnvironment();
    const isRestoring = useRestoring();
    const [isBusy, setBusy] = createSignal(false);
    const run = async (element: Element) => {
        // refuse another press until it is there
        setBusy(true);
        try {
            const expiresAt = clock.now() + EXPORT_MILLISECONDS;
            const values = { reason: "export", expiresAt };
            const results = await actions.run(createBackup, element, values);
            const created = Created.safeParse(results?.[0]).data;
            if (created !== undefined) {
                navigation.open(backup.reference(view().space, created.id), "here");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <Button
            size="sm"
            variant={properties.variant}
            loading={isBusy()}
            disabled={isRestoring()}
            onClick={(event) => void run(event.currentTarget)}
        >
            {locale().render(t.context("action")`Export`)}
        </Button>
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
