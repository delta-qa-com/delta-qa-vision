package com.deltaqa.vision.sdk;

import java.util.List;

/**
 * The zones of a check — the elements left out of the comparison, and the only one compared — each a
 * CSS selector, a {@link org.openqa.selenium.By} or a {@link org.openqa.selenium.WebElement}: every
 * element a zone designates is one zone; a zone that designates none fails the check.
 */
public record CheckSettings(List<Object> ignore, Object region) {

    public CheckSettings {
        ignore = ignore == null ? List.of() : List.copyOf(ignore);
    }

    /** No zone: the whole page is compared. */
    public static CheckSettings none() {
        return new CheckSettings(List.of(), null);
    }

    /** The elements left out of the comparison. */
    public static CheckSettings ignore(Object... zones) {
        return new CheckSettings(List.of(zones), null);
    }

    /** The same zones, and the only element compared. */
    public CheckSettings region(Object zone) {
        return new CheckSettings(ignore, zone);
    }
}
