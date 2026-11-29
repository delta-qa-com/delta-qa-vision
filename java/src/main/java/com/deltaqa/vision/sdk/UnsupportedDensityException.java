package com.deltaqa.vision.sdk;

/** The browser of the test is not at a device pixel ratio of 1, the only one Delta-QA compares pages at: nothing is sent. */
public class UnsupportedDensityException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public UnsupportedDensityException(double devicePixelRatio) {
        super("The browser of the test is at the screen density " + devicePixelRatio
                + ": Delta-QA compares pages at a device pixel ratio of 1 only — give the browser --force-device-scale-factor=1");
    }
}
