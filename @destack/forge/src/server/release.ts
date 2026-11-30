import { type MethodContextOf, type NextOf, type ResultOf } from "@destack/object";
import { Vocabulary } from "@destack/resource";
import { Version } from "@destack/schema";
import { ForgeError } from "../error/index.ts";
import { Forge } from "./forge.ts";
import { LATEST_TAG, type Candidate, packageObject, release } from "@destack/registry/object";

/** Implement releases. */
export function implementRelease(): typeof release {
    return release.implement({
        methods: { create, resolve, deprecate, yank },
    });
}

/** Insert a release of an unused version, or answer this image's. */
async function create(
    context: MethodContextOf<typeof release, "create">,
    next: NextOf<typeof release, "create">,
): Promise<ResultOf<typeof release, "create">> {
    // answer the release this image published at its version
    const { parent: _parent, ...packed } = context.input;
    const published = await existing(context, packed);

    return published ?? (await insert(context, next, packed));
}
/** Insert a release of a version after the newest, advancing the vocabulary. */
async function insert(
    context: MethodContextOf<typeof release, "create">,
    next: NextOf<typeof release, "create">,
    packed: Candidate,
): Promise<ResultOf<typeof release, "create">> {
    // require the next version before planning and advancing the vocabulary
    await requireNextVersion(context, packed);
    await advance(context, packed);

    // insert the release
    return await next(context);
}
/** Read the release of the image's version, refusing one of another image or a yanked one. */
async function existing(
    context: MethodContextOf<typeof release, "create">,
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
/** Find a package's published release of a version, or its latest. */
async function resolve(
    context: MethodContextOf<typeof release, "resolve">,
): Promise<ResultOf<typeof release, "resolve">> {
    // take the package's latest version for latest, else the version given
    const { parentId, release: named } = context.input;
    const version =
        named === LATEST_TAG
            ? (await context.read(packageObject).findFirst({ where: { id: parentId } }))?.latest
            : named;

    // find the published release of the version, none before the package's first
    const [published] =
        version === undefined || version === null
            ? []
            : await context.read(release).findMany({
                  where: { parent: { id: parentId }, version, yankedAt: { isNull: true } },
              });
    if (published === undefined) {
        throw ForgeError.of("RELEASE_NOT_FOUND", `release '${named}' of '${parentId}' not found`);
    }

    return published;
}
/** Deprecate a release with the warning installers show, or withdraw its deprecation. */
async function deprecate(
    context: MethodContextOf<typeof release, "deprecate">,
): Promise<ResultOf<typeof release, "deprecate">> {
    return context.update({ deprecation: context.input.message });
}
/** Yank a release from new installs, or restore it, and move the package's latest to match. */
async function yank(
    context: MethodContextOf<typeof release, "yank">,
): Promise<ResultOf<typeof release, "yank">> {
    // read the versions left unyanked once this release is yanked or restored
    const target = context.target;
    const { isYanked } = context.input;
    const kept = await context.read(release).findMany({
        where: {
            parent: { id: target.parent.id },
            id: { ne: target.id },
            yankedAt: { isNull: true },
        },
    });
    const versions = [...kept.map((each) => each.version), ...(isYanked ? [] : [target.version])];

    // move the package's latest to the highest of them, none once every release is yanked
    const [latest] = versions.toSorted((left, right) => Version.compare(right, left));
    await context.mutate(context.caller, [
        packageObject.call("advance", { id: target.parent.id, latest: latest ?? null }),
    ]);

    return context.update({ yankedAt: isYanked ? (target.yankedAt ?? context.now) : null });
}
/** Refuse a version before the package's newest release. */
async function requireNextVersion(
    context: MethodContextOf<typeof release, "create">,
    packed: Candidate,
): Promise<void> {
    // order every version after the newest release, dev builds in any order among themselves
    const latest = await Forge.newest(context.input.parent.id, context);
    if (latest !== undefined && Version.compare(packed.version, latest) < 0) {
        throw ForgeError.of(
            "VERSION_BLOCKED",
            `cannot publish release '${packed.version}': it precedes '${latest}', and releases publish in version order`,
        );
    }
}
/** Advance the package's vocabulary, role, latest and look to a release. */
async function advance(
    context: MethodContextOf<typeof release, "create">,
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

    // advance the vocabulary to the release
    await context.mutate(context.caller, [
        packageObject.call("advance", {
            id: parentId,
            vocabulary: Vocabulary.advance(owner.vocabulary, packed.declarations, packed.version),
            role: packed.role,
            latest: packed.version,
            title: packed.presentation?.title ?? null,
            description: packed.presentation?.description ?? null,
            icon: packed.presentation === null ? null : { icon: packed.presentation.icon },
            color: packed.presentation?.color ?? null,
        }),
    ]);
}
