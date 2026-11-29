import { DeltaQaConfigurationError } from "./errors.js";

/** The environment the SDK reads: `process.env`, or what a test gives instead. */
export type Env = Readonly<Record<string, string | undefined>>;

/** Where the key is read. */
export const API_KEY_VARIABLE = "DELTAQA_API_KEY";

/** The root of the Delta-QA server, the SaaS when absent. */
export const SERVER_URL_VARIABLE = "DELTAQA_SERVER_URL";

/** The Delta-QA SaaS — the server of `openapi/v1.yaml`. */
export const SAAS_SERVER_URL = "https://api.delta-qa.com";

/** A key goes into an `Authorization` header: visible ASCII only, nothing around it. */
const HEADER_SAFE = /^[\x21-\x7e]+$/;

/**
 * The API key of the workspace, read in {@link API_KEY_VARIABLE}. The workspace is the key's — the SDK
 * has no setting of a workspace.
 *
 * @throws DeltaQaConfigurationError naming the variable to set — not set, empty, or holding a character
 *   a header cannot carry; never the key itself
 */
export function readApiKey(env: Env): string {
  const key = env[API_KEY_VARIABLE];
  if (key === undefined) {
    throw new DeltaQaConfigurationError(
      `No Delta-QA API key: set ${API_KEY_VARIABLE} to an API key of your workspace — Settings → Workspace → API keys in Delta-QA`,
      API_KEY_VARIABLE,
    );
  }
  return requireApiKey(key, API_KEY_VARIABLE);
}

/**
 * @param source what gave the key, named by a refusal — never the key itself
 * @throws DeltaQaConfigurationError when the key is empty, or holds a character a header cannot carry
 */
function requireApiKey(key: string, source: string): string {
  if (key === "") {
    throw new DeltaQaConfigurationError(`${source} is set but empty: give it an API key of your workspace`, source);
  }
  if (!HEADER_SAFE.test(key)) {
    throw new DeltaQaConfigurationError(
      `${source} holds a character an HTTP header cannot carry (a space, a line break…): give it the key alone`,
      source,
    );
  }
  return key;
}

/**
 * The root of the Delta-QA server, without its trailing slashes: {@link SERVER_URL_VARIABLE}, else the
 * SaaS.
 *
 * @throws DeltaQaConfigurationError when the variable is not an http(s) address
 */
export function readServerUrl(env: Env): string {
  const value = env[SERVER_URL_VARIABLE];
  if (value === undefined) {
    return SAAS_SERVER_URL;
  }
  if (!URL.canParse(value) || !["http:", "https:"].includes(new URL(value).protocol)) {
    throw new DeltaQaConfigurationError(
      `${SERVER_URL_VARIABLE} is not an http(s) address: "${value}" — give the root of the Delta-QA server, e.g. ${SAAS_SERVER_URL}`,
      SERVER_URL_VARIABLE,
    );
  }
  return value.replace(/\/+$/, "");
}
