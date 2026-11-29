import type { PageFunction } from "./driver.js";
import { CAPTURE_SCRIPT } from "./generated/delta-qa-capture.js";

/**
 * The capture script of Delta-QA — the one every Vision SDK carries —, wrapped as the
 * functions a document evaluates. The SDK decides nothing of what is noted, how a page is read, what
 * it cites nor how a sheet is read: it calls the script, the same in every SDK.
 *
 * Each function declares `DeltaQaCapture` local to its call: the page keeps no trace of it. The script
 * travels inside the function's source, whatever the adapter that sends it.
 */
const API = "DeltaQaCapture";

/** The names of the functions of the capture script the core calls. */
export type CaptureFunction =
  | "note"
  | "eraseNotes"
  | "engineStyles"
  | "serialize"
  | "cited"
  | "sheetsCited"
  | "readInPage"
  | "headBytes"
  | "mayBeAnimated"
  | "stills"
  | "selectorSets"
  | "connected"
  | "environment";

/** The function of the capture script `name`, called with the arguments the adapter gives (`args`). */
export function capture(name: CaptureFunction): PageFunction {
  return { params: ["args"], body: `${CAPTURE_SCRIPT}\nreturn ${API}.${name}.apply(null, args);` };
}

/** The function of the capture script `name` on an element held (`element`), then the other arguments. */
export function captureOn(name: "markFrame" | "unmarkFrame"): PageFunction {
  return { params: ["element", "args"], body: `${CAPTURE_SCRIPT}\nreturn ${API}.${name}.apply(null, [element].concat(args));` };
}

/**
 * The declaration of a function that Chromium's protocol calls (`Runtime.callFunctionOn`), its
 * arguments the lists of WebGL contexts the page holds: the name of each canvas noted whose drawing is
 * lost, in the order of the document. Called between `note` and `eraseNotes`.
 */
export const LOST_DRAWINGS_DECLARATION = `function (...contexts) {\n${CAPTURE_SCRIPT}\nreturn ${API}.lostDrawings(contexts);\n}`;

export type { Cited, InPage, PageEnvironment, ReadFrame, ReadSheet } from "./generated/delta-qa-capture-protocol.js";

/** The script, as the SDK carries it: the copy of the compiled capture script. */
export { CAPTURE_SCRIPT };
