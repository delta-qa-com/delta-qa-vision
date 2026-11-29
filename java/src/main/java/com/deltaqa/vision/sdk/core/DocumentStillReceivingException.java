package com.deltaqa.vision.sdk.core;

/**
 * A document of the page was still being received at the page load timeout of the test: the browser
 * gives its copy of a file once every document of the page is received. Thrown by an adapter, named by
 * the core with the resource it waited for.
 */
public class DocumentStillReceivingException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String documentUrl;

    public DocumentStillReceivingException(String documentUrl, String message) {
        super(message);
        this.documentUrl = documentUrl;
    }

    /** The address of the document still being received. */
    public String documentUrl() {
        return documentUrl;
    }
}
