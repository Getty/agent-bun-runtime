// The sample consumer's entry (no bundle: the test runs the source). Settings come from
// ABR_SAMPLE_ON_FAILURE and ABR_SAMPLE_MAX_INPUT so a test can make the entry disagree with
// what it declares to the conformance suite.
import { start, type Settings } from "./options.js";

const onFailure = process.env.ABR_SAMPLE_ON_FAILURE as Settings["onFailure"];
const maxInput = process.env.ABR_SAMPLE_MAX_INPUT;
process.exit(
  await start(process.argv.slice(2), {
    ...(onFailure === undefined ? {} : { onFailure }),
    ...(maxInput === undefined ? {} : { maxInputBytes: Number(maxInput) }),
  }),
);
