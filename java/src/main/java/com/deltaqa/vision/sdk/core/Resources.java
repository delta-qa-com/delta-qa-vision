package com.deltaqa.vision.sdk.core;

import static com.deltaqa.vision.sdk.core.CaptureScript.capture;

import com.deltaqa.vision.sdk.ResourceTooLargeException;
import com.deltaqa.vision.sdk.ResourceUnreadableException;
import com.deltaqa.vision.sdk.core.PageDriver.CdpSession;
import com.deltaqa.vision.sdk.core.PageDriver.PageDocument;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.ConnectException;
import java.net.URI;
import java.net.UnknownHostException;
import java.net.http.HttpClient;
import java.net.http.HttpConnectTimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Duration;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.WeakHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;
import javax.net.ssl.SSLException;

/**
 * The resources a page cites, read as the check is sent — the steps of {@code readResources} of the
 * JavaScript SDK, the same in every SDK: what each document and its styles cite ({@code cited} of the
 * capture script), then, from sheet to sheet, what the sheets read cite ({@code sheetsCited}). An image
 * or a font the browser received is read from its own copy ({@code Page.getResourceContent}); the rest
 * by the page's own {@code fetch}, else outside the page, by the one way every SDK shares: the cookies
 * Chromium holds for the address, its user agent, the {@code Referer} of its default policy.
 */
public final class Resources {

    /** The type of the bytes sent of a resource neither the site nor the browser typed. */
    public static final String UNTYPED_BYTES = "application/octet-stream";

    /** The type of the still message of an animated image. */
    static final String ANIMATED_IMAGE_MESSAGE_TYPE = "image/svg+xml";

    /** The most bytes of one resource, and the most resources of a check, that Delta-QA admits. */
    static final long MAX_RESOURCE_BYTES = 31_457_280;
    static final int MAX_RESOURCES = 10_000;

    private static final Set<String> COPIED = Set.of("Image", "Font");
    private static final Pattern NO_COPY = Pattern.compile("Content unavailable|No resource with given URL found");
    private static final Set<Integer> REDIRECTIONS = Set.of(301, 302, 303, 307, 308);
    private static final int MAX_REDIRECTIONS = 20;
    private static final Duration OUTSIDE_TIMEOUT = Duration.ofSeconds(30);

    /** Cuts a body that does not come whole by its deadline: one daemon thread for every read. */
    private static final ScheduledExecutorService DEADLINES = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "delta-qa-vision-read-deadline");
        thread.setDaemon(true);
        return thread;
    });
    private static final HttpClient HTTP = HttpClient.newBuilder().followRedirects(HttpClient.Redirect.NEVER).build();

    /** The types the browser used, by page, as read at its checks. */
    private static final Map<PageDriver, Map<String, String>> TYPES_SEEN = new WeakHashMap<>();

    private Resources() {
    }

    /** A resource read: what the check cites of it, and its bytes as they leave. */
    public record ReadResource(String url, int status, String contentType, byte[] bytes, String sha256) {
    }

    /** The resources of a page: those the check cites, and those no answer came for. */
    public record ReadResources(List<ReadResource> resources, List<String> unreachable) {
    }

    /** The SHA-256 of bytes, lowercase hexadecimal — the form the gate compares. */
    public static String sha256Hex(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("The JVM has no SHA-256", e);
        }
    }

    /** Reads every resource the page cites. The session of the browser's view is closed on every path. */
    public static ReadResources read(PageDriver driver, String engineStyles) {
        try (CdpSession session = driver.openCdp()) {
            return read(driver, engineStyles, new BrowserView(driver, session));
        }
    }

    private static ReadResources read(PageDriver driver, String engineStyles, BrowserView browser) {
        Map<String, Read> read = new LinkedHashMap<>();
        Set<String> tried = new LinkedHashSet<>();
        List<String> unreachable = new ArrayList<>();
        List<PageDocument> documents = driver.documents();
        PageDocument top = Snapshot.topOf(documents);
        Outside outside = new Outside(browser.session, Environment.userAgentOf(driver));
        for (PageDocument document : documents) {
            try {
                Map<String, Object> cited = Snapshot.map(driver.evaluate(document, capture("cited"), List.of(document.depth() == 0 ? engineStyles : "")));
                List<String> next = Snapshot.strings(cited.get("urls"));
                while (!next.isEmpty()) {
                    List<String> fresh = new ArrayList<>(new LinkedHashSet<>(next));
                    fresh.removeIf(tried::contains);
                    tried.addAll(fresh);
                    Round answered = readAll(driver, document, cited, fresh, browser, outside);
                    unreachable.addAll(answered.unreachable());
                    List<Map<String, Object>> sheets = new ArrayList<>();
                    for (Answered answer : answered.read()) {
                        Read resource = typed(answer, browser.types);
                        if ("text/css".equals(resource.contentType())) {
                            sheets.add(Map.of("base64", Base64.getEncoder().encodeToString(resource.bytes()),
                                    "contentType", answer.contentTypeHeader(), "url", resource.finalUrl()));
                        }
                        read.put(resource.url(), resource);
                    }
                    next = sheets.isEmpty() ? List.of() : flat(driver.evaluate(top, capture("sheetsCited"), List.of(sheets)));
                }
            } catch (RuntimeException e) {
                // A document the page is changing is left as it is, as the snapshot leaves it.
                if (!driver.isPageChanging(e)) {
                    throw e;
                }
            }
        }
        return new ReadResources(frozen(driver, top, new ArrayList<>(read.values())), unreachable);
    }

    /**
     * Sends to Delta-QA the resources it lacks: declares every hash in one request, then sends each
     * missing one.
     *
     * @return how many resources were sent
     */
    public static int sendMissing(VisionGate gate, List<ReadResource> resources) {
        if (resources.isEmpty()) {
            return 0;
        }
        if (resources.size() > MAX_RESOURCES) {
            throw new IllegalArgumentException("The page cites " + resources.size() + " resources, more than the " + MAX_RESOURCES + " a check admits");
        }
        Map<String, ReadResource> byHash = new LinkedHashMap<>();
        for (ReadResource resource : resources) {
            if (resource.bytes().length > MAX_RESOURCE_BYTES) {
                throw new ResourceTooLargeException(resource.url(), resource.bytes().length, MAX_RESOURCE_BYTES);
            }
            byHash.putIfAbsent(resource.sha256(), resource);
        }
        List<String> missing = gate.declareResources(new ArrayList<>(byHash.keySet()));
        for (String hash : missing) {
            ReadResource resource = byHash.get(hash);
            if (resource == null) {
                throw new IllegalStateException("Delta-QA answered a missing hash the SDK did not declare: " + hash);
            }
            gate.sendResource(hash, resource.contentType() == null ? UNTYPED_BYTES : resource.contentType(), resource.bytes(), resource.url());
        }
        return missing.size();
    }

    /** What a check cites of a resource read: its request, its type when one is known, and its hash. */
    public static Map<String, Object> cited(ReadResource resource) {
        Map<String, Object> cited = new LinkedHashMap<>();
        cited.put("url", resource.url());
        cited.put("method", "GET");
        cited.put("requestBodyHash", "");
        cited.put("status", resource.status());
        if (resource.contentType() != null) {
            cited.put("contentType", resource.contentType());
        }
        cited.put("sha256", resource.sha256());
        return cited;
    }

    /** Each resource as it leaves: an animated image replaced by its still ({@code stills} of the capture script). */
    private static List<ReadResource> frozen(PageDriver driver, PageDocument top, List<Read> read) {
        int head = ((Number) driver.evaluate(top, capture("headBytes"), List.of())).intValue();
        List<Object> may = read.isEmpty() ? List.of() : list(driver.evaluate(top, capture("mayBeAnimated"),
                List.of(read.stream().map(r -> Base64.getEncoder().encodeToString(java.util.Arrays.copyOf(r.bytes(), Math.min(head, r.bytes().length)))).toList())));
        List<Read> candidates = new ArrayList<>();
        for (int index = 0; index < read.size(); index++) {
            if (Boolean.TRUE.equals(may.get(index))) {
                candidates.add(read.get(index));
            }
        }
        List<Object> stills = candidates.isEmpty() ? List.of() : list(driver.evaluate(top, capture("stills"),
                List.of(candidates.stream().map(r -> Base64.getEncoder().encodeToString(r.bytes())).toList())));
        Map<Read, String> stillOf = new java.util.IdentityHashMap<>();
        for (int index = 0; index < candidates.size(); index++) {
            if (stills.get(index) instanceof String svg) {
                stillOf.put(candidates.get(index), svg);
            }
        }
        return read.stream().map(resource -> {
            String svg = stillOf.get(resource);
            byte[] bytes = svg == null ? resource.bytes() : svg.getBytes(StandardCharsets.UTF_8);
            String contentType = svg == null ? resource.contentType() : ANIMATED_IMAGE_MESSAGE_TYPE;
            return new ReadResource(resource.url(), resource.status(), contentType, bytes, sha256Hex(bytes));
        }).toList();
    }

    /** A resource read, typed, and the address its response came from. */
    private record Read(String url, String finalUrl, int status, String contentType, byte[] bytes) {
    }

    /** A response read, its {@code Content-Type} as the site sent it — {@code ""} when none. */
    private record Answered(String url, String finalUrl, int status, String contentTypeHeader, byte[] bytes) {
    }

    private record Round(List<Answered> read, List<String> unreachable) {
    }

    private record Outside(CdpSession session, String userAgent) {
    }

    /** The type of a response: the site's, else the one the browser used, else none. */
    private static Read typed(Answered answer, Map<String, String> types) {
        String fromSite = baseType(answer.contentTypeHeader());
        String contentType = !fromSite.isEmpty() ? fromSite : types.getOrDefault(answer.url(), types.get(answer.finalUrl()));
        return new Read(answer.url(), answer.finalUrl(), answer.status(), contentType, answer.bytes());
    }

    private static String baseType(String header) {
        return header.split(";", 2)[0].trim().toLowerCase(Locale.ROOT);
    }

    /** What the browser holds of the page, on the resource tree of Chromium of the page's target. */
    private static final class BrowserView {

        private final PageDriver driver;
        private final CdpSession session;
        private final Map<String, String> types;
        private final Map<String, Map<String, Object>> held = new LinkedHashMap<>();
        private boolean received;
        private boolean enabled;

        BrowserView(PageDriver driver, CdpSession session) {
            this.driver = driver;
            this.session = session;
            synchronized (TYPES_SEEN) {
                this.types = TYPES_SEEN.computeIfAbsent(driver, ignored -> new LinkedHashMap<>());
            }
            walk(Snapshot.map(session.send("Page.getResourceTree", Map.of()).get("frameTree")));
        }

        private void walk(Map<String, Object> tree) {
            String frameId = (String) Snapshot.map(tree.get("frame")).get("id");
            for (Object item : list(tree.get("resources"))) {
                Map<String, Object> resource = Snapshot.map(item);
                String url = (String) resource.get("url");
                String address = withoutFragment(url);
                String type = baseType(String.valueOf(resource.getOrDefault("mimeType", "")));
                if (!type.isEmpty()) {
                    types.put(address, type);
                }
                if (COPIED.contains(resource.get("type")) && !Boolean.TRUE.equals(resource.get("failed"))
                        && !Boolean.TRUE.equals(resource.get("canceled")) && !held.containsKey(address)) {
                    held.put(address, Map.of("frameId", frameId, "url", url));
                }
            }
            list(tree.get("childFrames")).forEach(child -> walk(Snapshot.map(child)));
        }

        /** The bytes the browser holds for an image or a font it received, or {@code null} when it holds none. */
        byte[] copyOf(String url) {
            Map<String, Object> where = held.get(url);
            if (where == null) {
                return null;
            }
            if (!received) {
                documentsReceived(driver, url);
                received = true;
            }
            Map<String, Object> content;
            try {
                if (!enabled) {
                    // Never disabled after: under Selenium the session is ChromeDriver's own, which needs the Page domain.
                    session.send("Page.enable", Map.of());
                    enabled = true;
                }
                content = session.send("Page.getResourceContent", where);
            } catch (RuntimeException e) {
                // The protocol's refusal is read: no copy, or a named failure.
                if (NO_COPY.matcher(String.valueOf(e.getMessage())).find()) {
                    return null;
                }
                throw new ResourceUnreadableException(url, "the browser's copy could not be read — " + e.getMessage(), e);
            }
            if (!Boolean.TRUE.equals(content.get("base64Encoded"))) {
                throw new ResourceUnreadableException(url, "the browser gave its copy as text, not as the bytes it received", null);
            }
            return Base64.getDecoder().decode((String) content.get("content"));
        }
    }

    private static void documentsReceived(PageDriver driver, String url) {
        for (PageDocument document : driver.documents()) {
            try {
                driver.documentReceived(document);
            } catch (DocumentStillReceivingException e) {
                throw new ResourceUnreadableException(url, "the browser gives its copy once every document of the page is received, and the frame "
                        + e.documentUrl() + " was still receiving its document at the page load timeout — " + e.getMessage(), e);
            } catch (RuntimeException e) {
                // A document leaving the page is not waited for.
                if (!driver.isPageChanging(e)) {
                    throw e;
                }
            }
        }
    }

    private static Round readAll(PageDriver driver, PageDocument document, Map<String, Object> cited, List<String> urls, BrowserView browser, Outside outside) {
        List<Answered> read = new ArrayList<>();
        List<String> readAgain = new ArrayList<>();
        for (String url : urls) {
            byte[] bytes = browser.copyOf(url);
            if (bytes == null) {
                readAgain.add(url);
            } else {
                add(read, kept(url, url, 200, "", bytes));
            }
        }
        String origin = (String) cited.get("origin");
        List<String> ownOrigin = readAgain.stream().filter(url -> originOf(url).equals(origin)).toList();
        List<String> byRequest = new ArrayList<>(readAgain.stream().filter(url -> !originOf(url).equals(origin)).toList());
        List<String> unreachable = new ArrayList<>();
        List<Object> inPage = ownOrigin.isEmpty() ? List.of() : list(driver.evaluate(document, capture("readInPage"), List.of(ownOrigin)));
        for (Object item : inPage) {
            Map<String, Object> answer = Snapshot.map(item);
            String url = (String) answer.get("url");
            if (answer.containsKey("failure")) {
                throw new ResourceUnreadableException(url, "the page's fetch failed — " + answer.get("failure"), null);
            }
            if (answer.containsKey("refused") || answer.containsKey("redirected")) {
                // Refused by the page (its Content Security Policy, or the network), or redirected: read outside the page.
                byRequest.add(url);
                continue;
            }
            add(read, kept(url, url, ((Number) answer.get("status")).intValue(), String.valueOf(answer.get("contentType")),
                    Base64.getDecoder().decode((String) answer.get("base64"))));
        }
        String referrer = (String) cited.get("url");
        for (String url : byRequest) {
            Answered answer = readOutside(outside, url, referrer);
            if (answer == UNREACHABLE) {
                unreachable.add(url);
            } else {
                add(read, answer);
            }
        }
        return new Round(read, unreachable);
    }

    /** No answer came: the network said so before any response. */
    private static final Answered UNREACHABLE = new Answered("", "", 0, "", new byte[0]);

    /**
     * Reads an address outside the page, as the browser would ask for it: the cookies the browser holds
     * for each address of the way, its user agent, the {@code Referer} of its default policy; its
     * redirections followed, the cookies read again at each.
     */
    private static Answered readOutside(Outside outside, String url, String referrer) {
        String address = url;
        for (int redirections = 0; redirections <= MAX_REDIRECTIONS; redirections++) {
            long deadline = System.nanoTime() + OUTSIDE_TIMEOUT.toNanos();
            HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(address)).GET().timeout(OUTSIDE_TIMEOUT)
                    .header("User-Agent", outside.userAgent());
            String cookie = cookieHeader(outside.session(), address);
            if (!cookie.isEmpty()) {
                request.header("Cookie", cookie);
            }
            String referer = refererOf(referrer, address);
            if (referer != null) {
                request.header("Referer", referer);
            }
            HttpResponse<InputStream> response;
            try {
                response = HTTP.send(request.build(), HttpResponse.BodyHandlers.ofInputStream());
            } catch (ConnectException | UnknownHostException | HttpConnectTimeoutException | SSLException e) {
                return UNREACHABLE;
            } catch (IOException e) {
                if (e.getCause() instanceof ConnectException || e.getCause() instanceof UnknownHostException || e.getCause() instanceof SSLException) {
                    return UNREACHABLE;
                }
                throw new ResourceUnreadableException(url, "the SDK's request failed — " + e, e);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new ResourceUnreadableException(url, "interrupted while reading it", e);
            }
            String location = response.headers().firstValue("location").orElse(null);
            int status = response.statusCode();
            if (REDIRECTIONS.contains(status) && location != null) {
                close(url, response.body());
                address = URI.create(address).resolve(location).toString();
                continue;
            }
            if (status < 200 || status >= 300) {
                // A response the check does not cite: its body is not read.
                close(url, response.body());
                return NOT_CITED;
            }
            long declared;
            try {
                declared = response.headers().firstValueAsLong("content-length").orElse(-1);
            } catch (NumberFormatException e) {
                close(url, response.body());
                throw new ResourceUnreadableException(url, "its Content-Length is not a number", e);
            }
            if (declared > MAX_RESOURCE_BYTES) {
                close(url, response.body());
                throw new ResourceTooLargeException(url, declared, MAX_RESOURCE_BYTES);
            }
            Answered answered = kept(url, address, status, response.headers().firstValue("content-type").orElse(""), bounded(url, response.body(), deadline));
            return answered == null ? NOT_CITED : answered;
        }
        throw new ResourceUnreadableException(url, "more than " + MAX_REDIRECTIONS + " redirections, the last to " + address, null);
    }

    /**
     * The body of a response, read as it arrives: the read stops as soon as it passes the most bytes
     * Delta-QA admits of one resource.
     *
     * @throws ResourceTooLargeException when the body is larger than {@link #MAX_RESOURCE_BYTES}
     */
    static byte[] bounded(String url, InputStream body) {
        return bounded(url, body, System.nanoTime() + OUTSIDE_TIMEOUT.toNanos());
    }

    /**
     * The body of a response, read as it arrives within {@code deadline} ({@link System#nanoTime()}):
     * past it, the body is closed under the read, which fails.
     *
     * @throws ResourceUnreadableException when the body has not come whole by the deadline
     */
    static byte[] bounded(String url, InputStream body, long deadline) {
        AtomicReference<IOException> cutFailure = new AtomicReference<>();
        boolean[] cut = {false};
        ScheduledFuture<?> cutter = DEADLINES.schedule(() -> {
            synchronized (cut) {
                cut[0] = true;
            }
            try {
                body.close();
            } catch (IOException e) {
                cutFailure.set(e);
            }
        }, Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS);
        try {
            return read(url, body);
        } catch (ResourceUnreadableException e) {
            synchronized (cut) {
                if (cut[0]) {
                    ResourceUnreadableException late = new ResourceUnreadableException(url,
                            "it did not come whole within " + OUTSIDE_TIMEOUT.toSeconds() + " seconds", e);
                    if (cutFailure.get() != null) {
                        late.addSuppressed(cutFailure.get());
                    }
                    throw late;
                }
            }
            throw e;
        } finally {
            cutter.cancel(false);
        }
    }

    private static byte[] read(String url, InputStream body) {
        try (InputStream in = body) {
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[64 * 1024];
            long total = 0;
            for (int count = in.read(buffer); count != -1; count = in.read(buffer)) {
                total += count;
                if (total > MAX_RESOURCE_BYTES) {
                    throw new ResourceTooLargeException(url, total, MAX_RESOURCE_BYTES);
                }
                out.write(buffer, 0, count);
            }
            return out.toByteArray();
        } catch (IOException e) {
            throw new ResourceUnreadableException(url, "its body could not be read — " + e, e);
        }
    }

    /** Closes the body of a response left unread. */
    private static void close(String url, InputStream body) {
        try {
            body.close();
        } catch (IOException e) {
            throw new ResourceUnreadableException(url, "its response could not be closed — " + e, e);
        }
    }

    /** A response read that the check does not cite: not 2xx, or empty. */
    private static final Answered NOT_CITED = new Answered("", "", 0, "", new byte[0]);

    private static void add(List<Answered> read, Answered answer) {
        if (answer != null && answer != NOT_CITED) {
            read.add(answer);
        }
    }

    /**
     * The {@code Cookie} header the browser would send to {@code address}: the cookies it holds for it,
     * the longest path first (RFC 6265 § 5.4), then by name — the header every SDK sends.
     */
    static String cookieHeader(CdpSession session, String address) {
        List<Map<String, Object>> cookies = new ArrayList<>(list(session.send("Network.getCookies", Map.of("urls", List.of(address))).get("cookies"))
                .stream().map(Snapshot::map).toList());
        cookies.sort(Comparator.<Map<String, Object>>comparingInt(c -> -String.valueOf(c.get("path")).length())
                .thenComparing(c -> String.valueOf(c.get("name"))));
        return String.join("; ", cookies.stream().map(c -> {
            String name = String.valueOf(c.get("name"));
            return name.isEmpty() ? String.valueOf(c.get("value")) : name + "=" + c.get("value");
        }).toList());
    }

    /**
     * The {@code Referer} the browser sends by its default policy ({@code strict-origin-when-cross-origin}):
     * the address of the document, without its fragment, to its own origin; its origin alone to another;
     * none from {@code https:} to {@code http:}, nor from a document without an address of the network.
     */
    static String refererOf(String documentUrl, String target) {
        URI from;
        try {
            from = URI.create(documentUrl);
        } catch (IllegalArgumentException e) {
            return null;
        }
        URI to = URI.create(target);
        String scheme = from.getScheme();
        if (!"http".equals(scheme) && !"https".equals(scheme) || "https".equals(scheme) && "http".equals(to.getScheme())) {
            return null;
        }
        if (originOf(documentUrl).equals(originOf(target))) {
            return withoutFragment(documentUrl);
        }
        return originOf(documentUrl) + "/";
    }

    /** The origin of an address, as the page writes it ({@code self.origin}): the default port left out. */
    static String originOf(String url) {
        URI uri = URI.create(url);
        int port = uri.getPort();
        boolean defaultPort = port == -1 || "http".equals(uri.getScheme()) && port == 80 || "https".equals(uri.getScheme()) && port == 443;
        return uri.getScheme() + "://" + uri.getHost() + (defaultPort ? "" : ":" + port);
    }

    private static String withoutFragment(String url) {
        int hash = url.indexOf('#');
        return hash < 0 ? url : url.substring(0, hash);
    }

    /** The response read, or nothing when it is not one the check cites (not 2xx, or empty). */
    private static Answered kept(String url, String finalUrl, int status, String contentTypeHeader, byte[] bytes) {
        if (status < 200 || status >= 300 || bytes.length == 0) {
            return null;
        }
        return new Answered(url, finalUrl, status, contentTypeHeader, bytes);
    }

    private static List<String> flat(Object lists) {
        List<String> flat = new ArrayList<>();
        list(lists).forEach(each -> flat.addAll(Snapshot.strings(each)));
        return flat;
    }

    @SuppressWarnings("unchecked")
    private static List<Object> list(Object value) {
        return value instanceof List<?> list ? (List<Object>) list : List.of();
    }
}
