import { defineScenario } from "@destack/scenario";
import { For } from "@destack/view";
import { Button } from "../button/index.ts";
import { Header, HeaderActions } from "../header/index.ts";
import {
    Breadcrumb,
    BreadcrumbEllipsis,
    BreadcrumbItem,
    BreadcrumbLink,
    BreadcrumbList,
    BreadcrumbPage,
    BreadcrumbSeparator,
} from "./breadcrumb.tsx";

/** The trail from a notebook to one of its notes. */
export const breadcrumbNoteTrail = defineScenario({
    of: Breadcrumb,
    name: "noteTrail",
    render: () => (
        <Breadcrumb>
            <BreadcrumbList>
                <BreadcrumbItem>
                    <BreadcrumbLink href="/notebooks">Notebooks</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                    <BreadcrumbLink href="/notebooks/trips">Trips</BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator />
                <BreadcrumbItem>
                    <BreadcrumbPage>Lisbon</BreadcrumbPage>
                </BreadcrumbItem>
            </BreadcrumbList>
        </Breadcrumb>
    ),
});

/** A short trail in a header, a button at the row's end. */
export const breadcrumbHeader = defineScenario({
    of: Breadcrumb,
    name: "header",
    render: () => (
        <div style={{ width: "360px" }}>
            <Header>
                <Breadcrumb>
                    <BreadcrumbList>
                        <BreadcrumbItem>
                            <BreadcrumbPage>Settings</BreadcrumbPage>
                        </BreadcrumbItem>
                    </BreadcrumbList>
                </Breadcrumb>
                <button type="button" style={{ width: "24px" }}>
                    +
                </button>
            </Header>
        </div>
    ),
});

/** A long trail in a narrow header, its middle steps in a menu beside the header's actions. */
export const breadcrumbLongTrail = defineScenario({
    of: Breadcrumb,
    name: "longTrail",
    render: () => (
        <div style={{ width: "360px" }}>
            <Header>
                <Breadcrumb>
                    <BreadcrumbList>
                        <BreadcrumbItem>
                            <BreadcrumbLink href="#notebooks">Notebooks</BreadcrumbLink>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem>
                            <BreadcrumbEllipsis />
                        </BreadcrumbItem>
                        <For each={["Trips", "Portugal", "Spring", "Lisbon"]}>
                            {(page) => (
                                <>
                                    <BreadcrumbSeparator />
                                    <BreadcrumbItem>
                                        <BreadcrumbLink href={`#${page}`}>{page}</BreadcrumbLink>
                                    </BreadcrumbItem>
                                </>
                            )}
                        </For>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem>
                            <BreadcrumbPage>Day two</BreadcrumbPage>
                        </BreadcrumbItem>
                    </BreadcrumbList>
                </Breadcrumb>
                <HeaderActions>
                    <Button variant="ghost" size="sm">
                        Share
                    </Button>
                </HeaderActions>
            </Header>
        </div>
    ),
});

/** One step above a long title in a header as narrow as a phone's: a back arrow in its place. */
export const breadcrumbShortTrail = defineScenario({
    of: Breadcrumb,
    name: "shortTrail",
    render: () => (
        <div style={{ width: "200px" }}>
            <Header>
                <Breadcrumb>
                    <BreadcrumbList>
                        <BreadcrumbItem>
                            <BreadcrumbLink href="#notebooks">Notebooks</BreadcrumbLink>
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem>
                            <BreadcrumbEllipsis />
                        </BreadcrumbItem>
                        <BreadcrumbSeparator />
                        <BreadcrumbItem>
                            <BreadcrumbPage>Day two in Lisbon</BreadcrumbPage>
                        </BreadcrumbItem>
                    </BreadcrumbList>
                </Breadcrumb>
                <HeaderActions>
                    <Button variant="ghost" size="sm">
                        Share
                    </Button>
                </HeaderActions>
            </Header>
        </div>
    ),
});
