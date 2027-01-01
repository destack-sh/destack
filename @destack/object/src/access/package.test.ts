import {
    AccessContext,
    Caller,
    none,
    permission,
    PermissionSet,
    principal,
    relation,
} from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { argument, plural, t } from "@destack/locale";
import { PackageVersion } from "@destack/package";
import { Identifier, schema } from "@destack/schema";
import { type ObjectReference, RequestId, Scope, type Subject } from "@destack/sync";
import { expect, refusal, test } from "@destack/test";
import { favorite } from "../favorite/favorite.ts";
import { defineObject, definePackage, field } from "../index.ts";
import objectPackage from "../package.ts";
import { testIdentity, TestObjectStore } from "../test/index.ts";

/** The package of the notes. */
const NOTES = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c5",
    name: "@example/notes",
    version: "2026.9.0",
});

/** The package of the songs. */
const SONGS = PackageVersion.parse({
    id: "package-01996ab0-0000-7000-8000-0000000000c6",
    name: "@example/songs",
    version: "2026.9.0",
});

/** The space of the objects. */
const SPACE = principal.space.reference(
    Scope.universe.id,
    "space-01996ab0-0000-7000-8000-000000000331",
);

/** The person the app acts for. */
const ALICE = principal.user.reference(
    Scope.universe.id,
    schema.identifier("user").parse("user-01996ab0-0000-7000-8000-000000000110"),
);

/** The app of the notes. */
const APP = principal.installation.reference(
    SPACE.id,
    "installation-01996ab0-0000-7000-8000-000000000211",
);

/** The grant of the app. */
const GRANT = schema.identifier("grant").parse("grant-01996ab0-0000-7000-8000-0000000000cd");

/** Notes, which their owners read and write. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: { owner: field.reference(principal.user).caller() },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create() }),
    { package: NOTES },
);

/** Songs, which their owners read and write. */
const song = defineObject(
    {
        name: "song",
        plural: "songs",
        title: t`${plural(argument("count"), { one: "song", other: "songs" })}`,
        scope: [principal.space],
        fields: { owner: field.reference(principal.user).caller() },
        access: { permissions: { read: relation("owner"), write: relation("owner") } },
    },
    (method) => ({ create: method.create() }),
    { package: SONGS },
);

/** Pins on any object, each of the package of its target. */
const pin = defineObject(
    {
        name: "pin",
        plural: "pins",
        title: t`${plural(argument("count"), { one: "pin", other: "pins" })}`,
        scope: [principal.space],
        fields: {
            owner: field.reference(principal.user).caller(),
            target: field.reference(),
        },
        access: {
            package: "target-package-id",
            permissions: {
                read: relation("owner"),
                write: relation("owner"),
                list: permission("read"),
                manage: none(),
            },
            reserved: ["read", "write", "manage"],
        },
    },
    (method) => ({
        create: method.create(),
        update: method.update({ fields: ["target"] }),
        list: method.list(),
    }),
    { package: SONGS },
);

/** The notes as a package. */
const notesPackage = definePackage({ ...testIdentity, objects: [note] }, { package: NOTES });

/** The songs and the pins as a package. */
const songsPackage = definePackage({ ...testIdentity, objects: [song, pin] }, { package: SONGS });

/** Open a space where alice has a note and a song, and the notes app acts for her. */
async function openNotes() {
    const objects = await TestObjectStore.open({
        packages: [objectPackage, notesPackage, songsPackage],
        scope: SPACE,
        owners: [ALICE],
    });
    const { scope, store } = objects;
    await new TestAccess(objects.database, objects.environment).approve(APP);
    const alice = objects.as(ALICE.id);
    const owned = {
        note: note.reference(scope, (await alice.client(notesPackage).note.create({ scope })).id),
        song: song.reference(scope, (await alice.client(songsPackage).song.create({ scope })).id),
    };

    // act for her with everything of the notes package
    const context = {
        space: scope,
        home: [],
        account: undefined,
        installation: APP.id,
        package: NOTES.id,
    };
    const permissions = PermissionSet.grant({ space: [{ packageId: NOTES.id }] }, context).map(
        (entry) => entry.permission,
    );
    const as = (subject: Subject) =>
        AccessContext.of(
            { ...Caller.onBehalfOf(subject, APP), grants: [GRANT], permissions },
            objects.clock.now(),
        );
    const app = as(ALICE);

    // run one call as the app
    const run = (call: Parameters<typeof store.mutate>[1]["calls"][number]) =>
        refusal(store.mutate(app, { id: RequestId.create(objects.environment), calls: [call] }));

    return { objects, scope, store, alice, owned, as, app, run };
}

/** Write the refusal of a call outside the app's grant. */
const outside = (name: string, target: string) => [
    "FORBIDDEN",
    "GRANT_DENIED",
    `'${name}' on ${target} is forbidden: outside grant '${GRANT}'`,
];

test("create only objects of the package", async () => {
    const { objects, scope, store, alice, owned, app, run } = await openNotes();
    await using _objects = objects;

    // pin a note and a song as the app, then the song as alice
    const id = Identifier.create("pin", objects.environment);
    const pinned = [
        await run(pin.call("create", { scope, target: owned.note })),
        await run(pin.call("create", { scope, id, target: owned.song })),
    ];
    await alice.client(songsPackage).pin.create({ scope, target: owned.song });

    // star the song as the app
    const star = Identifier.create("favorite", objects.environment);
    const starred = await run(favorite.call("create", { scope, id: star, object: owned.song }));

    // list the pins as the app and as alice
    const listed = await store.query(app, pin.call("list", { scope }));
    const every = await alice.client(songsPackage).pin.findMany({ scope });
    expect({
        pinned,
        starred,
        app: listed.items.map(({ target }) => target.id),
        alice: every.map(({ target }) => target.id).toSorted(),
    }).toEqual({
        pinned: ["done", outside("create", `pin '${id}'`)],
        starred: outside("create", `favorite '${star}'`),
        app: [owned.note.id],
        alice: [owned.note.id, owned.song.id].toSorted(),
    });
});

test("refuse to move a row to another package", async () => {
    const { objects, scope, alice, owned, run } = await openNotes();
    await using _objects = objects;
    const pins = alice.client(songsPackage).pin;
    const own = await pins.create({ scope, target: owned.note });
    const other = await pins.create({ scope, target: owned.song });
    const move = (id: typeof own.id, target: ObjectReference) =>
        run(pin.call("update", { scope, id, target }));

    // move a pin away from the notes, move one to them, and leave one on them
    const moved = [
        await move(own.id, owned.song),
        await move(other.id, owned.note),
        await move(own.id, owned.note),
    ];
    const after = await pins.findMany({ scope });
    expect({
        moved,
        after: Object.fromEntries(after.map(({ id, target }) => [id, target.id])),
    }).toEqual({
        moved: [outside("write", `pin '${own.id}'`), outside("write", `pin '${other.id}'`), "done"],
        after: { [own.id]: owned.note.id, [other.id]: owned.song.id },
    });
});

test("list no person's pins as itself", async () => {
    // pin a note as alice
    const { objects, scope, store, alice, owned, as, app } = await openNotes();
    await using _objects = objects;
    await alice.client(songsPackage).pin.create({ scope, target: owned.note });

    // list the pins as the app for alice, and as itself by the grant of its space
    const list = async (context: AccessContext) =>
        (await store.query(context, pin.call("list", { scope }))).items.map(
            ({ target }) => target.id,
        );
    expect({ alice: await list(app), itself: await list(as(SPACE)) }).toEqual({
        alice: [owned.note.id],
        itself: [],
    });
});
