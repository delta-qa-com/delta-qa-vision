package com.deltaqa.vision.sdk.playwright;

import static com.deltaqa.vision.sdk.core.CaptureScript.capture;

import com.deltaqa.vision.sdk.core.DocumentStillReceivingException;
import com.deltaqa.vision.sdk.core.PageDriver;
import com.deltaqa.vision.sdk.core.ResizeWait;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.CDPSession;
import com.microsoft.playwright.ElementHandle;
import com.microsoft.playwright.Frame;
import com.microsoft.playwright.Locator;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.PlaywrightException;
import com.microsoft.playwright.TimeoutError;
import com.microsoft.playwright.options.LoadState;
import com.microsoft.playwright.options.ViewportSize;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The page of a Playwright test as the core takes it — the steps of the Playwright adapter of the
 * JavaScript SDK: Playwright evaluates in each frame, a frame of another origin included, and opens a
 * session of Chromium's protocol on the page ({@code newCDPSession}).
 */
public final class PlaywrightPageDriver implements PageDriver {

    /** The Chromium family, as a user agent names it — for a persistent context, which has no browser object. */
    private static final Pattern CHROMIUM_AGENT = Pattern.compile("\\b(Chrome|Chromium|HeadlessChrome|Edg)/");

    /** What Playwright says when the page changed under a call. */
    private static final List<String> PAGE_CHANGING = List.of("Execution context was destroyed", "Frame was detached", "Object doesn't exist");

    private static final ObjectMapper JSON = new ObjectMapper();

    private final Page page;

    public PlaywrightPageDriver(Page page) {
        this.page = page;
    }

    @Override
    public String framework() {
        return "Playwright";
    }

    @Override
    public BrowserName browser() {
        Browser browser = page.context().browser();
        if (browser == null) {
            String userAgent = (String) page.evaluate("() => navigator.userAgent");
            return new BrowserName(CHROMIUM_AGENT.matcher(userAgent).find() && !userAgent.contains("Firefox/"), userAgent);
        }
        String type = browser.browserType().name();
        return new BrowserName("chromium".equals(type), type + " " + browser.version());
    }

    @Override
    public String url() {
        return page.url();
    }

    @Override
    public String title() {
        return page.title();
    }

    @Override
    public List<PageDocument> documents() {
        Frame top = page.mainFrame();
        List<PageDocument> documents = new ArrayList<>();
        documents.add(new PageDocument(top.url(), 0, top));
        for (Frame frame : page.frames()) {
            if (frame == top || frame.url().isEmpty()) {
                // No document arrived in this frame: its reading would never answer, the page closed included.
                continue;
            }
            documents.add(new PageDocument(frame.url(), depthOf(frame), frame));
        }
        return documents;
    }

    @Override
    public Object evaluate(PageDocument document, PageFunction fn, List<?> args) {
        return frameOf(document).evaluate(source(fn), args);
    }

    @Override
    public Object hostOf(PageDocument document) {
        return frameOf(document).frameElement();
    }

    @Override
    public Object evaluateOn(Object element, PageFunction fn, List<?> args) {
        return ((ElementHandle) element).evaluate(source(fn), args);
    }

    @Override
    public void release(Object element) {
        ((ElementHandle) element).dispose();
    }

    @Override
    public void documentReceived(PageDocument document) {
        Frame frame = frameOf(document);
        try {
            frame.waitForLoadState(LoadState.DOMCONTENTLOADED);
        } catch (TimeoutError e) {
            throw new DocumentStillReceivingException(frame.url(), e.getMessage());
        }
    }

    /** A session of its own, opened for the caller and detached when the caller closes it. */
    @Override
    public CdpSession openCdp() {
        CDPSession session = page.context().newCDPSession(page);
        return new CdpSession() {
            @Override
            public Map<String, Object> send(String method, Map<String, Object> params) {
                return fromJson(session.send(method, toJson(params)));
            }

            @Override
            public void close() {
                session.detach();
            }
        };
    }

    @Override
    public Size viewport() {
        ViewportSize size = page.viewportSize();
        if (size != null) {
            return new Size(size.width, size.height);
        }
        // A context without a viewport: the page is as large as its window.
        List<?> inner = (List<?>) page.evaluate("() => [window.innerWidth, window.innerHeight]");
        return new Size(((Number) inner.get(0)).intValue(), ((Number) inner.get(1)).intValue());
    }

    @Override
    public void resize(Size size) {
        if (viewport().equals(size)) {
            return;
        }
        page.evaluate("() => { " + ResizeWait.LISTEN + " }");
        try {
            page.setViewportSize(size.width(), size.height());
            try {
                page.waitForFunction("() => " + ResizeWait.FIRED, null, new Page.WaitForFunctionOptions().setTimeout(ResizeWait.TIMEOUT.toMillis()));
            } catch (TimeoutError e) {
                throw ResizeWait.timedOut(size, e);
            }
        } finally {
            page.evaluate("() => { " + ResizeWait.UNLISTEN + " }");
        }
    }

    @Override
    @SuppressWarnings("unchecked")
    public ZoneSets zoneSelectorSets(Object zone, String kind, PageFunction fn) {
        if (zone instanceof String selector) {
            return ofLocator(page.locator(selector), "selector \"" + selector + "\"", fn);
        }
        if (zone instanceof Locator locator) {
            if (locator.page() != page) {
                throw new IllegalArgumentException("The zone to " + kind + " " + locator + " is a locator of another page: designate the zones on the page of the test");
            }
            return ofLocator(locator, locator.toString(), fn);
        }
        if (zone instanceof ElementHandle element) {
            String described = "element " + element;
            Frame frame = element.ownerFrame();
            if (frame == null) {
                return new ZoneSets(described, List.of());
            }
            if (frame.page() != page) {
                throw new IllegalArgumentException("The zone to " + kind + " " + described + " is an element of another page: designate the zones on the page of the test");
            }
            List<?> connected = (List<?>) frame.evaluate(source(capture("connected")), List.of(List.of(element)));
            if (!Boolean.TRUE.equals(connected.get(0))) {
                return new ZoneSets(described, List.of());
            }
            return new ZoneSets(described, (List<Map<String, Object>>) frame.evaluate(source(fn), List.of(List.of(element))));
        }
        throw new IllegalArgumentException("A zone of a Playwright test is a selector, a Locator or an ElementHandle, got " + zone);
    }

    @SuppressWarnings("unchecked")
    private static ZoneSets ofLocator(Locator locator, String described, PageFunction fn) {
        // evaluateAll calls the function with the elements first: they become the one argument of fn.
        String onElements = "function (elements) { return (" + source(fn) + ")([elements]); }";
        return new ZoneSets(described, (List<Map<String, Object>>) locator.evaluateAll(onElements));
    }

    @Override
    public boolean isPageChanging(RuntimeException error) {
        if (!(error instanceof PlaywrightException)) {
            return false;
        }
        String message = String.valueOf(error.getMessage());
        return PAGE_CHANGING.stream().anyMatch(message::contains);
    }

    /** A function of the page as Playwright sends it: its source, which carries the capture script. */
    private static String source(PageFunction fn) {
        return "function (" + String.join(", ", fn.params()) + ") {\n" + fn.body() + "\n}";
    }

    private static Frame frameOf(PageDocument document) {
        return (Frame) document.handle();
    }

    private static int depthOf(Frame frame) {
        int hops = 0;
        for (Frame parent = frame.parentFrame(); parent != null; parent = parent.parentFrame()) {
            hops++;
        }
        return hops;
    }

    private static JsonObject toJson(Map<String, Object> params) {
        try {
            return JsonParser.parseString(JSON.writeValueAsString(params)).getAsJsonObject();
        } catch (JsonProcessingException e) {
            throw new IllegalArgumentException("The parameters of a command of Chromium's protocol are not JSON: " + params, e);
        }
    }

    private static Map<String, Object> fromJson(JsonObject answer) {
        try {
            return JSON.readValue(answer.toString(), new TypeReference<Map<String, Object>>() { });
        } catch (JsonProcessingException e) {
            throw new IllegalStateException("Chromium's protocol answered something that is not JSON", e);
        }
    }
}
