package com.deltaqa.vision.sdk;

/** Delta-QA could not be reached: no answer came, the network said why ({@code cause}). */
public class DeltaQaUnreachableException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    public DeltaQaUnreachableException(String message, Throwable cause) {
        super(message, cause);
    }
}
