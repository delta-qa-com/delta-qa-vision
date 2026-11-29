import type { LaunchResult } from "./contract.js";

/**
 * The page of a commit in Delta-QA, `<app>/ci/commit/<commit>`, where the launches of that commit are
 * judged. The address of the application is the one Delta-QA gives the comparison of a launch
 * (`comparisonUrl`, `<app>/comparisons/<launchId>`): the SDK needs no setting for it, and a server of
 * its own links to itself.
 *
 * @param result a launch read from Delta-QA
 * @param commit the commit of the launch
 * @throws Error when `comparisonUrl` is not `<app>/comparisons/<launchId>`: the link cannot be composed
 */
export function commitUrl(result: LaunchResult, commit: string): string {
  const suffix = `/comparisons/${result.launchId}`;
  if (!result.comparisonUrl.endsWith(suffix) || !URL.canParse(result.comparisonUrl)) {
    throw new Error(
      `Delta-QA gave launch ${result.launchId} the comparison address ${result.comparisonUrl}, ` +
        `not <app>${suffix}: the SDK cannot compose the link of commit ${commit}`,
    );
  }
  return `${result.comparisonUrl.slice(0, -suffix.length)}/ci/commit/${encodeURIComponent(commit)}`;
}
