import { principal, through } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { argument, Localization, plural, SOURCE_LOCALE, t } from "@destack/locale";
import {
    checkpoint,
    defineObject,
    field,
    ObjectConnectionState,
    ObjectError,
    presentable,
    revision,
    tracked,
} from "@destack/object";
import { ObjectRemote, Observable, Subscription } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Place } from "@destack/object";
import { JsonValue, present } from "@destack/schema";
import { LogPosition } from "@destack/db";
import { Scope, SyncError } from "@destack/sync";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { testHost } from "@destack/test/host";
import { destackTheme } from "@destack/theme/declare";
import { ActionHost, ActionRegistry, IconSpriteDocument, Outlet, place } from "@destack/view";
import { defineRoute, defineView } from "@destack/view/declare";
import { renderView, testMount, testWorld } from "@destack/view/test";
import { History, HistoryList, HistoryPreview } from "./history.tsx";

/** The space of the note. */
const SPACE = "space-01996ab0-0000-7000-8000-00000000f002";

/** The note's identifier. */
const NOTE = "note-01996ab0-0000-7000-8000-000000000001";

/** A note with a history. */
const note = defineObject(
    {
        name: "note",
        plural: "notes",
        title: t`${plural(argument("count"), { one: "note", other: "notes" })}`,
        scope: [principal.space],
        fields: {
            /** The title. */
            title: field.string().labeled(t.context("label")`title`),
        },
        access: {
            permissions: { read: through("scope", "read"), write: through("scope", "write") },
        },
        traits: [tracked({ by: "write" }), presentable({ title: "title" })],
    },
    (method) => ({ update: method.update({ permission: "write" }) }),
);

/** A view of the note's versions. */
const notebook = defineView({
    name: "main",
    title: t.context("title")`Notes`,
    objects: [note, revision, checkpoint],
    routes: [
        defineRoute("/note", {
            title: t.context("title")`Note`,
            component: async () => ({
                default: () => (
                    <div ref={place(() => Place.current(note.reference(SPACE, NOTE)))}>
                        <History object={note} reference={note.reference(SPACE, NOTE)}>
                            <HistoryPreview object={note}>
                                {(version) => <p>{version().title}</p>}
                            </HistoryPreview>
                            <HistoryList />
                        </History>
                    </div>
                ),
            }),
        }),
    ],
    component: async () => ({ default: () => <Outlet view={notebook} /> }),
});

/** Show the note at its first version, whose answers the test gives one by one. */
async function openHistory() {
    // open a device with three named versions
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const objects = { note, revision, checkpoint };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    await DeviceReplica.migrate(storage.database, SPACE, objects);
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const person = principal.user.reference(
        Scope.universe.id,
        "user-01996ab0-0000-7000-8000-000000000003",
    );
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: SPACE,
        caller: person,
        remote: { ...ObjectRemote.unanswered(), connection, types: async () => [] },
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    await new TestAccess(storage.database, environment).replicateScope(
        principal.space.reference(Scope.universe.id, SPACE),
        principal.space,
    );
    const start = await storage.database.log.position();
    const names = ["Draft", "Review", "Final"];
    const versions = names.map((title, index) => ({
        id: `checkpoint-01996ab0-0000-7000-8000-00000000000${index}`,
        scope: SPACE,
        createdAt: index,
        position: { ...start, sequence: index + 1 },
        title,
    }));
    const named = new Observable(versions);
    vi.spyOn(client.$source, "rows").mockImplementation((object) =>
        object.name === "checkpoint"
            ? Subscription.from({
                  ready: Promise.resolve(),
                  read: async () => named.value,
                  latest: () => undefined,
                  close: async () => undefined,
                  watch: async function* (signal) {
                      for await (const value of named.watch(signal)) {
                          yield { value, position: start, isComplete: true };
                      }
                  },
              })
            : Subscription.once(Promise.resolve([]), start),
    );

    // answer each version once the test lets it
    const answers = new Map(names.map((name) => [name, Promise.withResolvers<void>()]));
    const answer = (name: string) => present(answers.get(name), `the answer '${name}'`).resolve();
    const refuse = (name: string) =>
        present(answers.get(name), `the answer '${name}'`).reject(
            SyncError.of("SOURCE_UNREACHABLE", "could not reach source 'space'"),
        );
    vi.spyOn(client, "$ask").mockImplementation(async (_object, _name, input) => {
        const at = LogPosition.parse(JsonValue.object(input)["at"]);
        const title = present(names[at.sequence - 1], "the version read");
        await answers.get(title)?.promise;

        return { items: [{ id: NOTE, scope: SPACE, title }], cursor: null };
    });

    // show the versions, restoring into a list
    const clients = new Map([[SPACE, client]]);
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        { open: ActionHost.closed, clients, scope: SPACE, person, installation: "installation-1" },
        attaching.signal,
    );
    const restored: unknown[] = [];
    onTestFinished(
        actions.handle(note.reverter(), {
            run: ({ values }) => {
                restored.push(LogPosition.parse(values["at"]).sequence);
            },
        }),
    );
    const { url } = tab.navigation.currentEntry;
    tab.navigation.assign(new URL(`/note?version=${versions[0]?.id}`, url).href);
    const element = document.createElement("main");
    document.body.append(element);
    onTestFinished(() => element.remove());
    const mount = testMount(null, clients);
    onTestFinished(
        renderView(() => <Outlet view={notebook} />, element, {
            package: import.meta.destack.package,
            actions,
            theme: destackTheme,
            sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
            mount,
            localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
            environment: { ...tab, scheduler: testHost().scheduler },
        }),
    );
    const read = () => ({
        shown: element.querySelector("[data-slot=async-show]")?.textContent,
        isBusy: element.querySelector("[data-slot=async-show]")?.getAttribute("aria-busy"),
        selected: element.querySelector("[role=option][aria-selected=true]")?.textContent,
    });
    const arrive = (title: string) =>
        named.set([
            ...versions.map((version) => ({ ...version })),
            {
                id: "checkpoint-01996ab0-0000-7000-8000-000000000009",
                scope: SPACE,
                createdAt: versions.length,
                position: { ...start, sequence: versions.length + 1 },
                title,
            },
        ]);
    const press = (name: string) =>
        [...element.querySelectorAll<HTMLElement>("[role=option]")]
            .find((each) => each.textContent === name)
            ?.click();
    answer("Draft");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Draft", isBusy: null, selected: "Draft" }),
    );

    return { actions, read, press, arrive, answer, refuse, restored, element, connection };
}

test("show a version until the next one answers", async () => {
    // mark the next version at once
    const { read, press, answer } = await openHistory();
    press("Review");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Draft", isBusy: "true", selected: "Review" }),
    );

    // skip it for the last one
    press("Final");
    answer("Review");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Draft", isBusy: "true", selected: "Final" }),
    );
    answer("Final");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Final", isBusy: null, selected: "Final" }),
    );
});

test("add versions beside an open preview", async () => {
    // add a version while an older one shows
    const { read, arrive, element } = await openHistory();
    const names = () =>
        [...element.querySelectorAll("[role=option]")].map((each) => each.textContent);
    const shown = element.querySelector("[data-slot=history-preview] p");
    expect(names()).toEqual(["Current version", "Final", "Review", "Draft"]);
    arrive("Sent");
    await vi.waitFor(() =>
        expect(names()).toEqual(["Current version", "Sent", "Final", "Review", "Draft"]),
    );

    expect(element.querySelector("[data-slot=history-preview] p")).toBe(shown);
    expect(read()).toEqual({ shown: "Draft", isBusy: null, selected: "Draft" });
});

test("restore the version the banner names", async () => {
    // restore the next version while it loads
    const { read, press, element, restored } = await openHistory();
    press("Review");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Draft", isBusy: "true", selected: "Review" }),
    );
    const banner = present(element.querySelector("[data-slot=banner]"), "the banner");
    const title = banner.querySelector("[data-slot=banner-description]")?.textContent;
    banner.querySelector("button")?.click();
    await vi.waitFor(() => expect(restored).toEqual([2]));

    expect(title).toBe("Thursday, January 1, 1970, Review");
});

test("stay at a version that fails to restore", async () => {
    // refuse to restore, and listen for what the page tells
    const { actions, element, read } = await openHistory();
    const refused = ObjectError.of("CALL_BLOCKED", "cannot restore: locked");
    onTestFinished(
        actions.handle(note.reverter(), {
            run: () => {
                throw refused;
            },
        }),
    );
    const told: string[] = [];
    onTestFinished(actions.report(({ kind }) => void told.push(kind)));

    // restore the version the banner names
    const banner = present(element.querySelector("[data-slot=banner]"), "the banner");
    banner.querySelector("button")?.click();
    await vi.waitFor(() => expect(told).toEqual(["failed"]));

    expect(read()).toEqual({ shown: "Draft", isBusy: null, selected: "Draft" });
});

test("say that a version failed", async () => {
    // choose a version whose read fails
    const { read, press, answer, refuse } = await openHistory();
    press("Review");
    refuse("Review");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Something went wrong", isBusy: null, selected: "Review" }),
    );

    // show the next one
    press("Final");
    answer("Final");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Final", isBusy: null, selected: "Final" }),
    );
});

test("say that a version is offline", async () => {
    // choose a version the home no longer answers
    const { read, press, connection } = await openHistory();
    const outage = SyncError.of(
        "CONNECTION_UNAVAILABLE",
        "connection 'space' is unavailable: the network is down",
    );
    connection.set(ObjectConnectionState.offline(outage));
    press("Review");
    const offline = "OfflineThis shows once you are back online.";
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: offline, isBusy: null, selected: "Review" }),
    );

    // go back to the one before
    press("Draft");
    await vi.waitFor(() =>
        expect(read()).toEqual({ shown: "Draft", isBusy: null, selected: "Draft" }),
    );
});
