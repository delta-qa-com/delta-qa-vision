package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.Launches;
import com.deltaqa.vision.sdk.core.PageDriver;
import com.deltaqa.vision.sdk.core.VisionGate;
import com.deltaqa.vision.sdk.selenium.SeleniumPageDriver;
import java.util.LinkedHashMap;
import java.util.Map;
import org.openqa.selenium.WebDriver;

/**
 * The Vision API of Delta-QA on the WebDriver of a Selenium test, in Chrome, Chromium or Edge: open a
 * Vision test on its page, check each page by its name, close it to read what Delta-QA decided. The
 * same capture script and the same steps as every SDK: the same files sent for the same page. The key
 * is read in {@code DELTAQA_API_KEY}; the server in
 * {@code DELTAQA_SERVER_URL}.
 *
 * <pre>{@code
 * try (VisionTest vision = Vision.open(driver, VisionSettings.of("cart", "Cart", System.getenv("GITHUB_SHA"), null, null, null))) {
 *     driver.get("https://shop.example/cart");
 *     vision.check("Cart", CheckSettings.ignore("time", By.id("advert")));
 * } // closed: fails the test when a difference awaits a judgment
 * }</pre>
 */
public final class Vision {

    private Vision() {
    }

    /**
     * Opens a Vision test on the page of a Selenium test: one launch per size, in the environment read
     * in the browser, at density 1, the only one. The test checks from the top document.
     *
     * @throws UnsupportedBrowserException when the browser is not Chrome, Chromium or Edge — no launch is opened
     * @throws DeltaQaConfigurationException naming the variable to set
     */
    public static VisionTest open(WebDriver driver, VisionSettings settings) {
        return open(driver, settings, System.getenv());
    }

    /** Opens a Vision test, the key and the server read in {@code env} instead of the environment of the process. */
    public static VisionTest open(WebDriver driver, VisionSettings settings, Map<String, String> env) {
        return openOn(new SeleniumPageDriver(driver), settings, env);
    }

    /** Opens a Vision test on the page an adapter carries: the steps every adapter shares. */
    static VisionTest openOn(PageDriver page, VisionSettings settings, Map<String, String> env) {
        VisionGate gate = VisionGate.fromEnvironment(env);
        Map<String, Object> request = new LinkedHashMap<>();
        if (settings.app() != null) {
            request.put("appName", settings.app());
        }
        request.put("testKey", settings.id());
        request.put("testName", settings.name());
        request.put("commit", settings.commit());
        if (settings.tag() != null) {
            request.put("tag", settings.tag());
        }
        if (settings.branch() != null) {
            request.put("branch", settings.branch());
        }
        if (settings.baseBranch() != null) {
            request.put("baseBranch", settings.baseBranch());
        }
        request.put("saveNewTests", settings.saveNewTests());
        return new VisionTest(page, Launches.open(gate, page, request, settings.sizes()), settings.name(), settings.commit());
    }
}
