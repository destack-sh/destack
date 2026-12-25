/** The exit codes of test runs. */
export const TestCode = {
    /** Each test that ran passed. */
    passed: 0,
    /** No test ran for the pattern, the code of pytest. */
    unmatched: 5,

    /** Join the codes of one run's processes: a failure first, else whether any ran a test. */
    join(codes: readonly number[]): number {
        // find a failure, else whether each process was without a test
        const { passed, unmatched } = TestCode;
        const failed = codes.find((code) => code !== passed && code !== unmatched);
        const isUnmatched = codes.length > 0 && codes.every((code) => code === unmatched);

        return failed ?? (isUnmatched ? unmatched : passed);
    },
};
