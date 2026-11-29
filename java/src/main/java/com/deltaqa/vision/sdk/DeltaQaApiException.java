package com.deltaqa.vision.sdk;

import java.util.Map;

/**
 * A refusal answered by Delta-QA, or an answer the SDK cannot read: {@code code} names the cause,
 * {@code ticket} this occurrence — the ticket to quote to the support. Never the API key.
 */
public class DeltaQaApiException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final int status;
    private final String code;
    private final String ticket;
    private final transient Map<String, Object> params;

    public DeltaQaApiException(String message, int status, String code, String ticket, Map<String, Object> params) {
        super(message);
        this.status = status;
        this.code = code;
        this.ticket = ticket;
        this.params = Map.copyOf(params);
    }

    public int status() {
        return status;
    }

    /** The code of the refusal ({@code API_KEY_INVALID}…), {@code null} when the answer was not an error of the API. */
    public String code() {
        return code;
    }

    public String ticket() {
        return ticket;
    }

    public Map<String, Object> params() {
        return params;
    }
}
