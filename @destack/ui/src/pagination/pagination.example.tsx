import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import {
    Pagination,
    PaginationContent,
    PaginationEllipsis,
    PaginationItem,
    PaginationLink,
    PaginationNext,
    PaginationRange,
    PaginationPrevious,
} from "./pagination.tsx";

/** The pages of a long note list, on its second page. */
export const paginationSecondPage = defineScenario({
    of: Pagination,
    name: "secondPage",
    description: t`The pages of a long note list, on its second page.`,
    render: () => (
        <Pagination>
            <PaginationContent>
                <PaginationItem>
                    <PaginationPrevious href="?page=1" />
                </PaginationItem>
                <PaginationItem>
                    <PaginationLink href="?page=1">1</PaginationLink>
                </PaginationItem>
                <PaginationItem>
                    <PaginationLink href="?page=2" active>
                        2
                    </PaginationLink>
                </PaginationItem>
                <PaginationItem>
                    <PaginationEllipsis />
                </PaginationItem>
                <PaginationItem>
                    <PaginationNext href="?page=3" />
                </PaginationItem>
            </PaginationContent>
        </Pagination>
    ),
});

/** The pages of a long search, the sixth current. */
export const paginationSearchPages = defineScenario({
    of: PaginationRange,
    name: "searchPages",
    description: t`The pages of a long search, the sixth current.`,
    render: () => (
        <Pagination>
            <PaginationRange count={20} defaultPage={6} href={(page) => `?page=${page}`} />
        </Pagination>
    ),
});

/** The first page of a search, with no way back. */
export const paginationFirstPageDisabled = defineScenario({
    of: Pagination,
    name: "firstPageDisabled",
    description: t`The first page of a search, with no way back.`,
    render: () => (
        <Pagination>
            <PaginationRange count={20} defaultPage={1} href={(page) => `?page=${page}`} />
        </Pagination>
    ),
});

/** A note list's pages, the third set on its own. */
export const paginationLinkDefault = defineScenario({
    of: PaginationLink,
    name: "default",
    description: t`A note list's pages, the third set on its own.`,
    render: (properties) => (
        <Pagination>
            <PaginationContent>
                <PaginationItem>
                    <PaginationLink href="?page=2">2</PaginationLink>
                </PaginationItem>
                <PaginationItem>
                    <PaginationLink href="?page=3" {...properties}>
                        3
                    </PaginationLink>
                </PaginationItem>
            </PaginationContent>
        </Pagination>
    ),
});
