import { Deadline } from "@destack/environment";
import { file, ObjectFile, type ObjectServer } from "@destack/object";
import { canonicalize, Identifier, present } from "@destack/schema";
import { BridgeError } from "../error/error.ts";
import { record, type RecordRow } from "../object/record.ts";
import { source } from "../object/source.ts";
import { SourceDeclaration } from "./declaration.ts";
import { Provider, type ProviderEnvironment } from "./provider.ts";
import { unavailable } from "./problem.ts";

/** The namespace of the identifiers of files. */
const FILE_NAMESPACE = "be46fee6-d015-4e4f-918d-afa429b812c8";

/** The longest load of a file, as long as a request: 50 MB in base64 are 67 MB, at 18 Mbit/s. */
const LOAD_MILLISECONDS = 30_000;

/** Serve records, and load files from the providers. */
export function recordServer(environment: ProviderEnvironment): ObjectServer<typeof record> {
    // share the fetch of a file among all who open the file at once
    const loads = new Map<string, Promise<ObjectFile>>();
    const idOf = async (row: Pick<RecordRow, "id">, key: string) =>
        file.identifier(
            await Identifier.hash(
                file.identity,
                FILE_NAMESPACE,
                canonicalize([row.id, key]),
                environment.crypto,
            ),
        );

    return {
        methods: {
            load: {
                prepare: async (call) => {
                    // skip a file that the object has
                    const { target, now, input } = call;
                    const id = await idOf(target, input.file);
                    const known = await call.read(file.table).findFirst({ where: { id } });
                    if (known !== undefined) {
                        return { content: null };
                    }

                    // open the provider of the source
                    const { store } = call.execution;
                    const row = await call
                        .read(source.table)
                        .findFirst({ where: { id: source.identifier(target.source.id) } });
                    if (row === undefined) {
                        throw unavailable("Missing");
                    }
                    const declaration = await SourceDeclaration.open(store, row);
                    if (declaration.methods.read === undefined) {
                        throw BridgeError.of(
                            "RECORD_INVALID",
                            `record '${target.id}' is invalid: its provider has no files`,
                        );
                    }

                    // fetch the file once within the limit
                    const start = async () => {
                        // limit the waiting time
                        const deadline = Deadline.after(LOAD_MILLISECONDS, environment.clock);
                        const fetched = async () => {
                            // open the provider of the record
                            const context = { store, row, now };
                            const { provider } = await Provider.open(
                                environment,
                                context,
                                declaration,
                            );

                            // write the received file
                            const { body, ...found } = await provider.read(
                                { key: target.key, file: input.file },
                                deadline.signal,
                            );

                            return await ObjectFile.write(body, found, store);
                        };

                        // report a passed limit as a provider that does not answer
                        try {
                            return await deadline.race(fetched(), "file did not come in time");
                        } catch (error) {
                            throw Deadline.isPassed(deadline.signal)
                                ? unavailable("Unreachable", error)
                                : error;
                        }
                    };
                    const load = loads.get(id) ?? start().finally(() => loads.delete(id));
                    loads.set(id, load);

                    return { content: await load };
                },
                handle: async (call) => {
                    // add the file to the object as the app, unless somebody else did
                    const { target, scope, input, now } = call;
                    const id = await idOf(target, input.file);
                    const known = await call.read(file.table).findFirst({ where: { id } });
                    if (known === undefined) {
                        const content = present(call.prepared.content, "the content of a file");
                        const type = call.requireType(target.parent);
                        await call.mutate(call.execution.store.as(type, now), [
                            file.call("create", {
                                scope,
                                id,
                                parent: target.parent,
                                content,
                                name: content.name,
                            }),
                        ]);
                    }

                    return { file: file.reference(scope, id) };
                },
            },
        },
    };
}
