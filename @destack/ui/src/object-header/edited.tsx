import { principal } from "@destack/access";
import { argument, t } from "@destack/locale";
import type { ObjectRow } from "@destack/object";
import * as style from "@destack/style";
import { text } from "@destack/theme/text";
import { color } from "@destack/theme/tokens.stylex";
import type { ObjectReference } from "@destack/sync";
import { Boundary, type JSX, Show, useLocale, useObjectAppearance } from "@destack/view";
import { RelativeTime } from "../relative-time/index.ts";

/** An edit's time alone. */
const EDITED = t.context("label")`Edited ${argument("when")}`;

/** The query of a header without room for the words, as wide as a phone. */
const NARROW_QUERY = "@container (max-width: 36rem)";

/** The styles of an object's last edit. */
const styles = style.create({
    // leave the room of a narrow header to its title, as the activity shows the edit too
    edited: {
        display: { default: null, [NARROW_QUERY]: "none" },
        color: color.mutedForeground,
        whiteSpace: "nowrap",
    },
});

/** The properties of an object's last edit. */
export interface ObjectEditedProperties {
    /** The object, with the moment of its last change and who made it, null for the platform. */
    readonly row: ObjectRow & {
        readonly updatedAt: number;
        readonly updatedBy: ObjectReference | null;
    };
}

/** Render when and by whom an object last changed, as "Edited 5 minutes ago by Ada". */
export function ObjectEdited(properties: ObjectEditedProperties): JSX.Element {
    // say who edited it, none for the platform's own changes
    const locale = useLocale();
    const edited = (when: string) => locale().render(EDITED, { when });

    // show the time alone where its editor fails to load
    const time = () => <RelativeTime value={properties.row.updatedAt}>{edited}</RelativeTime>;

    // skip a change by an app itself, such as from a provider
    const isShown = () => {
        const { updatedBy } = properties.row;

        return updatedBy === null || !principal.installation.is(updatedBy);
    };

    return (
        <Show when={isShown()}>
            <span {...style.attrs(text.sm, styles.edited)}>
                <Show when={properties.row.updatedBy} fallback={time()}>
                    {(editor) => (
                        <Boundary ungranted="show" fallback={time}>
                            <ObjectEditedBy editor={editor()} at={properties.row.updatedAt} />
                        </Boundary>
                    )}
                </Show>
            </span>
        </Show>
    );
}

/** Render an edit's time and its editor's name. */
function ObjectEditedBy(properties: {
    /** The editor. */
    readonly editor: ObjectReference;
    /** The moment of the edit. */
    readonly at: number;
}): JSX.Element {
    // say the editor's name, none for one the reader cannot see
    const locale = useLocale();
    const appearance = useObjectAppearance(() => properties.editor);
    const words = (when: string) => {
        const name = appearance()?.title;

        return name === undefined
            ? locale().render(EDITED, { when })
            : locale().render(
                  t.context("label")`Edited ${argument("when")} by ${argument("name")}`,
                  {
                      when,
                      name,
                  },
              );
    };

    return <RelativeTime value={properties.at}>{words}</RelativeTime>;
}
