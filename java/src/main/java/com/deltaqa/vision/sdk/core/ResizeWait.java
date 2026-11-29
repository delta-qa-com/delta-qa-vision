package com.deltaqa.vision.sdk.core;

import com.deltaqa.vision.sdk.core.PageDriver.Size;
import java.time.Duration;

/**
 * The wait of an adapter for the page's {@code resize} event once it resized the page: the same in
 * every adapter. The listener is put in the page before the resize, and taken off on every path.
 */
public final class ResizeWait {

    /** The longest wait for the {@code resize} event. */
    public static final Duration TIMEOUT = Duration.ofSeconds(10);

    /** A statement that listens once for the page's next {@code resize} event. */
    public static final String LISTEN = "const listening = { fired: false }; listening.listener = () => { listening.fired = true; };"
            + " window.addEventListener('resize', listening.listener, { once: true }); window.__deltaQaResized = listening;";

    /** An expression, true once the event came. */
    public static final String FIRED = "window.__deltaQaResized.fired === true";

    /** A statement that takes the listener off the page, whether its event came or not. */
    public static final String UNLISTEN = "window.removeEventListener('resize', window.__deltaQaResized.listener); delete window.__deltaQaResized;";

    private ResizeWait() {
    }

    /** The failure of a wait that ran out. */
    public static IllegalStateException timedOut(Size size, Throwable cause) {
        return new IllegalStateException("The page gave no resize event within " + TIMEOUT.toSeconds() + " s of being resized to "
                + size.width() + "x" + size.height() + " CSS points: its layout at that size could not be taken", cause);
    }
}
