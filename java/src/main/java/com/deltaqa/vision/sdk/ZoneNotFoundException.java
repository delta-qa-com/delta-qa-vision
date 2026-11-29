package com.deltaqa.vision.sdk;

/** A zone of a check designates no element of the page: nothing is sent. */
public class ZoneNotFoundException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public ZoneNotFoundException(String kind, String zone, String size) {
        super("The zone to " + kind + " " + zone + " designates no element of the page" + (size == null ? "" : " at the size " + size));
    }
}
