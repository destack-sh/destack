import { LATEST_CHANNEL, type MethodContextOf, type NextOf, type ResultOf } from "@destack/object";
import { channel, release } from "@destack/registry/object";
import type { Identifier } from "@destack/schema";
import { ForgeError } from "../error/index.ts";

/** Implement channels: pointing only at unyanked releases, and keeping latest while any is left. */
export function implementChannel(): typeof channel {
    return channel.implement({ methods: { create, update, delete: remove } });
}

/** Create a channel, or move an existing one, at an unyanked release. */
async function create(
    context: MethodContextOf<typeof channel, "create">,
    next: NextOf<typeof channel, "create">,
): Promise<ResultOf<typeof channel, "create">> {
    await requireUnyanked(context, context.input.release.id);

    return await next(context);
}

/** Move a channel to an unyanked release. */
async function update(
    context: MethodContextOf<typeof channel, "update">,
    next: NextOf<typeof channel, "update">,
): Promise<ResultOf<typeof channel, "update">> {
    // check the release it moves to, if any
    const moved = context.input.release;
    if (moved !== undefined) {
        await requireUnyanked(context, moved.id);
    }

    return await next(context);
}

/** Delete a channel, refusing latest while its package has a release new installs take. */
async function remove(
    context: MethodContextOf<typeof channel, "delete">,
    next: NextOf<typeof channel, "delete">,
): Promise<ResultOf<typeof channel, "delete">> {
    // read whether the package has an unyanked release
    const { name, parent } = context.target;
    const [kept] = await context.read(release).findMany({
        where: { parent: { id: parent.id }, yankedAt: { isNull: true } },
        limit: 1,
    });

    // refuse deleting latest while it has one
    if (name === LATEST_CHANNEL && kept !== undefined) {
        throw ForgeError.of(
            "CHANNEL_BLOCKED",
            `cannot delete channel '${LATEST_CHANNEL}': its package has releases`,
        );
    }

    return await next(context);
}

/** Refuse pointing a channel at a yanked release, which new installs never take. */
async function requireUnyanked(
    context: Pick<MethodContextOf<typeof channel, "create">, "read">,
    id: Identifier<"release">,
): Promise<void> {
    // read the release, leaving a missing one to the reference's own check
    const [pointed] = await context.read(release).findMany({ where: { id }, limit: 1 });
    if (pointed !== undefined && pointed.yankedAt !== null) {
        throw ForgeError.of(
            "CHANNEL_BLOCKED",
            `cannot point a channel at release '${pointed.version}': it is yanked`,
        );
    }
}
