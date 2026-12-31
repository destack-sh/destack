import { type AccessContext, InstallationId, principal } from "@destack/access";
import * as accountObject from "@destack/account/object";
import { Failure } from "@destack/error";
import { installation } from "@destack/installation/object";
import type { PackageId, PackageVersion } from "@destack/package";
import { BuildManifest } from "@destack/package/manifest";
import { nth } from "@destack/schema";
import { Subject } from "@destack/sync";
import type { Space } from "../space/space.ts";

/** The Home of a space, and the Homes that decide in it. */
export class Home {
    /** The space. */
    readonly #space: Space;

    /** Open the Home of a space. */
    constructor(space: Space) {
        this.#space = space;
    }

    /** Read the published release that Home runs, absent for a build or another installation. */
    async release(subject: Subject): Promise<PackageVersion | undefined> {
        // read the image Home runs
        const space = this.#space;
        const snapshot = space.database.snapshot();
        const found = await this.#installation(subject);
        const image =
            found === undefined ? undefined : await space.running(snapshot, found.packageId, found);
        if (found === undefined || image === undefined) {
            return undefined;
        }

        // require a shipped image or the publisher's release, stating none while the registry is away
        const { cache, distribution, scope } = space.machine;
        const isPublished =
            distribution.images.has(image) ||
            (await cache.isPublished(found.packageId, image).catch((error: unknown) => {
                if (!Failure.isTransient(Failure.of(error))) {
                    throw error;
                }
                scope.log.warn("destack.home.release.unavailable", {
                    "destack.space.id": space.id,
                });

                return false;
            }));
        if (!isPublished) {
            return undefined;
        }
        const { root } = await space.builds.image(image);

        return BuildManifest.package(await space.builds.get(root));
    }

    /** Report whether a caller is Home of this space or of its person's own, as published. */
    async isDecider(caller: AccessContext): Promise<boolean> {
        // require Home of this space, or of the person's own
        const space = this.#space;
        const actor = nth(caller.actors, 0);
        const person = caller.subject;
        if (!principal.user.is(person) || !(await this.#isHome(actor))) {
            return false;
        }
        const own = accountObject.Account.home(accountObject.Account.personal(person.id));
        const expected = await this.#packageId();

        // read the release from this space's rows, any build in the person's own space
        if (actor.scope === space.id) {
            const running =
                space.id === own
                    ? (await this.#installation(actor))?.packageId
                    : (await this.release(actor))?.id;

            return running !== undefined && running === expected;
        }
        // read it as the person's own space states it
        else {
            const release = caller.credential?.release;

            return actor.scope === own && release !== undefined && release.id === expected;
        }
    }

    /** Read the package that the universe installs as Home, absent for a space without one. */
    async #packageId(): Promise<PackageId | undefined> {
        const { database, id } = this.#space;
        const { installations } = await accountObject.Space.read(database.snapshot(), id);

        return installations.find(({ name }) => name === accountObject.HOME_INSTALLATION)
            ?.packageId;
    }

    /** Read the row of this space's Home, absent for another installation. */
    async #installation(subject: Subject) {
        const { database, id } = this.#space;
        const isOwn = subject.scope === id && (await this.#isHome(subject));

        return isOwn
            ? await database
                  .snapshot()
                  .read(installation.table)
                  .findFirst({ where: { id: installation.identifier(subject.id) } })
            : undefined;
    }

    /** Report whether a subject is the installation of Home in its space. */
    async #isHome(subject: Subject): Promise<boolean> {
        // compute the installation of Home in the subject's space
        if (!principal.installation.is(subject)) {
            return false;
        }
        const { HOME_INSTALLATION } = accountObject;
        const { crypto } = this.#space.machine.environment;
        const home = await InstallationId.of({ id: subject.scope }, HOME_INSTALLATION, crypto);

        return subject.id === home;
    }
}
