import { t } from "@destack/locale";
import { defineScenario } from "@destack/package/declare";
import { Button } from "../button/index.ts";
import { createSignal, Show } from "@destack/view";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "./alert-dialog.tsx";

/** A confirmation before a notebook and its notes are deleted. */
export const alertDialogDeleteNotebook = defineScenario({
    of: AlertDialog,
    name: "deleteNotebook",
    description: t`A confirmation before a notebook and its notes are deleted.`,
    render: () => {
        const [isDeleted, setDeleted] = createSignal(false);

        return (
            <Show when={!isDeleted()} fallback={<p role="status">Trips deleted</p>}>
                <AlertDialog>
                    <AlertDialogTrigger
                        render={(attributes) => <Button {...attributes} variant="destructive" />}
                    >
                        Delete notebook
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                        <AlertDialogHeader>
                            <AlertDialogTitle>Delete Trips?</AlertDialogTitle>
                            <AlertDialogDescription>
                                The notebook and its 12 notes are deleted for everyone.
                            </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                            <AlertDialogAction
                                variant="destructive"
                                onClick={() => setDeleted(true)}
                            >
                                Delete
                            </AlertDialogAction>
                        </AlertDialogFooter>
                    </AlertDialogContent>
                </AlertDialog>
            </Show>
        );
    },
});

/** The confirmation to delete a notebook open over the page. */
export const alertDialogDeleteNotebookOpen = defineScenario({
    of: AlertDialog,
    name: "deleteNotebookOpen",
    description: t`The confirmation to delete a notebook open over the page.`,
    render: (properties) => (
        <AlertDialog {...properties}>
            <AlertDialogTrigger
                render={(attributes) => <Button {...attributes} variant="destructive" />}
            >
                Delete notebook
            </AlertDialogTrigger>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Delete Trips?</AlertDialogTitle>
                    <AlertDialogDescription>
                        The notebook and its 12 notes are deleted for everyone.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel>Cancel</AlertDialogCancel>
                    <AlertDialogAction variant="destructive">Delete</AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    ),
    when: [
        {
            set: {
                defaultOpen: true,
            },
        },
    ],
});
