import { Icon } from "@destack/ui/icon";
import { Button } from "@destack/ui/button";
import caretDown from "@destack/icon/phosphor/caret-down";
import { ButtonGroup } from "@destack/ui/button-group";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "@destack/ui/dropdown-menu";
import { useActions } from "@destack/view";

import { copyPage } from "../layout/action";
import { origin } from "../content/site";
import type { PageSource } from "../content/source";

/** Offer the page as Markdown: copy it, view it, or open it in an assistant. */
export function SourceActions(properties: { readonly source: PageSource }) {
    // ask an assistant to read the page's Markdown
    const actions = useActions();
    const prompt = () => {
        const address = new URL(properties.source.markdownRoute, origin).href;

        return encodeURIComponent(`Read ${address} so I can ask questions about it.`);
    };

    return (
        <ButtonGroup aria-label="Page formats">
            <Button
                variant="outline"
                onClick={(event) =>
                    actions.start(copyPage, event.currentTarget, { format: "markdown" })
                }
            >
                Copy page
            </Button>
            <DropdownMenu>
                <DropdownMenuTrigger
                    render={(attributes) => <Button isIconOnly {...attributes} variant="outline" />}
                    aria-label="More page formats"
                >
                    <Icon icon={caretDown} />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={properties.source.markdownRoute}
                                type="text/markdown"
                                target="_blank"
                                rel="alternate noopener"
                            />
                        )}
                    >
                        View as Markdown
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={properties.source.textRoute}
                                type="text/plain"
                                target="_blank"
                                rel="alternate noopener"
                            />
                        )}
                    >
                        View as plain text
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={`https://claude.ai/new?q=${prompt()}`}
                                target="_blank"
                                rel="noopener"
                            />
                        )}
                    >
                        Open in Claude
                    </DropdownMenuItem>
                    <DropdownMenuItem
                        render={(item) => (
                            <a
                                {...item}
                                href={`https://chatgpt.com/?q=${prompt()}`}
                                target="_blank"
                                rel="noopener"
                            />
                        )}
                    >
                        Open in ChatGPT
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        </ButtonGroup>
    );
}
