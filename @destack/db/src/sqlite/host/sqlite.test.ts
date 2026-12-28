import { expect, onTestFinished, testOn } from "@destack/test";
import { testHost } from "@destack/test/host";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { present } from "@destack/schema";
import { socketChannel } from "../../channel/socket.ts";
import { bunSqliteChannels, openBunSqlite } from "./sqlite.ts";
import { setting } from "./test/setting.ts";

/** Test against SQLite alone, as the file tests its own connector. */
const onSqlite = testOn("sqlite");

/** The host the connections meet on. */
const HOST = testHost();

onSqlite("announce the commits of a file opened through a link", async () => {
    // reach one directory by a link
    const root = await HOST.files.makeTemporaryDirectory("destack-sqlite-link-");
    onTestFinished(() => HOST.files.remove(root, { recursive: true }));
    const directory = join(await HOST.files.realPath(root), "state");
    const link = join(root, "link");
    await HOST.files.mkdir(directory);
    await HOST.files.symlink(directory, link);

    // listen where the connections by the directory's own path meet
    const [name] = bunSqliteChannels(join(directory, "device.db"));
    const channel = socketChannel(present(name, "the log's channel"), HOST);
    const announced = Promise.withResolvers<unknown>();
    const listening = Promise.withResolvers<void>();
    onTestFinished(channel.listen({ receive: announced.resolve, resume: listening.resolve }));
    await listening.promise;

    // commit through the link
    const reference = pathToFileURL(join(link, "device.db")).href;
    const database = await openBunSqlite({ reference }, [setting], HOST);
    onTestFinished(() => database.close());
    await database.migrate([setting], { scope: "space-a" });
    await database.transaction((transaction) =>
        transaction.insert(setting).values({ name: "theme", value: "dark" }).execute(),
    );

    expect(await announced.promise).toEqual({ kind: "commit", tables: ["__destack_stamps"] });
});
