package com.deltaqa.vision.sdk.core;

import com.deltaqa.vision.sdk.core.PageDriver.PageFunction;
import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.List;

/**
 * The capture script of Delta-QA — the one every Vision SDK carries, embedded in the jar
 * as its build compiled it —, wrapped as the functions a document evaluates. The SDK decides nothing of
 * what is noted, how a page is read, what it cites: it calls the script.
 */
public final class CaptureScript {

    /** Where the build puts the script in the jar. */
    static final String RESOURCE = "/com/deltaqa/vision/sdk/delta-qa-capture.js";

    private static final String API = "DeltaQaCapture";

    private static volatile String script;

    private CaptureScript() {
    }

    /**
     * The script, read from the jar at the first call.
     *
     * @throws IllegalStateException naming the script and its module when the jar does not carry it
     */
    public static String source() {
        String read = script;
        if (read == null) {
            try (InputStream in = CaptureScript.class.getResourceAsStream(RESOURCE)) {
                if (in == null) {
                    throw new IllegalStateException("The capture script is not in the jar (" + RESOURCE
                            + "): the jar is broken, take it again");
                }
                read = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            } catch (IOException e) {
                throw new UncheckedIOException("The capture script could not be read from the jar: " + RESOURCE, e);
            }
            if (!read.contains(API)) {
                throw new IllegalStateException(RESOURCE + " is not the capture script: it declares no " + API);
            }
            script = read;
        }
        return read;
    }

    /** The function {@code name} of the script, called with the arguments the adapter gives ({@code args}). */
    public static PageFunction capture(String name) {
        return new PageFunction(List.of("args"), source() + "\nreturn " + API + "." + name + ".apply(null, args);");
    }

    /** The function {@code name} of the script on an element held ({@code element}), then the other arguments. */
    public static PageFunction captureOn(String name) {
        return new PageFunction(List.of("element", "args"), source() + "\nreturn " + API + "." + name + ".apply(null, [element].concat(args));");
    }

    /**
     * The declaration of a function that Chromium's protocol calls ({@code Runtime.callFunctionOn}), its
     * arguments the lists of WebGL contexts the page holds: the name of each canvas noted whose drawing is lost.
     */
    public static String lostDrawingsDeclaration() {
        return "function (...contexts) {\n" + source() + "\nreturn " + API + ".lostDrawings(contexts);\n}";
    }
}
