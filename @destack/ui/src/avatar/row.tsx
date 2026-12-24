import type { ObjectRow, ObjectType } from "@destack/object";
import { AsyncBoundary } from "../boundary/index.ts";
import type { ObjectReference } from "@destack/sync";
import * as style from "@destack/style";
import {
    createContext,
    type JSX,
    Match,
    Show,
    Switch,
    untrack,
    useAppearance,
    useContext,
    useObjectAppearance,
} from "@destack/view";
import { ObjectIcon } from "../choice-icon/index.ts";
import { LineText } from "../line-text/index.ts";
import { StatusMark } from "../status/index.ts";
import { Tooltip, TooltipContent, TooltipTrigger } from "../tooltip/index.ts";
import { ObjectTitle } from "./object.tsx";

/** The styles of a problem. */
const styles = style.create({
    // stand where the icon does, off the text's baseline
    problem: { display: "inline-flex" },
});

/** The properties of a part that shows an object by its row. */
export interface ObjectRowProperties {
    /** The object's type. */
    readonly object: ObjectType;
    /** The object. */
    readonly row: ObjectRow;
}

/** Read an object's problem as a person reads it, absent without one. */
export type ObjectProblemReader = (object: ObjectType, row: ObjectRow) => string | undefined;

/** The problems that an app reports on its objects, for every listing. */
export const ObjectProblemContext = createContext<ObjectProblemReader | null>(null);

/** Render an object's icon by its row, or the icon of the object whose title it shows. */
export function ObjectRowIcon(properties: ObjectRowProperties): JSX.Element {
    // show its own until the other object is read
    const appearance = useAppearance(untrack(() => properties.object));
    const own = () => (
        <ObjectIcon
            reference={properties.object.reference(properties.row.scope, properties.row.id)}
            appearance={appearance(properties.row)}
        />
    );

    // show a problem in its place where the app reports one
    const problems = useContext(ObjectProblemContext);
    const problem = () => problems?.(properties.object, properties.row);

    return (
        <Switch fallback={own()}>
            <Match when={problem()}>{(text) => <ProblemIcon text={text()} />}</Match>
            <Match when={properties.object.titleReference(properties.row)}>
                {(reference) => (
                    <AsyncBoundary fallback={own()} failure={own}>
                        <ReferenceIcon reference={reference()} />
                    </AsyncBoundary>
                )}
            </Match>
        </Switch>
    );
}

/** Render the warning of a problem with its text in a tooltip. */
function ProblemIcon(properties: {
    /** The problem as a person reads it. */
    readonly text: string;
}): JSX.Element {
    return (
        <Tooltip>
            <TooltipTrigger
                render={(attributes) => (
                    <span
                        {...attributes}
                        role="img"
                        aria-label={properties.text}
                        {...style.attrs(styles.problem)}
                    >
                        <StatusMark icon="triangle-alert" tone="warning" progress={undefined} />
                    </span>
                )}
            />
            <TooltipContent>{properties.text}</TooltipContent>
        </Tooltip>
    );
}

/** Render an object's title by its row, or the title of the object it refers to. */
export function ObjectRowTitle(properties: ObjectRowProperties): JSX.Element {
    const appearance = useAppearance(untrack(() => properties.object));

    return (
        <Show
            when={properties.object.titleReference(properties.row)}
            fallback={<LineText text={appearance(properties.row).title} />}
        >
            {(reference) => <ObjectTitle reference={reference()} />}
        </Show>
    );
}

/** Render the icon of an object by its reference. */
function ReferenceIcon(properties: {
    /** The object. */
    readonly reference: ObjectReference;
}): JSX.Element {
    const appearance = useObjectAppearance(() => properties.reference);

    return <ObjectIcon reference={properties.reference} appearance={appearance()} />;
}
