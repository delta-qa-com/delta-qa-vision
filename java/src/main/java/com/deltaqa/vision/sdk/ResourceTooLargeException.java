package com.deltaqa.vision.sdk;

/** A resource is larger than Delta-QA admits in a check: nothing is sent. */
public class ResourceTooLargeException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public ResourceTooLargeException(String url, long size, long limit) {
        super("The resource " + url + " weighs " + size + " bytes, more than the " + limit + " bytes Delta-QA admits");
    }
}
