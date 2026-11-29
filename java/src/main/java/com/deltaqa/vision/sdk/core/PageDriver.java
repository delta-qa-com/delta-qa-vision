package com.deltaqa.vision.sdk.core;

import java.util.List;
import java.util.Map;

/**
 * The port of the core to the browser of a test: what an adapter of a test framework gives so that the
 * core takes the page — the same port as the JavaScript SDK's ({@code src/core/driver.ts}). The core
 * decides every step; an adapter only carries them, so that two SDKs send the same files for the same
 * page. The capture happens in Chrome, Chromium or Edge only.
 */
public interface PageDriver {

    /** The name of the test framework, as an error names it: {@code "Selenium"}, {@code "Playwright"}. */
    String framework();

    /** The browser of the test: whether it is of Chromium's family, and its name as the framework gives it. */
    BrowserName browser();

    /** The address of the top document. */
    String url();

    /** The title of the top document. */
    String title();

    /**
     * The documents of the page: the top one first, then each frame that received a document, each with
     * its depth. A frame of another origin is a document like the others: the adapter evaluates in it.
     */
    List<PageDocument> documents();

    /** Evaluates {@code fn} in {@code document} with {@code args}; its value comes back as JSON values (maps, lists). */
    Object evaluate(PageDocument document, PageFunction fn, List<?> args);

    /** The live tag of a frame in its parent document. */
    Object hostOf(PageDocument document);

    /** Evaluates {@code fn} on an element held, {@code element} its first parameter. */
    Object evaluateOn(Object element, PageFunction fn, List<?> args);

    /** Lets go of an element held ({@link #hostOf}): a framework that keeps a handle until then frees it. */
    void release(Object element);

    /**
     * Waits until {@code document} has received its document, within the page load timeout of the test.
     *
     * @throws DocumentStillReceivingException when the document is still being received at the timeout
     */
    void documentReceived(PageDocument document);

    /**
     * A session of Chromium's protocol on the target of the page — the top document's, never a frame's.
     * The caller closes it ({@link CdpSession#close}).
     */
    CdpSession openCdp();

    /** The size of the viewport, in CSS points. */
    Size viewport();

    /** Resizes the page itself to {@code size}, then waits for its {@code resize} event. */
    void resize(Size size);

    /**
     * The selector sets of the elements a zone of the test designates, built by {@code fn} in the page.
     *
     * @return the zone as the test wrote it, and one set per element — {@code null} for an element of a
     *     frame; none when it designates no element
     */
    ZoneSets zoneSelectorSets(Object zone, String kind, PageFunction fn);

    /** The page changed under the call: its document was replaced, its frame left the page, its element died. */
    boolean isPageChanging(RuntimeException error);

    /** The browser of the test, as its framework names it. */
    record BrowserName(boolean chromium, String name) {
    }

    /** A document of the page: its address, its depth (0 for the top one), and the adapter's own handle of it. */
    record PageDocument(String url, int depth, Object handle) {
    }

    /** A function the page evaluates: its parameters, then its body, which reads its arguments by them. */
    record PageFunction(List<String> params, String body) {
    }

    /** A size of the page, in CSS points. */
    record Size(int width, int height) {
    }

    /** The selector sets of the elements of a zone. */
    record ZoneSets(String described, List<Map<String, Object>> sets) {
    }

    /**
     * A session of Chromium's protocol on the page. The core closes every session it opens, once done
     * with it: an adapter that opened the session for the call detaches it there; an adapter that lends
     * a session it does not own keeps the default, which does nothing.
     */
    interface CdpSession extends AutoCloseable {
        Map<String, Object> send(String method, Map<String, Object> params);

        @Override
        default void close() {
        }
    }
}
