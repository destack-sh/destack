import { file, type FindResult, ObjectFile, ObjectRow } from "@destack/object";
import { present } from "@destack/schema";
import {
    createDeferred,
    type JSX,
    type LookupObject,
    ObjectLookupContext,
    omit,
    untrack,
    useAction,
    useActions,
    useContext,
} from "@destack/view";
import { FileItem, type FileItemProperties } from "../file-item/index.ts";

/** The properties of the item of a file. */
export interface ObjectFileItemProperties extends Omit<
    FileItemProperties,
    "file" | "source" | "reference" | "onRemove"
> {
    /** The file. */
    readonly row: FindResult<typeof file>;
    /** The object of the file. */
    readonly object: LookupObject;
    /** Whether a person only reads and opens the file. */
    readonly readonly?: boolean;
}

/** Render the item of an object's file, which a permitted person removes. */
export function ObjectFileItem(properties: ObjectFileItemProperties): JSX.Element {
    // read the file and the address
    const rest = omit(properties, "row", "object", "readonly");
    const lookup = present(useContext(ObjectLookupContext), "the object lookup of a mounted view");
    const reference = untrack(() => file.reference(properties.row.scope, properties.row.id));
    const content = () => ObjectFile.parse(properties.row.content);

    // delete the file by the object's own action
    const removal = () => {
        const { type, row } = properties.object;

        return {
            action: file.action("delete", type),
            given: { [type.plural]: [type.reference(row.scope, row.id)], [file.name]: reference },
            isFollowed: false,
        };
    };
    let element: HTMLElement | undefined;
    const actions = useActions();
    const remove = () => {
        const { action, given } = removal();
        actions.start(action, element ?? null, given);
    };

    // offer the removal once the permission is known
    const removing = useAction(removal);
    const isRemovable = createDeferred(() => removing.isPermitted() === true, {
        loadingValue: false,
    });

    return (
        <FileItem
            {...rest}
            ref={(each: HTMLElement) => (element = each)}
            file={{ name: properties.row.name, size: content().size, type: content().type }}
            source={lookup.address(
                { type: file, row: ObjectRow.of(properties.row) },
                "content",
                content(),
            )}
            reference={reference}
            data-file={reference.id}
            onRemove={properties.readonly !== true && isRemovable() ? remove : undefined}
        />
    );
}
