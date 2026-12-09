package com.deltaqa.vision.sdk.core;

import static com.deltaqa.vision.sdk.core.CaptureScript.capture;

import com.deltaqa.vision.sdk.UnsupportedBrowserException;
import com.deltaqa.vision.sdk.UnsupportedDensityException;
import com.deltaqa.vision.sdk.core.PageDriver.BrowserName;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The environment of the checks of a test, read in the browser of the test: the size the page lays out
 * at, the language, the time zone and the theme the page is told — at a device pixel ratio of 1, the only one Delta-QA compares pages at.
 */
public final class Environment {

    /** The one device pixel ratio Delta-QA compares pages at. */
    public static final double DENSITY = 1;

    private Environment() {
    }

    /**
     * @throws UnsupportedBrowserException when the browser of the test is not Chrome, Chromium or Edge
     * @throws UnsupportedDensityException when the screen density of the browser is not 1
     */
    public static Map<String, Object> read(PageDriver driver) {
        requireChromium(driver);
        Map<String, Object> read = environmentOf(driver);
        refuseOtherDensity(read);
        Number width = (Number) read.get("width");
        Number height = (Number) read.get("height");
        String language = (String) read.get("language");
        String timezone = (String) read.get("timezone");
        if (width.intValue() <= 0 || height.intValue() <= 0 || language == null || language.isEmpty() || timezone == null || timezone.isEmpty()) {
            throw new IllegalStateException("The browser of the test gives no environment to send a check in: width " + width + ", height "
                    + height + ", language \"" + language + "\", time zone \"" + timezone + "\"");
        }
        Map<String, Object> environment = new LinkedHashMap<>();
        environment.put("browser", "CHROMIUM");
        environment.put("width", width.intValue());
        environment.put("height", height.intValue());
        environment.put("language", language);
        environment.put("timezone", timezone);
        environment.put("colorScheme", Boolean.TRUE.equals(read.get("dark")) ? "DARK" : "LIGHT");
        return environment;
    }

    /** What a check verifies before it takes the page: the browser, and its density, which may have changed. */
    public static void require(PageDriver driver) {
        requireChromium(driver);
        refuseOtherDensity(environmentOf(driver));
    }

    /** The user agent of the browser of the test, as the page reads it. */
    static String userAgentOf(PageDriver driver) {
        return (String) environmentOf(driver).get("userAgent");
    }

    private static void requireChromium(PageDriver driver) {
        BrowserName browser = driver.browser();
        if (!browser.chromium()) {
            throw new UnsupportedBrowserException(browser.name());
        }
    }

    private static Map<String, Object> environmentOf(PageDriver driver) {
        return Snapshot.map(driver.evaluate(Snapshot.topOf(driver.documents()), capture("environment"), List.of()));
    }

    private static void refuseOtherDensity(Map<String, Object> read) {
        double density = ((Number) read.get("devicePixelRatio")).doubleValue();
        if (density != DENSITY) {
            throw new UnsupportedDensityException(density);
        }
    }
}
