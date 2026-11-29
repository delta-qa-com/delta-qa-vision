package com.deltaqa.vision.sdk;

/** A launch of the Vision test was not passed: a difference awaits a judgment, or Delta-QA failed it. */
public class VisionTestFailedException extends AssertionError {

    private static final long serialVersionUID = 1L;

    private final transient VisionResults results;

    public VisionTestFailedException(VisionResults results) {
        super("Delta-QA did not pass the Vision test " + results.testName() + ": "
                + String.join(", ", results.launches().stream().map(launch -> launch.size() + " " + launch.result()).toList())
                + " — judge it in Delta-QA: " + results.commitUrl());
        this.results = results;
    }

    public VisionResults results() {
        return results;
    }
}
