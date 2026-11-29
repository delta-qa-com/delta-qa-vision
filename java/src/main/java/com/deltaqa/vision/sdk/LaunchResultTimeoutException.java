package com.deltaqa.vision.sdk;

/** The wait for the result of a closed launch ran out: Delta-QA still compares it; the launch keeps running there. */
public class LaunchResultTimeoutException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String launchId;

    public LaunchResultTimeoutException(String launchId, long timeoutMs, String lastResult) {
        super("Delta-QA has not decided launch " + launchId + " within " + timeoutMs + " ms"
                + (lastResult == null ? "" : " (last read: " + lastResult + ")") + ": the launch keeps running on Delta-QA");
        this.launchId = launchId;
    }

    public String launchId() {
        return launchId;
    }
}
