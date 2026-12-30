import { Caller, Contact, principal } from "@destack/access";
import { TestAccess } from "@destack/access/test";
import { TestDatabase } from "@destack/db/test";
import { space } from "@destack/account/object";
import { testHost } from "@destack/test/host";
import { IconSprite } from "@destack/icon";
import { IconLibrary } from "@destack/icon/library";
import { Localization, SOURCE_LOCALE } from "@destack/locale";
import { ObjectConnectionState, relationship, role } from "@destack/object";
import { ObjectRemote } from "@destack/object/client";
import { DeviceReplica } from "@destack/object/device";
import { Scope, SyncError } from "@destack/sync";

import { Observable } from "@destack/object/client";
import { expect, onTestFinished, test, vi } from "@destack/test";
import { destackTheme } from "@destack/theme/declare";
import { ActionHost, ActionRegistry, IconSpriteDocument } from "@destack/view";
import { ObjectPath } from "@destack/view/declare";
import { renderView, stubPopovers, testMount, testWorld } from "@destack/view/test";
import { Toaster } from "../toast/index.ts";
import { article } from "../test/wiki.ts";
import { ObjectAccess } from "./object-share.tsx";

/** The space of the article. */
const SPACE = "space-01996ab0-0000-7000-8000-00000000f002";

test("copy the address once the home is offline", async () => {
    // open an article on a device whose home confirms the person alone
    const { simulation, tab } = testWorld();
    const environment = simulation.environment("view");
    const objects = { article, relationship, role, space };
    const storage = await TestDatabase.create(DeviceReplica.tables(objects), { environment });
    await DeviceReplica.migrate(storage.database, SPACE, objects);
    const connection = new Observable<ObjectConnectionState>(ObjectConnectionState.online);
    const person = Contact.subject(Contact.email("anna@example.test"));
    const client = await DeviceReplica.open({
        environment,
        database: storage.database,
        objects,
        scope: SPACE,
        caller: person,
        remote: {
            ...ObjectRemote.unanswered(),
            connection,
            caller: async () => Caller.of(person),
            types: async () => [],
        },
    });
    onTestFinished(async () => {
        await client.$close();
        await storage.close();
    });
    await new TestAccess(storage.database, environment).replicateScope(
        principal.space.reference(Scope.universe.id, SPACE),
        principal.space,
    );
    const row = await client.article.create({ title: "Roadmap" }).predicted;

    // show who has access
    stubPopovers();
    const clients = new Map([[SPACE, client]]);
    const actions = new ActionRegistry();
    const attaching = new AbortController();
    onTestFinished(() => attaching.abort());
    actions.attach(
        { open: ActionHost.closed, clients, scope: SPACE, person, installation: "installation-1" },
        attaching.signal,
    );
    const element = document.createElement("main");
    document.body.append(element);
    onTestFinished(() => element.remove());
    onTestFinished(
        renderView(
            () => (
                <Toaster>
                    <ObjectAccess object={article} row={row} />
                </Toaster>
            ),
            element,
            {
                package: import.meta.destack.package,
                actions,
                theme: destackTheme,
                sprite: new IconSprite(new IconLibrary([]), new IconSpriteDocument(document)),
                mount: testMount(null, clients),
                localization: () => Localization.of(SOURCE_LOCALE, [], { timeZone: "UTC" }),
                environment: { ...tab, scheduler: testHost().scheduler },
            },
        ),
    );
    const written: string[] = [];
    const { clipboard } = navigator;
    onTestFinished(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    });
    Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { writeText: (text: string) => Promise.resolve(void written.push(text)) },
    });
    const copy = () =>
        [...element.querySelectorAll("button")].find((each) => each.textContent === "Copy link");
    const read = () => ({
        titles: [...element.querySelectorAll("h3")].map((each) => each.textContent),
        lines: [...element.querySelectorAll("[data-slot=section-empty]")].map(
            (each) => each.textContent,
        ),
        isDisabled: copy()?.disabled,
    });

    // show every title at once, and copy nothing yet
    const titles = ["Who has access", "Inherited access", "General access"];
    await vi.waitFor(() => expect(read()).toEqual({ titles, lines: [], isDisabled: true }));

    // say so in each group once the home is offline, and copy the address
    const line = "This shows once you are back online.";
    const outage = SyncError.of(
        "CONNECTION_UNAVAILABLE",
        "connection 'space' is unavailable: the network is down",
    );
    connection.set(ObjectConnectionState.offline(outage));
    await vi.waitFor(() =>
        expect(read()).toEqual({ titles, lines: [line, line, line], isDisabled: false }),
    );
    copy()?.click();
    const address = new URL(
        ObjectPath.of(article.reference(SPACE, row.id)),
        document.location.origin,
    );
    await vi.waitFor(() => expect(written).toEqual([address.href]));
});
