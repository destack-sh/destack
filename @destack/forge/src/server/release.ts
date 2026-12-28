import {
    LATEST_CHANNEL,
    type MethodCallOf,
    type NextOf,
    type ObjectServer,
    type ResultOf,
} from "@destack/object";
import { Vocabulary } from "@destack/resource";
import { canonicalize, Version } from "@destack/schema";
import { ForgeError } from "../error/index.ts";
import { Forge } from "./forge.ts";
import { type Candidate, channel, packageObject, release } from "@destack/registry/object";

/** Serve releases. */
export const releaseServer: ObjectServer<typeof release> = {
    methods: { create, deprecate, yank },
};

/** Insert a release of an unused version, or answer this image's. */
async function create(
    context: MethodCallOf<typeof release, "create">,
    next: NextOf<typeof release, "create">,
): Promise<ResultOf<typeof release, "create">> {
    // answer the release this image published at its version
    const { parent: _parent, ...packed } = context.input;
    const published = await existing(context, packed);

    return published ?? (await insert(context, next, packed));
}
/** Insert a release of a version after the newest, advancing the vocabulary. */
async function insert(
    context: MethodCallOf<typeof release, "create">,
    next: NextOf<typeof release, "create">,
    packed: Candidate,
): Promise<ResultOf<typeof release, "create">> {
    // require the next version before planning and advancing the vocabulary
    await requireNextVersion(context, packed);
    await advance(context, packed);

    // insert the release, its archive as the stored tarball and its listing
    const { archive } = packed;
    const archived = archive === undefined ? {} : { npm: archive.listed, tarball: archive.tarball };

    return await next(context.with({ input: { ...context.input, ...archived } }));
}
/** Read the release of the image's version, refusing one of another image or a yanked one. */
async function existing(
    context: MethodCallOf<typeof release, "create">,
    packed: Candidate,
): Promise<ResultOf<typeof release, "create"> | undefined> {
    // read the release of the version
    const [taken] = await context.read(release).findMany({
        where: { parent: { id: context.input.parent.id }, version: packed.version },
        limit: 1,
    });

    // refuse another image's release
    if (taken !== undefined && taken.image !== packed.image) {
        throw ForgeError.of(
            "RELEASE_EXISTS",
            `release '${packed.version}' of '${context.input.parent.id}' already exists: another image published it`,
        );
    } else if (taken !== undefined && taken.yankedAt !== null) {
        throw ForgeError.of(
            "RELEASE_EXISTS",
            `release '${packed.version}' of '${context.input.parent.id}' already exists: it is yanked`,
        );
    }

    return taken;
}
/** Deprecate a release with the warning installers show, or withdraw its deprecation. */
async function deprecate(
    context: MethodCallOf<typeof release, "deprecate">,
): Promise<ResultOf<typeof release, "deprecate">> {
    return context.update({ deprecation: context.input.message });
}
/** Yank a release from new installs, or restore it, moving the channels on it to match. */
async function yank(
    context: MethodCallOf<typeof release, "yank">,
): Promise<ResultOf<typeof release, "yank">> {
    // read the package's other unyanked releases, newest first, and its channels
    const target = context.target;
    const parent = { id: target.parent.id };
    const kept = await context.read(release).findMany({
        where: { parent, id: { ne: target.id }, yankedAt: { isNull: true } },
    });
    const newest = kept.toSorted((left, right) => Version.compare(right.version, left.version));
    const channels = await context.read(channel).findMany({ where: { parent } });

    // move each channel on a yanked release to the newest older one, latest to the newest, else delete it
    const older = newest.find((each) => Version.compare(each.version, target.version) < 0);
    const moved = context.input.isYanked
        ? channels
              .filter((each) => each.release.id === target.id)
              .map((each) => {
                  const next = older ?? (each.name === LATEST_CHANNEL ? newest[0] : undefined);

                  return next === undefined
                      ? channel.call("delete", { id: each.id })
                      : channel.call("update", { id: each.id, release: { id: next.id } });
              })
        : [];

    // point latest at a restored release while the package has none
    const isLatest = channels.some((each) => each.name === LATEST_CHANNEL);
    const restored =
        context.input.isYanked || isLatest
            ? []
            : [
                  channel.call("create", {
                      parent,
                      name: LATEST_CHANNEL,
                      release: { id: target.id },
                  }),
              ];

    // mark the release, then move the channels its yank or restore changes
    const updated = await context.update({
        yankedAt: context.input.isYanked ? (target.yankedAt ?? context.now) : null,
    });
    await context.mutate(context.self, [...moved, ...restored]);

    return updated;
}
/** Refuse a version before the package's newest release. */
async function requireNextVersion(
    context: MethodCallOf<typeof release, "create">,
    packed: Candidate,
): Promise<void> {
    // order every version after the newest release, dev builds in any order among themselves
    const latest = await Forge.newest(context.input.parent.id, context);
    if (latest !== undefined && Version.compare(packed.version, latest) < 0) {
        throw ForgeError.of(
            "VERSION_BLOCKED",
            `cannot publish release '${packed.version}': precedes '${latest}', and releases publish in version order`,
        );
    }
}
/** Advance the package's vocabulary, provided declarations, role and look to a release. */
async function advance(
    context: MethodCallOf<typeof release, "create">,
    packed: Candidate,
): Promise<void> {
    // read the package's vocabulary
    const parentId = context.input.parent.id;
    const owner = await context.read(packageObject).findFirst({ where: { id: parentId } });
    if (owner === undefined) {
        throw new TypeError(`release package is missing: '${parentId}'`);
    }

    // plan the declarations, refusing a plan that breaks the terms
    Vocabulary.plan(owner.vocabulary, packed.declarations);

    // collect what its declarations provide, each once
    const provides = new Map(
        packed.declarations
            .flatMap((declaration) => declaration.provides ?? [])
            .map((each) => [canonicalize(each), each]),
    );

    // advance the package to the release
    await context.mutate(context.caller, [
        packageObject.call("advance", {
            id: parentId,
            vocabulary: Vocabulary.advance(owner.vocabulary, packed.declarations, packed.version),
            provides: [...provides.values()],
            role: packed.role,
            title: packed.presentation?.title ?? null,
            description: packed.presentation?.description ?? null,
            icon: packed.presentation === null ? null : { icon: packed.presentation.icon },
            color: packed.presentation?.color ?? null,
        }),
    ]);
}
