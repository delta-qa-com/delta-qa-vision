package com.deltaqa.vision.sdk.selenium;

import static com.deltaqa.vision.sdk.core.CaptureScript.capture;

import com.deltaqa.vision.sdk.core.DocumentStillReceivingException;
import com.deltaqa.vision.sdk.core.PageDriver;
import com.deltaqa.vision.sdk.core.ResizeWait;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Supplier;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.openqa.selenium.By;
import org.openqa.selenium.Capabilities;
import org.openqa.selenium.HasCapabilities;
import org.openqa.selenium.JavascriptExecutor;
import org.openqa.selenium.NoSuchFrameException;
import org.openqa.selenium.StaleElementReferenceException;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.WebElement;
import org.openqa.selenium.chromium.HasCdp;

/**
 * The page of a Selenium test as the core takes it — the steps of the selenium-webdriver adapter of
 * the JavaScript SDK, the same in every Selenium SDK. WebDriver evaluates in one document at a time: the
 * adapter switches to a frame by its tag, a frame of another origin included, comes back to the top
 * document after each call — where the test must be when it checks — and takes off the mark ChromeDriver
 * leaves on each frame tag it switched into. Chromium's protocol is ChromeDriver's ({@link HasCdp}).
 */
public final class SeleniumPageDriver implements PageDriver {

    /** The frame tags of the document, its open shadow roots included, in document order. */
    private static final String FRAME_TAGS = """
            const tags = [];
            const walk = (root) => {
              for (const element of root.querySelectorAll("*")) {
                if (element.localName === "iframe" || element.localName === "frame") tags.push(element);
                if (element.shadowRoot) walk(element.shadowRoot);
              }
            };
            walk(document);
            return tags;""";

    /** The attribute ChromeDriver writes on a frame tag it switches into, to find its frame again. */
    private static final String DRIVER_MARK = "cd_frame_id_";

    /** The Chromium family, as WebDriver names its browsers. */
    private static final Pattern CHROMIUM = Pattern.compile("^(chrome|chromium|msedge|microsoftedge|chrome-headless-shell)$", Pattern.CASE_INSENSITIVE);

    private final WebDriver driver;
    private final JavascriptExecutor scripts;
    /** The size of the page before the first resize: given back by taking the emulation off. */
    private Size natural;

    public SeleniumPageDriver(WebDriver driver) {
        this.driver = driver;
        this.scripts = (JavascriptExecutor) driver;
    }

    @Override
    public String framework() {
        return "Selenium";
    }

    @Override
    public BrowserName browser() {
        Capabilities capabilities = ((HasCapabilities) driver).getCapabilities();
        String name = capabilities.getBrowserName();
        return new BrowserName(name != null && CHROMIUM.matcher(name).matches(), (name + " " + capabilities.getBrowserVersion()).trim());
    }

    @Override
    public String url() {
        return driver.getCurrentUrl();
    }

    @Override
    public String title() {
        return driver.getTitle();
    }

    @Override
    public List<PageDocument> documents() {
        requireTop();
        List<PageDocument> documents = new ArrayList<>();
        documents.add(new PageDocument(String.valueOf(scripts.executeScript("return document.URL")), 0, List.of()));
        walk(List.of(), documents);
        return documents;
    }

    private void walk(List<Integer> path, List<PageDocument> documents) {
        List<?> tags = (List<?>) within(path, () -> scripts.executeScript(FRAME_TAGS));
        for (int rank = 0; rank < tags.size(); rank++) {
            List<Integer> child = new ArrayList<>(path);
            child.add(rank);
            String url;
            try {
                url = String.valueOf(within(child, () -> scripts.executeScript("return document.URL")));
            } catch (RuntimeException e) {
                // A frame the page is changing is left as it is.
                if (isPageChanging(e)) {
                    continue;
                }
                throw e;
            }
            documents.add(new PageDocument(url, child.size(), List.copyOf(child)));
            walk(child, documents);
        }
    }

    @Override
    public Object evaluate(PageDocument document, PageFunction fn, List<?> args) {
        return within(pathOf(document), () -> scripts.executeScript(script(fn, 1), args));
    }

    @Override
    public Object hostOf(PageDocument document) {
        List<Integer> path = pathOf(document);
        List<Integer> parent = path.subList(0, path.size() - 1);
        List<?> tags = (List<?>) within(parent, () -> scripts.executeScript(FRAME_TAGS));
        int rank = path.get(path.size() - 1);
        if (rank >= tags.size()) {
            throw new NoSuchFrameException("Frame was detached: the frame " + document.url() + " has no tag in its parent any more");
        }
        return new Host(List.copyOf(parent), (WebElement) tags.get(rank));
    }

    @Override
    public Object evaluateOn(Object element, PageFunction fn, List<?> args) {
        Host host = (Host) element;
        return within(host.parent(), () -> scripts.executeScript(script(fn, 2), host.element(), args));
    }

    @Override
    public void release(Object element) {
        // WebDriver holds no handle of its own: the element reference dies with its document.
    }

    @Override
    public void documentReceived(PageDocument document) {
        Duration timeout = driver.manage().timeouts().getPageLoadTimeout();
        long deadline = System.nanoTime() + timeout.toNanos();
        for (;;) {
            Object state = within(pathOf(document), () -> scripts.executeScript("return document.readyState"));
            if (!"loading".equals(state)) {
                return;
            }
            if (System.nanoTime() > deadline) {
                throw new DocumentStillReceivingException(document.url(), "still loading after the page load timeout of " + timeout.toMillis() + " ms");
            }
            try {
                Thread.sleep(50);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted while waiting for the document " + document.url(), e);
            }
        }
    }

    /** ChromeDriver's own session, lent: its {@code close} does nothing, ChromeDriver keeps it. */
    @Override
    public CdpSession openCdp() {
        if (!(driver instanceof HasCdp cdp)) {
            throw new IllegalStateException("This WebDriver gives no access to Chromium's protocol (HasCdp): Delta-QA Vision takes the page through it"
                    + " — drive Chrome, Chromium or Edge with ChromeDriver or EdgeDriver (new ChromeDriver(), or new Augmenter().augment(remote))");
        }
        return (method, params) -> cdp.executeCdpCommand(method, params);
    }

    @Override
    public Size viewport() {
        List<?> size = (List<?>) scripts.executeScript("return [window.innerWidth, window.innerHeight]");
        return new Size(((Number) size.get(0)).intValue(), ((Number) size.get(1)).intValue());
    }

    @Override
    public void resize(Size size) {
        Size current = viewport();
        if (current.equals(size)) {
            return;
        }
        if (natural == null) {
            natural = current;
        }
        scripts.executeScript(ResizeWait.LISTEN);
        try (CdpSession session = openCdp()) {
            if (natural.equals(size)) {
                // Back to the size the page had: the emulation is taken off, the window shows the page again.
                session.send("Emulation.clearDeviceMetricsOverride", Map.of());
                natural = null;
            } else {
                // The size of the page itself, not of the window: what Playwright and Puppeteer set too.
                session.send("Emulation.setDeviceMetricsOverride", Map.of("width", size.width(), "height", size.height(), "deviceScaleFactor", 1, "mobile", false));
            }
            waitForResize(size);
        } finally {
            scripts.executeScript(ResizeWait.UNLISTEN);
        }
    }

    /** Reads, every 20 ms, whether the page's {@code resize} event came, until the wait of {@link ResizeWait#TIMEOUT} runs out. */
    private void waitForResize(Size size) {
        long deadline = System.nanoTime() + ResizeWait.TIMEOUT.toNanos();
        while (!Boolean.TRUE.equals(scripts.executeScript("return " + ResizeWait.FIRED))) {
            if (System.nanoTime() > deadline) {
                throw ResizeWait.timedOut(size, null);
            }
            try {
                Thread.sleep(20);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted while waiting for the page to be resized to " + size.width() + "x" + size.height(), e);
            }
        }
    }

    @Override
    @SuppressWarnings("unchecked")
    public ZoneSets zoneSelectorSets(Object zone, String kind, PageFunction fn) {
        requireTop();
        String described;
        List<WebElement> elements;
        if (zone instanceof String selector) {
            described = "css selector \"" + selector + "\"";
            elements = driver.findElements(By.cssSelector(selector));
        } else if (zone instanceof By by) {
            described = by.toString();
            elements = driver.findElements(by);
        } else if (zone instanceof WebElement element) {
            described = "element " + element;
            try {
                List<?> connected = (List<?>) scripts.executeScript(script(capture("connected"), 1), List.of(List.of(element)));
                elements = Boolean.TRUE.equals(connected.get(0)) ? List.of(element) : List.of();
            } catch (StaleElementReferenceException e) {
                return new ZoneSets(described, List.of());
            }
        } else {
            throw new IllegalArgumentException("A zone of a Selenium test is a CSS selector, a By or a WebElement, got " + zone);
        }
        if (elements.isEmpty()) {
            return new ZoneSets(described, List.of());
        }
        return new ZoneSets(described, (List<Map<String, Object>>) scripts.executeScript(script(fn, 1), List.of(elements)));
    }

    @Override
    public boolean isPageChanging(RuntimeException error) {
        if (error instanceof StaleElementReferenceException || error instanceof NoSuchFrameException) {
            return true;
        }
        String message = String.valueOf(error.getMessage()).toLowerCase(Locale.ROOT);
        return message.contains("stale element") || message.contains("no such frame") || message.contains("execution context was destroyed");
    }

    /** Runs {@code call} in the document at {@code path}, then comes back to the top document, taking ChromeDriver's marks off. */
    private <R> R within(List<Integer> path, Supplier<R> call) {
        int reached = 0;
        try {
            reached = switchTo(path);
            return call.get();
        } finally {
            if (!path.isEmpty()) {
                driver.switchTo().defaultContent();
                // The deepest mark first: reaching a parent marks again the tags above it, taken off after.
                for (int level = reached - 1; level >= 0; level--) {
                    switchTo(path.subList(0, level));
                    scripts.executeScript(FRAME_TAGS.replace("return tags;", "") + "\ntags[arguments[0]]?.removeAttribute('" + DRIVER_MARK + "');",
                            path.get(level));
                    driver.switchTo().defaultContent();
                }
            }
        }
    }

    private int switchTo(List<Integer> path) {
        int reached = 0;
        for (int rank : path) {
            List<?> tags = (List<?>) scripts.executeScript(FRAME_TAGS);
            if (rank >= tags.size()) {
                throw new NoSuchFrameException("no such frame: the frame tag left the page");
            }
            driver.switchTo().frame((WebElement) tags.get(rank));
            reached++;
        }
        return reached;
    }

    /** The test checks from the top document: the adapter could not give a frame back, which WebDriver does not name. */
    private void requireTop() {
        if (!Boolean.TRUE.equals(scripts.executeScript("return window === window.top"))) {
            throw new IllegalStateException("The test is in a frame (driver.switchTo().frame): check from the top document — "
                    + "driver.switchTo().defaultContent() — Delta-QA takes the whole page, its frames written in");
        }
    }

    /** A function of the page called by WebDriver: its source, then the arguments of {@code executeScript}. */
    private static String script(PageFunction fn, int arity) {
        String args = IntStream.range(0, arity).mapToObj(index -> "arguments[" + index + "]").collect(Collectors.joining(", "));
        return "return (function (" + String.join(", ", fn.params()) + ") {\n" + fn.body() + "\n}).call(null, " + args + ");";
    }

    @SuppressWarnings("unchecked")
    private static List<Integer> pathOf(PageDocument document) {
        return (List<Integer>) document.handle();
    }

    /** A frame tag held: its parent document's way, and its element there. */
    private record Host(List<Integer> parent, WebElement element) {
    }
}
