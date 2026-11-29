package com.deltaqa.vision.sdk;

/** A resource the page cites could not be read, for another reason than the network: nothing is sent. */
public class ResourceUnreadableException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String url;

    public ResourceUnreadableException(String url, String reason, Throwable cause) {
        super("The resource " + url + " could not be read: " + reason, cause);
        this.url = url;
    }

    public String url() {
        return url;
    }
}
