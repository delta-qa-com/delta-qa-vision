package com.deltaqa.vision.sdk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.TimeUnit;
import java.util.stream.StreamSupport;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIf;
import com.microsoft.playwright.Browser;
import com.microsoft.playwright.BrowserType;
import com.microsoft.playwright.Page;
import com.microsoft.playwright.Playwright;
import org.openqa.selenium.WebDriver;
import org.openqa.selenium.chrome.ChromeDriver;
import org.openqa.selenium.chrome.ChromeOptions;

/**
 * The same page, in the same Google Chrome, taken by the Java SDK on Selenium and by the JavaScript
 * SDK on Playwright: the same HTML, the same resources with the same SHA-256, the same zone — the
 * proof, across languages, that every SDK sends the same files. The Java side sends to a local gate;
 * the JavaScript side is played by {@code test/conformance/take-with-playwright.mjs} of the JavaScript SDK, on its build
 * (dist/).
 */
@DisplayName("the same files as the JavaScript SDK")
@EnabledIf("chromeAndTheJavaScriptSdk")
class SameFilesAsJavaScriptBrowserTest {

    private static final ObjectMapper JSON = new ObjectMapper();
    private static final byte[] PNG = Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==");
    private static final Path SCRIPT = Path.of("../js/test/conformance/take-with-playwright.mjs");

    private static HttpServer shop;
    private static HttpServer cdn;
    private static HttpServer gate;
    private static final List<Received> RECEIVED = new CopyOnWriteArrayList<>();
    private static WebDriver driver;

    private record Received(String method, String path, byte[] body) {
    }

    static boolean chromeAndTheJavaScriptSdk() {
        return Files.exists(Path.of("/Applications/Google Chrome.app")) && Files.exists(Path.of("../js/dist/esm/adapters/playwright/driver.js"));
    }

    @BeforeAll
    static void start() throws IOException {
        cdn = server();
        String cdnUrl = "http://127.0.0.1:" + cdn.getAddress().getPort();
        shop = server();
        serve(shop, "/shop", "text/html", ("<!doctype html><html><head><title>Shop</title><link rel=\"stylesheet\" href=\"/main.css\"><link rel=\"stylesheet\" href=\""
                + cdnUrl + "/theme.css\"></head>\n      <body><img id=\"logo\" src=\"/logo.png\"><input id=\"name\" value=\"\"><p id=\"price\">42 €</p><time id=\"now\">12:00</time>\n"
                + "      <iframe src=\"" + cdnUrl + "/widget\" width=\"100\" height=\"40\"></iframe></body></html>").getBytes(StandardCharsets.UTF_8));
        serve(shop, "/main.css", "text/css", ".a { background: url(/bg.png) }".getBytes(StandardCharsets.UTF_8));
        serve(shop, "/logo.png", "image/png", png("logo"));
        serve(shop, "/bg.png", "image/png", png("bg"));
        serve(cdn, "/theme.css", "text/css", "@import \"more.css\"; .t { background: url(t.png) }".getBytes(StandardCharsets.UTF_8));
        serve(cdn, "/more.css", "text/css", ".m { color: red }".getBytes(StandardCharsets.UTF_8));
        serve(cdn, "/t.png", "image/png", png("t"));
        serve(cdn, "/w.png", "image/png", png("w"));
        serve(cdn, "/widget", "text/html", "<!doctype html><html><body><img src=\"/w.png\"><b>widget</b></body></html>".getBytes(StandardCharsets.UTF_8));
        gate = server();
        gate.createContext("/", SameFilesAsJavaScriptBrowserTest::answerAsDeltaQa);
        shop.start();
        cdn.start();
        gate.start();
        driver = new ChromeDriver(new ChromeOptions().addArguments("--headless=new", "--window-size=1280,720", "--force-device-scale-factor=1"));
    }

    @AfterAll
    static void stop() {
        if (driver != null) {
            driver.quit();
        }
        for (HttpServer server : new HttpServer[] {shop, cdn, gate}) {
            if (server != null) {
                server.stop(0);
            }
        }
    }

    @Test
    @DisplayName("a check of the Java SDK on Selenium sends what the JavaScript SDK on Playwright sends of the same page")
    void sendsWhatTheJavaScriptSdkSends() throws IOException, InterruptedException {
        RECEIVED.clear();
        String url = "http://127.0.0.1:" + shop.getAddress().getPort() + "/shop";
        driver.get(url);
        ((org.openqa.selenium.JavascriptExecutor) driver).executeScript("document.getElementById('name').value = 'Ada'");
        Map<String, String> env = Map.of("DELTAQA_API_KEY", "dqa_test", "DELTAQA_SERVER_URL", "http://127.0.0.1:" + gate.getAddress().getPort());

        VisionCheck sent = Vision.open(driver, VisionSettings.of("shop", "Shop", "c0ffee", null, "main", null), env)
                .check("Shop", CheckSettings.ignore("#now"));

        assertSentWhatTheJavaScriptSdkSends(url, sent);
    }

    @Test
    @DisplayName("a check of the Java SDK on Playwright sends what the JavaScript SDK on Playwright sends of the same page")
    void onPlaywrightSendsWhatTheJavaScriptSdkSends() throws IOException, InterruptedException {
        RECEIVED.clear();
        String url = "http://127.0.0.1:" + shop.getAddress().getPort() + "/shop";
        Map<String, String> env = Map.of("DELTAQA_API_KEY", "dqa_test", "DELTAQA_SERVER_URL", "http://127.0.0.1:" + gate.getAddress().getPort());
        try (Playwright playwright = Playwright.create();
                Browser browser = playwright.chromium().launch(new BrowserType.LaunchOptions().setChannel("chrome"))) {
            Page page = browser.newContext(new Browser.NewContextOptions().setViewportSize(1280, 720)).newPage();
            page.navigate(url);
            page.evaluate("() => { document.getElementById('name').value = 'Ada'; }");

            VisionCheck sent = PlaywrightVision.open(page, VisionSettings.of("shop", "Shop", "c0ffee", null, "main", null), env)
                    .check("Shop", CheckSettings.ignore(page.locator("#now")));

            assertSentWhatTheJavaScriptSdkSends(url, sent);
        }
    }

    private static void assertSentWhatTheJavaScriptSdkSends(String url, VisionCheck sent) throws IOException, InterruptedException {
        assertThat(sent.sizes()).singleElement().satisfies(size -> {
            assertThat(size.checkId()).isEqualTo("c1");
            assertThat(size.isNew()).isTrue();
            assertThat(size.comparisonUrl()).isEqualTo("https://app.delta-qa.example/comparisons/c1");
        });
        assertThat(RECEIVED).extracting(Received::path).noneMatch(path -> path.contains("/launches"));
        JsonNode check = JSON.readTree(only("POST", "/api/vision/v1/checks").body());
        assertThat(check.path("name").asString()).isEqualTo("Shop");
        assertThat(check.path("testKey").asString()).isEqualTo("shop");
        assertThat(check.path("testName").asString()).isEqualTo("Shop");
        assertThat(check.path("commit").asString()).isEqualTo("c0ffee");
        assertThat(check.path("branch").asString()).isEqualTo("main");
        assertThat(check.has("tag")).isFalse();
        assertThat(check.has("baseBranch")).isFalse();
        JsonNode environment = check.path("environment");
        assertThat(environment.path("browser").asString()).isEqualTo("CHROMIUM");
        JsonNode reference = takenByJavaScript(url, environment.path("width").asInt(), environment.path("height").asInt());
        assertThat(check.path("html").asString()).isEqualTo(reference.path("html").asString());
        assertThat(sorted(check.path("resources"))).isEqualTo(sorted(reference.path("resources")));
        assertThat(check.path("zones")).isEqualTo(reference.path("zones"));
        assertThat(check.path("html").asString()).contains("Ada").contains("widget").doesNotContain("cd_frame_id_");
        assertThat(check.path("resources")).hasSize(7);
    }

    @Test
    @DisplayName("a name sent again in the test is sent a second time, without an error: the last one replaces the former in Delta-QA")
    void sendsANameSentAgain() {
        RECEIVED.clear();
        driver.get("http://127.0.0.1:" + shop.getAddress().getPort() + "/shop");
        Map<String, String> env = Map.of("DELTAQA_API_KEY", "dqa_test", "DELTAQA_SERVER_URL", "http://127.0.0.1:" + gate.getAddress().getPort());
        VisionTest vision = Vision.open(driver, VisionSettings.of("shop", "Shop", "c0ffee", null, "main", null), env);

        vision.check("Shop");
        VisionCheck again = vision.check("Shop");

        assertThat(again.name()).isEqualTo("Shop");
        assertThat(RECEIVED).filteredOn(received -> received.method().equals("POST") && received.path().equals("/api/vision/v1/checks"))
                .extracting(received -> JSON.readTree(received.body()).path("name").asString()).containsExactly("Shop", "Shop");
    }

    @Test
    @DisplayName("a test checks from the top document: from inside a frame, it is refused, naming how to come back")
    void refusesACheckFromAFrame() {
        driver.get("http://127.0.0.1:" + shop.getAddress().getPort() + "/shop");
        driver.switchTo().frame(0);
        try {
            Map<String, String> env = Map.of("DELTAQA_API_KEY", "dqa_test", "DELTAQA_SERVER_URL", "http://127.0.0.1:" + gate.getAddress().getPort());
            assertThatThrownBy(() -> Vision.open(driver, VisionSettings.of("frame", "Frame", "c0ffee", null, "main", null), env))
                    .hasMessageContaining("check from the top document");
        } finally {
            driver.switchTo().defaultContent();
        }
    }

    /** What the JavaScript SDK sends of the page, at this size. */
    private static JsonNode takenByJavaScript(String url, int width, int height) throws IOException, InterruptedException {
        Process node = new ProcessBuilder("node", SCRIPT.toString(), url, String.valueOf(width), String.valueOf(height), "Ada", "#now")
                .redirectError(ProcessBuilder.Redirect.INHERIT).start();
        byte[] out = node.getInputStream().readAllBytes();
        assertThat(node.waitFor(120, TimeUnit.SECONDS)).isTrue();
        assertThat(node.exitValue()).as("the JavaScript SDK took the page").isZero();
        return JSON.readTree(out);
    }

    /** Each resource by its address: what identifies the file sent — its address, its status, its type, its hash. */
    private static List<String> sorted(JsonNode resources) {
        return StreamSupport.stream(resources.spliterator(), false)
                .map(resource -> String.join(" ", resource.path("url").asString(), resource.path("status").asString(), resource.path("contentType").asString(),
                        resource.path("sha256").asString()))
                .sorted(Comparator.naturalOrder()).toList();
    }

    private static Received only(String method, String path) {
        List<Received> matching = RECEIVED.stream().filter(received -> received.method().equals(method) && received.path().equals(path)).toList();
        assertThat(matching).as(method + " " + path).hasSize(1);
        return matching.get(0);
    }

    /** A local Delta-QA: it lacks every resource, and takes the check c1, new. */
    private static void answerAsDeltaQa(HttpExchange exchange) throws IOException {
        byte[] body = exchange.getRequestBody().readAllBytes();
        String method = exchange.getRequestMethod();
        String path = exchange.getRequestURI().getPath();
        RECEIVED.add(new Received(method, path, body));
        String answer;
        int status = 200;
        if (path.endsWith("/resources/missing")) {
            List<String> hashes = new ArrayList<>();
            JSON.readTree(body).path("sha256").forEach(hash -> hashes.add(hash.asString()));
            answer = JSON.writeValueAsString(Map.of("sha256", hashes));
        } else if (method.equals("PUT")) {
            status = 201;
            answer = "";
        } else if (path.endsWith("/checks") && method.equals("POST")) {
            status = 201;
            answer = "{\"checkId\":\"c1\",\"isNew\":true,\"comparisonUrl\":\"https://app.delta-qa.example/comparisons/c1\"}";
        } else {
            status = 404;
            answer = "{\"code\":\"NOT_FOUND\",\"message\":\"No such route\",\"params\":{},\"ticket\":\"t1\"}";
        }
        byte[] bytes = answer.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("Content-Type", "application/json");
        exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
        if (bytes.length > 0) {
            exchange.getResponseBody().write(bytes);
        }
        exchange.close();
    }

    private static HttpServer server() throws IOException {
        return HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    }

    private static void serve(HttpServer server, String path, String type, byte[] body) {
        server.createContext(path, exchange -> {
            exchange.getResponseHeaders().add("Content-Type", type);
            exchange.getResponseHeaders().add("Cache-Control", "no-store");
            exchange.sendResponseHeaders(200, body.length);
            exchange.getResponseBody().write(body);
            exchange.close();
        });
    }

    private static byte[] png(String name) {
        byte[] suffix = name.getBytes(StandardCharsets.UTF_8);
        byte[] bytes = new byte[PNG.length + suffix.length];
        System.arraycopy(PNG, 0, bytes, 0, PNG.length);
        System.arraycopy(suffix, 0, bytes, PNG.length, suffix.length);
        return bytes;
    }
}
