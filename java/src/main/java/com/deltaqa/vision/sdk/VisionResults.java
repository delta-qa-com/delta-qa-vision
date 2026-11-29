package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.Launches.Result;
import java.util.List;

/** What Delta-QA decided about a Vision test: the commit, its page in Delta-QA, the result of each launch. */
public record VisionResults(String testName, String commit, String commitUrl, List<Result> launches) {
}
