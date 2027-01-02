import { t } from "@destack/locale";
import {
    defineAction,
    definePlaceKey,
    file,
    link,
    type MethodMessage,
    type ObjectType,
    pickedObject,
    Transfer,
} from "@destack/object";
import { DeclarationReference } from "@destack/package/declare";
import { present, schema } from "@destack/schema";
import type { ObjectReference } from "@destack/sync";
import { useActions } from "../page/action.ts";
import { useLocale } from "../page/locale.ts";
import { useClient } from "../scope/query.ts";
import type { Shell } from "./shell.tsx";

/** The type of a transfer's objects, beside the media types of the content. */
const OBJECT_TYPE = "object";

/** The media type of pictures, which files show, among the forms of one content. */
const PICTURE_TYPE = "image/png";

/** The part of a new file's row a text shows: the identifier. */
const CREATED = schema.looseObject({ id: schema.string().min(1) });

/** The action creating the object a transfer goes under. */
const creation = definePlaceKey({ name: "creation", schema: DeclarationReference });

/** The values an object has where a transfer is dropped, such as a column's status. */
const initial = definePlaceKey({ name: "values", schema: schema.jsonObject() });

/** The objects and the content an action takes. */
const transfer = definePlaceKey({ name: "transfer", schema: Transfer });

/** Create an object from a transfer, titled after the first object, with the transfer under it. */
export const createFrom = defineAction({
    name: "object.createFrom",
    title: t.context("action")`New from…`,
    category: t.context("title")`Edit`,
    icon: "plus",
    input: { creation, transfer, values: initial.exactOptional() },
});

/** Link an object to the objects of a transfer. */
export const linkTo = defineAction({
    name: "object.linkTo",
    title: t.context("action")`Link to…`,
    category: t.context("title")`Edit`,
    icon: "link",
    input: { host: pickedObject, transfer },
});

/** Attach the content of a transfer to an object as a file. */
export const attachTo = defineAction({
    name: "object.attachTo",
    title: t.context("action")`Attach to…`,
    category: t.context("title")`Edit`,
    icon: "paperclip",
    input: { host: pickedObject, transfer },
});

/** Report whether objects of a type take one of a transfer's types: links to any, or files. */
export function acceptsTransfer(type: ObjectType, types: readonly string[]): boolean {
    // read what the type attaches
    const isLinked = type.attaches(link) && type.narrowed(link, "target") === undefined;
    const isFiled = type.attaches(file);

    return types.some((each) => (each === OBJECT_TYPE ? isLinked : isFiled));
}

/** Run what takes a transfer on an app's page until the signal aborts. */
export function connectTransfer(
    shell: Pick<Shell, "open" | "address" | "title">,
    signal: AbortSignal,
): void {
    // work in the space as the person
    const actions = useActions();
    const client = useClient({ file, link });
    const locale = useLocale();

    // link the objects, and add the content as one file, shown in a text field where given
    const add = async (
        target: ObjectReference,
        { objects, content, name: title }: Transfer,
        text?: { readonly object: ObjectType; readonly field: string },
    ): Promise<void> => {
        // link each object
        const { scope: _, ...parent } = target;
        await Promise.all(
            objects.map(({ object }) => client.link.create({ parent, target: object })),
        );

        // add the content, as a picture where it has one
        const type = PICTURE_TYPE in content ? PICTURE_TYPE : Object.keys(content)[0];
        if (type !== undefined) {
            const name = title ?? locale().render(t.context("title")`Attachment`);
            const bytes = Transfer.file({ objects, content, name }, type, name);
            const upload = await client.file.upload(bytes, { name, type }).done;
            const change = {
                key: `${file.name}-create`,
                message: (which: MethodMessage) => file.message("create", which, file.amount(1)),
            };
            await client.$mutation(change, async (mutation) => {
                // add the file
                const input = { parent, content: upload, name, description: "" };
                const { id } = CREATED.parse(await mutation.call(file, "create", input));

                // show the file in the text
                if (text !== undefined) {
                    const object = file.reference(target.scope, id);
                    const value = { object, layout: null, width: null, align: "start" };
                    await mutation.call(text.object, "replace", {
                        id: target.id,
                        field: text.field,
                        text: [{ node: { type: "embed", value, depth: 0 } }],
                        run: id,
                    });
                }
            });
        }
    };

    // create an object, and add the transfer once the person created it
    const stopCreating = actions.handle(createFrom, {
        run: async ({ values }) => {
            // title it after the first object, read where the link has the address alone
            const action = actions.require(values.creation);
            const call = present(action.call, `the call of action '${action.name}'`);
            const [first] = values.transfer.objects;
            const isAddress = first !== undefined && first.title === shell.address(first.object);
            const title = isAddress ? await shell.title(first.object) : first?.title;
            const input = {
                ...action.pick(values.values ?? {}),
                ...(call.title === undefined || title === undefined || title === null
                    ? {}
                    : { [call.title]: title }),
            };
            const object = (await actions.create(action, null, input))?.reference;
            if (object === undefined) {
                return;
            }

            // open an object the page does not show, then add the transfer
            if (values.values === undefined) {
                shell.open(object, "here");
            }
            const [field] = call.object.text;
            await add(
                object,
                values.transfer,
                field === undefined ? undefined : { object: call.object, field },
            );
        },
    });

    // link the objects or attach the content to an object
    const stopPlacing = [linkTo, attachTo].map((action) =>
        actions.handle(action, {
            run: async ({ values }) => await add(values.host, values.transfer),
        }),
    );
    for (const stop of [stopCreating, ...stopPlacing]) {
        signal.addEventListener("abort", stop, { once: true });
    }
}
