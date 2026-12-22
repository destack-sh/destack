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
