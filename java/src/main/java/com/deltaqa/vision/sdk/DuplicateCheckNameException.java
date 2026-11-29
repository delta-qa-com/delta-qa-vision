package com.deltaqa.vision.sdk;

/** A check of the Vision test already has this name: the name pairs a check with its reference. Nothing is taken. */
public class DuplicateCheckNameException extends IllegalArgumentException {

    private static final long serialVersionUID = 1L;

    public DuplicateCheckNameException(String name) {
        super("The Vision test already has a check named " + name + ": give each check of a test its own name");
    }
}
