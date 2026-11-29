package com.deltaqa.vision.sdk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.deltaqa.vision.sdk.core.PageDriver;
import com.deltaqa.vision.sdk.core.PageDriver.CdpSession;
import com.deltaqa.vision.sdk.core.PageDriver.Size;
import com.deltaqa.vision.sdk.playwright.PlaywrightPageDriver;
import com.deltaqa.vision.sdk.selenium.SeleniumPageDriver;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserType;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.Playwright;
import com.microsoft.playwright.PlaywrightException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIf;
import org.openqa.selenium.JavascriptExecutor;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.chrome.ChromeOptions;

/**
 * What the adapters leave in the page and in the browser, in Google Chrome: the resize listener taken
 * off, its wait bounded, the sessions of Chromium's protocol of Playwright detached.
 */
@DisplayName("what the adapters leave behind")
@EnabledIf("chrome")
class AdaptersBrowserTest {

    /** Counts the {@code resize} listeners taken off the page. */
    private static final String COUNT_REMOVALS = "window.__removed = 0; const remove = window.removeEventListener.bind(window);"
            + " window.removeEventListener = (type, listener, options) => { if (type === 'resize') window.__removed++; return remove(type, listener, options); };";

    /** A page that never hears its resize: its listeners of {@code resize} are dropped. */
    private static final String DEAF_TO_RESIZE = "const add = window.addEventListener.bind(window);"
            + " window.addEventListener = (type, listener, options) => { if (type !== 'resize') add(type, listener, options); };";

    private static final String LEFT_IN_PAGE = "[window.__removed, typeof window.__deltaQaResized]";

    static boolean chrome() {
        return Files.exists(Path.of("/Applications/Google Chrome.app"));
    }

    @Test
    @DisplayName("Selenium: a resize takes its listener off the page")
    void seleniumTakesTheListenerOff() {
        onSelenium((driver, scripts) -> {
            scripts.executeScript(COUNT_REMOVALS);
            driver.resize(new Size(800, 600));
            assertThat(driver.viewport()).isEqualTo(new Size(800, 600));
            assertThat(scripts.executeScript("return " + LEFT_IN_PAGE)).isEqualTo(List.of(1L, "undefined"));
            return null;
        });
    }

    @Test
    @DisplayName("Selenium: a page that never hears its resize fails within 10 s, naming the size, its listener taken off")
    void seleniumBoundsTheWait() {
        onSelenium((driver, scripts) -> {
            scripts.executeScript(COUNT_REMOVALS + DEAF_TO_RESIZE);
            long start = System.nanoTime();
            assertThatThrownBy(() -> driver.resize(new Size(900, 500))).isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("900x500").hasMessageContaining("10 s");
            assertThat(System.nanoTime() - start).isLessThan(15_000_000_000L);
            assertThat(scripts.executeScript("return " + LEFT_IN_PAGE)).isEqualTo(List.of(1L, "undefined"));
            return null;
        });
    }

    @Test
    @DisplayName("Playwright: a resize takes its listener off the page")
    void playwrightTakesTheListenerOff() {
        onPlaywright((driver, page) -> {
            page.evaluate("() => { " + COUNT_REMOVALS + " }");
            driver.resize(new Size(800, 600));
            assertThat(driver.viewport()).isEqualTo(new Size(800, 600));
            assertThat(page.evaluate("() => " + LEFT_IN_PAGE)).isEqualTo(List.of(1, "undefined"));
            return null;
        });
    }

    @Test
    @DisplayName("Playwright: a page that never hears its resize fails within 10 s, naming the size, its listener taken off")
    void playwrightBoundsTheWait() {
        onPlaywright((driver, page) -> {
            page.evaluate("() => { " + COUNT_REMOVALS + DEAF_TO_RESIZE + " }");
            long start = System.nanoTime();
            assertThatThrownBy(() -> driver.resize(new Size(900, 500))).isInstanceOf(IllegalStateException.class)
                    .hasMessageContaining("900x500").hasMessageContaining("10 s");
            assertThat(System.nanoTime() - start).isLessThan(15_000_000_000L);
            assertThat(page.evaluate("() => " + LEFT_IN_PAGE)).isEqualTo(List.of(1, "undefined"));
            return null;
        });
    }

    @Test
    @DisplayName("Playwright: each session of Chromium's protocol is the caller's own, detached when it is closed")
    void playwrightDetachesEachSession() {
        onPlaywright((driver, page) -> {
            CdpSession first = driver.openCdp();
            try (CdpSession second = driver.openCdp()) {
                first.close();
                assertThatThrownBy(() -> first.send("Runtime.evaluate", Map.of("expression", "1"))).isInstanceOf(PlaywrightException.class);
                assertThat(second.send("Runtime.evaluate", Map.of("expression", "1 + 1", "returnByValue", true)).toString()).contains("value=2");
            }
            return null;
        });
    }

    private interface OnSelenium {
        Object run(PageDriver driver, JavascriptExecutor scripts);
    }

    private static void onSelenium(OnSelenium test) {
        WebDriver driver = new ChromeDriver(new ChromeOptions().addArguments("--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1"));
        try {
            driver.get("data:text/html,<p>page</p>");
            test.run(new SeleniumPageDriver(driver), (JavascriptExecutor) driver);
        } finally {
            driver.quit();
        }
    }

    private interface OnPlaywright {
        Object run(PageDriver driver, Page page);
    }

    private static void onPlaywright(OnPlaywright test) {
        try (Playwright playwright = Playwright.create();
                Browser browser = playwright.chromium().launch(new BrowserType.LaunchOptions().setChannel("chrome"))) {
            Page page = browser.newContext(new Browser.NewContextOptions().setViewportSize(1280, 720)).newPage();
            page.setContent("<p>page</p>");
            test.run(new PlaywrightPageDriver(page), page);
        }
    }
}
