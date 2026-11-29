package com.deltaqa.vision.sdk;

/**
 * The browser of the test is not of Chromium's family: the SDK captures the page in Chrome, Chromium
 * or Edge only. Nothing is sent.
 */
public class UnsupportedBrowserException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    /** The code every SDK gives this refusal. */
    public static final String CODE = "DELTAQA_UNSUPPORTED_BROWSER";

    public UnsupportedBrowserException(String browser) {
        super("Delta-QA Vision captures the page in Chrome, Chromium or Edge. This test runs in " + browser
                + ": run it under Chrome.");
    }

    public String code() {
        return CODE;
    }
}
