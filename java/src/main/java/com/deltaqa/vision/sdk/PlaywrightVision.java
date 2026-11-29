package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.playwright.PlaywrightPageDriver;
import com.microsoft.playwright.Page;
import java.util.Map;

/**
 * The Vision API of Delta-QA on the page of a Playwright test, in Chrome, Chromium or Edge — the same
 * API and the same steps as {@link Vision} on Selenium. A class of its own: a test compiles with
 * Playwright alone, without Selenium.
 *
 * <pre>{@code
 * try (VisionTest vision = PlaywrightVision.open(page, VisionSettings.of("cart", "Cart", System.getenv("GITHUB_SHA"), null, null, null))) {
 *     page.navigate("https://shop.example/cart");
 *     vision.check("Cart", CheckSettings.ignore("#now", page.getByTestId("advert")));
 * } // closed: fails the test when a difference awaits a judgment
 * }</pre>
 */
public final class PlaywrightVision {

    private PlaywrightVision() {
    }

    /**
     * Opens a Vision test on the page of a Playwright test: one launch per size, in the environment read
     * in the browser, at density 1, the only one. The key is read in {@code DELTAQA_API_KEY}, the server
     * in {@code DELTAQA_SERVER_URL}.
     *
     * @throws UnsupportedBrowserException when the browser is not Chrome, Chromium or Edge — no launch is opened
     * @throws DeltaQaConfigurationException naming the variable to set
     */
    public static VisionTest open(Page page, VisionSettings settings) {
        return open(page, settings, System.getenv());
    }

    /** Opens a Vision test, the key and the server read in {@code env} instead of the environment of the process. */
    public static VisionTest open(Page page, VisionSettings settings, Map<String, String> env) {
        return Vision.openOn(new PlaywrightPageDriver(page), settings, env);
    }
}
