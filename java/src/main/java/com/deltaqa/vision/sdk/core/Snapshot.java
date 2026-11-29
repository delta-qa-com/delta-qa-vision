package com.deltaqa.vision.sdk.core;

import static com.deltaqa.vision.sdk.core.CaptureScript.capture;
import static com.deltaqa.vision.sdk.core.CaptureScript.captureOn;

import com.deltaqa.vision.sdk.core.PageDriver.CdpSession;
import com.deltaqa.vision.sdk.core.PageDriver.PageDocument;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * The page taken in the steps of {@code takeSnapshot} of the JavaScript SDK, in the same order in every
 * SDK: the WebGL contexts held, the state the HTML does not say noted in every document, the frames read
 * deepest first, the page serialized with its frames written in, the engine styles read, the notes erased.
 */
public final class Snapshot {

    /** The group of the page's protocol that holds the WebGL contexts listed, released once the page is taken. */
    private static final String HELD_CONTEXTS = "delta-qa-vision-held-contexts";

    private Snapshot() {
    }

    /** A page as the test sees it: its address, its title, its HTML with its frames written in, its engine styles. */
    public record PageSnapshot(String url, String title, String html, String engineStyles, List<String> unreadableCanvases) {
    }

    /** The top document as serialized, its frames written in. */
    private record Serialized(String url, String title, String html) {
    }

    /**
     * Takes the page. Postcondition, on every path: the live page is the one the test left — notes
     * erased, frame marks taken off, frame tags let go, WebGL contexts released, the session closed.
     */
    public static PageSnapshot take(PageDriver driver) {
        try (CdpSession session = driver.openCdp()) {
            return thenAlways(() -> take(driver, session, heldContexts(session)), () -> releaseHeldContexts(session));
        }
    }

    /**
     * Runs {@code body}, then {@code cleanup} whatever happens: a failure of the cleanup is attached to
     * the body's ({@code addSuppressed}), or thrown when the body succeeded.
     */
    static <T> T thenAlways(Supplier<T> body, Runnable cleanup) {
        T value = cleaningUpOnFailure(body, cleanup);
        cleanup.run();
        return value;
    }

    /** Runs {@code body}; when it fails, runs {@code cleanup} too, a failure of the cleanup attached to the body's. */
    static <T> T cleaningUpOnFailure(Supplier<T> body, Runnable cleanup) {
        try {
            return body.get();
        } catch (RuntimeException | Error failure) {
            try {
                cleanup.run();
            } catch (RuntimeException cleanupFailure) {
                failure.addSuppressed(cleanupFailure);
            }
            throw failure;
        }
    }

    /** The contexts listed stay held by the page's protocol until their group is released. */
    private static void releaseHeldContexts(CdpSession session) {
        session.send("Runtime.releaseObjectGroup", Map.of("objectGroup", HELD_CONTEXTS));
    }

    /** Notes every document, then takes the page: the notes already written are erased even when a note fails halfway. */
    private static PageSnapshot take(PageDriver driver, CdpSession session, List<String> contexts) {
        return thenAlways(() -> noted(driver, session, contexts), () -> inEveryDocument(driver, "eraseNotes"));
    }

    private static PageSnapshot noted(PageDriver driver, CdpSession session, List<String> contexts) {
        List<String> unreadable = new ArrayList<>();
        inEveryDocument(driver, "note").forEach(result -> unreadable.addAll(strings(result)));
        List<PageDocument> documents = driver.documents();
        PageDocument top = topOf(documents);
        unreadable.addAll(lostDrawings(session, contexts));
        List<Map<String, Object>> read = new ArrayList<>();
        List<Object> marked = new ArrayList<>();
        Serialized serialized = thenAlways(() -> {
            readFrames(driver, documents, read, marked);
            String url = driver.url();
            String title = driver.title();
            return new Serialized(url, title, (String) driver.evaluate(top, capture("serialize"), List.of(read)));
        }, () -> unmark(driver, marked));
        String engineStyles = (String) driver.evaluate(top, capture("engineStyles"), List.of());
        return new PageSnapshot(serialized.url(), serialized.title(), serialized.html(), engineStyles, List.copyOf(unreadable));
    }

    /**
     * Takes the mark off every frame marked and lets go of its tag, even when one refuses: the first
     * failure is thrown, the others attached to it.
     */
    private static void unmark(PageDriver driver, List<Object> marked) {
        RuntimeException failure = null;
        for (Object element : marked) {
            try {
                driver.evaluateOn(element, captureOn("unmarkFrame"), List.of());
            } catch (RuntimeException e) {
                failure = joined(failure, e);
            }
            try {
                driver.release(element);
            } catch (RuntimeException e) {
                failure = joined(failure, e);
            }
        }
        if (failure != null) {
            throw failure;
        }
    }

    /** The first failure, the later ones attached to it. */
    private static RuntimeException joined(RuntimeException first, RuntimeException next) {
        if (first == null) {
            return next;
        }
        first.addSuppressed(next);
        return first;
    }

    /** The top document of the page: the first one its adapter lists. */
    public static PageDocument topOf(List<PageDocument> documents) {
        if (documents.isEmpty() || documents.get(0).depth() != 0) {
            throw new IllegalStateException("The adapter listed no top document first: the page has none to take");
        }
        return documents.get(0);
    }

    /**
     * The WebGL contexts of the top document, listed by a walk of the page's heap ({@code Runtime.queryObjects}),
     * never by {@code getContext}, and held in their group before any script of the SDK runs in the page.
     */
    private static List<String> heldContexts(CdpSession session) {
        List<String> lists = new ArrayList<>();
        Map<String, Object> canvas = result(session.send("Runtime.evaluate",
                Map.of("expression", "document.querySelector('canvas') !== null", "returnByValue", true)));
        if (!Boolean.TRUE.equals(canvas.get("value"))) {
            return lists;
        }
        for (String type : List.of("WebGLRenderingContext", "WebGL2RenderingContext")) {
            Object prototype = result(session.send("Runtime.evaluate", Map.of("expression", "globalThis." + type + "?.prototype", "objectGroup", HELD_CONTEXTS))).get("objectId");
            if (prototype != null) {
                Map<String, Object> objects = map(session.send("Runtime.queryObjects", Map.of("prototypeObjectId", prototype, "objectGroup", HELD_CONTEXTS)).get("objects"));
                lists.add((String) objects.get("objectId"));
            }
        }
        return lists;
    }

    private static List<String> lostDrawings(CdpSession session, List<String> lists) {
        if (lists.isEmpty()) {
            return List.of();
        }
        Map<String, Object> named = session.send("Runtime.callFunctionOn", Map.of(
                "objectId", lists.get(0),
                "functionDeclaration", CaptureScript.lostDrawingsDeclaration(),
                "arguments", lists.stream().map(id -> Map.of("objectId", id)).toList(),
                "returnByValue", true));
        if (named.get("exceptionDetails") != null) {
            throw new IllegalStateException("The page refused to name its lost WebGL drawings: " + named.get("exceptionDetails"));
        }
        return strings(result(named).get("value"));
    }

    /** Evaluates a function of the capture script in every document, the top one first and told so. */
    private static List<Object> inEveryDocument(PageDriver driver, String name) {
        List<PageDocument> documents = driver.documents();
        List<Object> results = new ArrayList<>();
        results.add(driver.evaluate(topOf(documents), capture(name), "note".equals(name) ? List.of(true) : List.of()));
        for (PageDocument document : documents.subList(1, documents.size())) {
            try {
                results.add(driver.evaluate(document, capture(name), List.of()));
            } catch (RuntimeException e) {
                // A frame the page is changing is left as it is.
                if (!driver.isPageChanging(e)) {
                    throw e;
                }
            }
        }
        return results;
    }

    /** Reads the HTML of every frame, the deepest first, and marks its live tag until the page is serialized. */
    private static void readFrames(PageDriver driver, List<PageDocument> documents, List<Map<String, Object>> read, List<Object> marked) {
        List<PageDocument> frames = documents.stream().filter(document -> document.depth() > 0)
                .sorted(Comparator.comparingInt(PageDocument::depth).reversed()).toList();
        for (PageDocument frame : frames) {
            try {
                readFrame(driver, frame, read, marked);
            } catch (RuntimeException e) {
                // A frame the page is changing is left as it is.
                if (!driver.isPageChanging(e)) {
                    throw e;
                }
            }
        }
    }

    /**
     * Reads one frame and marks its tag. The tag held is let go on every path but one: once marked, it
     * is {@code marked}'s, let go by {@link #unmark}.
     */
    private static void readFrame(PageDriver driver, PageDocument frame, List<Map<String, Object>> read, List<Object> marked) {
        Object element = driver.hostOf(frame);
        boolean handedOver = cleaningUpOnFailure(() -> {
            String html = (String) driver.evaluate(frame, capture("serialize"), List.of(List.of()));
            if (html.isEmpty()) {
                return false;
            }
            String mark = UUID.randomUUID().toString();
            Map<String, Object> entry = Map.of("mark", mark, "html", html, "url", frame.url());
            // An ATTRIBUTE navigates nothing — a srcdoc on the live frame would destroy its widget.
            driver.evaluateOn(element, captureOn("markFrame"), List.of(mark));
            marked.add(element);
            read.add(entry);
            return true;
        }, () -> driver.release(element));
        if (!handedOver) {
            driver.release(element);
        }
    }


    static Map<String, Object> result(Map<String, Object> answer) {
        return map(answer.get("result"));
    }

    @SuppressWarnings("unchecked")
    static Map<String, Object> map(Object value) {
        return value instanceof Map<?, ?> map ? (Map<String, Object>) map : Map.of();
    }

    @SuppressWarnings("unchecked")
    static List<String> strings(Object value) {
        return value instanceof List<?> list ? (List<String>) list : List.of();
    }
}
