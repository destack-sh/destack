import { expect, test } from "@destack/test";
import { Submission } from "./submission.ts";

/** A write answering each submit in order with a value, or refusing with an error. */
function writes(answers: readonly (string | Error)[]) {
    // answer each submit with the next answer, predicting its position
    let submits = 0;
    const submit = () => {
        const answer = answers[submits];
        submits += 1;

        return new Submission(
            Promise.resolve(`prediction ${submits}`),
            answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
        );
    };

    return { submit, submits: () => submits };
}

test("submit a refused write again once resolved", async () => {
    // refuse the first write, which the caller resolves
    const refusal = new Error("refused");
    const { submit, submits } = writes([refusal, "answer"]);
    const refusals: unknown[] = [];
    const submission = Submission.submit(submit, async (refused) => {
        refusals.push(refused);

        return true;
    });

    // expect the first prediction, the second write's answer, and one refusal to resolve
    expect([await submission.predicted, await submission, submits(), refusals]).toEqual([
        "prediction 1",
        "answer",
        2,
        [refusal],
    ]);
});

test("reject a refused write left unresolved", async () => {
    // refuse the write, which the caller leaves
    const refusal = new Error("refused");
    const { submit, submits } = writes([refusal, "answer"]);
    const submission = Submission.submit(submit, async () => false);
    const rejection = await Promise.resolve(submission).then(
        () => undefined,
        (error: unknown) => error,
    );

    // expect its refusal, without a second write
    expect([rejection, submits()]).toEqual([refusal, 1]);
});
