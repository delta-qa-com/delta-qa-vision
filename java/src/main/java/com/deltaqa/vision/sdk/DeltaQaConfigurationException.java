package com.deltaqa.vision.sdk;

/** The environment does not let the SDK reach Delta-QA: a variable is missing or wrong — named, never its value. */
public class DeltaQaConfigurationException extends RuntimeException {

    private static final long serialVersionUID = 1L;

    private final String variable;

    public DeltaQaConfigurationException(String message, String variable) {
        super(message);
        this.variable = variable;
    }

    /** The variable to set. */
    public String variable() {
        return variable;
    }
}
