package com.deltaqa.vision.sdk.core;

import com.deltaqa.vision.sdk.DeltaQaApiException;
import com.deltaqa.vision.sdk.DeltaQaConfigurationException;
import com.deltaqa.vision.sdk.DeltaQaUnreachableException;
import com.fasterxml.jackson.annotation.JsonInclude;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.DeserializationFeature;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;
import java.net.URI;
import java.net.URLEncoder;
import java.net.http.HttpClient;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * The Vision gate of one Delta-QA server, reached with the API key of one workspace: one method per
 * route of {@code openapi/v1.yaml} the SDK calls — the same as the gate of the JavaScript SDK.
 *
 * <p>Invariant: the key leaves only in the {@code Authorization} header, and is taken out of every
 * text an error shows.</p>
 */
public final class VisionGate {

    /** The path of the Vision API v1, under the root of the server. */
    public static final String API_PATH = "/api/vision/v1";

    /** The variable the API key is read from: the only one the SDK reads it from. */
    public static final String API_KEY_VARIABLE = "DELTAQA_API_KEY";

    /** The root of the Delta-QA server, the SaaS when absent. */
    public static final String SERVER_URL_VARIABLE = "DELTAQA_SERVER_URL";

    /** The Delta-QA SaaS — the server of {@code openapi/v1.yaml}. */
    public static final String SAAS_SERVER_URL = "https://api.delta-qa.com";

    /** The JSON of the gate: absent fields left out, fields the SDK does not know yet passed over. */
    public static final ObjectMapper JSON = JsonMapper.builder()
            .changeDefaultPropertyInclusion(inclusion -> inclusion.withValueInclusion(JsonInclude.Include.NON_NULL))
            .configure(DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, false)
            .build();

    private static final String KEY_SHOWN_AS = "[API key]";
    private static final Pattern HEADER_SAFE = Pattern.compile("^[\\x21-\\x7e]+$");

    private final String serverUrl;
    private final String apiKey;
    /** One client for every gate: a client per test would leave its selector thread behind each time. */
    private static final HttpClient HTTP = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(30)).build();

    public VisionGate(String serverUrl, String apiKey) {
        this.serverUrl = serverUrl;
        this.apiKey = apiKey;
    }

    /**
     * The gate the environment names: the key of {@link #API_KEY_VARIABLE}, the server of
     * {@link #SERVER_URL_VARIABLE}.
     *
     * @throws DeltaQaConfigurationException naming the variable to set
     */
    public static VisionGate fromEnvironment(Map<String, String> env) {
        return new VisionGate(serverUrlOf(env), apiKeyOf(env));
    }

    static String apiKeyOf(Map<String, String> env) {
        String variable = API_KEY_VARIABLE;
        String key = env.get(variable);
        if (key == null) {
            throw new DeltaQaConfigurationException("No Delta-QA API key: set " + variable + " to an API key of your workspace — Settings → Workspace → API keys in Delta-QA", variable);
        }
        if (key.isEmpty()) {
            throw new DeltaQaConfigurationException(variable + " is set but empty: give it an API key of your workspace", variable);
        }
        if (!HEADER_SAFE.matcher(key).matches()) {
            throw new DeltaQaConfigurationException(
                    variable + " holds a character an HTTP header cannot carry (a space, a line break…): give it the key alone", variable);
        }
        return key;
    }

    static String serverUrlOf(Map<String, String> env) {
        String value = env.get(SERVER_URL_VARIABLE);
        if (value == null) {
            return SAAS_SERVER_URL;
        }
        URI uri;
        try {
            uri = URI.create(value);
        } catch (IllegalArgumentException e) {
            uri = null;
        }
        if (uri == null || !("http".equals(uri.getScheme()) || "https".equals(uri.getScheme())) || uri.getHost() == null) {
            throw new DeltaQaConfigurationException(SERVER_URL_VARIABLE + " is not an http(s) address: \"" + value
                    + "\" — give the root of the Delta-QA server, e.g. " + SAAS_SERVER_URL, SERVER_URL_VARIABLE);
        }
        return value.replaceAll("/+$", "");
    }

    public String serverUrl() {
        return serverUrl;
    }

    /** {@code POST /launches}: opens a launch of a Vision test, in an environment, under a branch. */
    public JsonNode openLaunch(Map<String, Object> request) {
        return json(call("POST", "/launches", jsonOf(request), "application/json", null));
    }

    /** {@code POST /resources/missing}: the hashes declared that the workspace lacks, in the order declared. */
    public List<String> declareResources(List<String> sha256) {
        JsonNode missing = json(call("POST", "/resources/missing", jsonOf(Map.of("sha256", sha256)), "application/json", null)).path("sha256");
        return JSON.convertValue(missing, JSON.getTypeFactory().constructCollectionType(List.class, String.class));
    }

    /** {@code PUT /resources/{sha256}}: the raw bytes of a resource; Delta-QA recomputes their hash. */
    public void sendResource(String sha256, String contentType, byte[] bytes, String url) {
        call("PUT", "/resources/" + encoded(sha256), bytes, contentType, "the resource " + url);
    }

    /** {@code POST /launches/{launchId}/checks}: a page becomes a step of the launch. */
    public JsonNode addCheck(String launchId, Map<String, Object> request) {
        return json(call("POST", "/launches/" + encoded(launchId) + "/checks", jsonOf(request), "application/json", null));
    }

    /** {@code POST /launches/{launchId}/close}: Delta-QA compares the launch in the background. */
    public void closeLaunch(String launchId) {
        call("POST", "/launches/" + encoded(launchId) + "/close", null, null, null);
    }

    /** {@code GET /launches/{launchId}}: the result of the launch, as Delta-QA decides it. */
    public JsonNode readLaunch(String launchId, Duration timeout) {
        return json(call("GET", "/launches/" + encoded(launchId), null, null, null, timeout));
    }

    private Call call(String method, String path, byte[] body, String contentType, String subject) {
        return call(method, path, body, contentType, subject, Duration.ofMinutes(5));
    }

    private Call call(String method, String path, byte[] body, String contentType, String subject, Duration timeout) {
        String url = serverUrl + API_PATH + path;
        HttpRequest.Builder request = HttpRequest.newBuilder(URI.create(url))
                .timeout(timeout)
                .header("Accept", "application/json")
                .header("Authorization", "Bearer " + apiKey);
        if (body == null) {
            request.method(method, HttpRequest.BodyPublishers.noBody());
        } else {
            request.header("Content-Type", contentType).method(method, HttpRequest.BodyPublishers.ofByteArray(body));
        }
        HttpResponse<String> response;
        // The request's own timeout ends at the headers: the whole answer, its body included, is bounded here.
        CompletableFuture<HttpResponse<String>> answer = HTTP.sendAsync(request.build(), HttpResponse.BodyHandlers.ofString(StandardCharsets.UTF_8));
        try {
            response = answer.get(timeout.toMillis(), TimeUnit.MILLISECONDS);
        } catch (TimeoutException e) {
            answer.cancel(true);
            throw new DeltaQaUnreachableException(shown("Delta-QA did not answer " + method + " " + url + " whole within " + timeout.toSeconds() + " s"), e);
        } catch (ExecutionException e) {
            throw new DeltaQaUnreachableException(shown("Delta-QA unreachable: " + method + " " + url + " — " + e.getCause()), e.getCause());
        } catch (InterruptedException e) {
            answer.cancel(true);
            Thread.currentThread().interrupt();
            throw new DeltaQaUnreachableException(shown("Interrupted while asking Delta-QA: " + method + " " + url), e);
        }
        Call call = new Call(method, URI.create(url).getPath(), response.statusCode(), response.body(), subject);
        if (call.status() < 200 || call.status() >= 300) {
            throw refusal(call);
        }
        return call;
    }

    private JsonNode json(Call call) {
        try {
            return JSON.readTree(call.text());
        } catch (JacksonException e) {
            // The parsing error quotes the body, which may echo the key: never its cause; the message shows the body, the key taken out.
            throw new DeltaQaApiException(shown("Delta-QA answered " + call.method() + " " + call.path() + " with HTTP " + call.status()
                    + " and a body that is not JSON — " + call.text()), call.status(), null, null, Map.of());
        }
    }

    private DeltaQaApiException refusal(Call call) {
        String about = call.subject() == null ? "" : " (" + call.subject() + ")";
        String prefix = "Delta-QA refused " + call.method() + " " + call.path() + about + ": HTTP " + call.status();
        JsonNode body;
        try {
            body = JSON.readTree(call.text());
        } catch (JacksonException e) {
            body = null;
        }
        if (body == null || !body.path("code").isString()) {
            return new DeltaQaApiException(shown(prefix + " — " + call.text()), call.status(), null, null, Map.of());
        }
        String code = body.path("code").asString();
        String message = body.path("message").asString("");
        String ticket = body.path("ticket").isString() ? body.path("ticket").asString() : null;
        Map<String, Object> params = JSON.convertValue(body.path("params").isObject() ? body.path("params") : JSON.createObjectNode(),
                JSON.getTypeFactory().constructMapType(Map.class, String.class, Object.class));
        String details = params.isEmpty() ? "" : " " + new String(jsonOf(params), StandardCharsets.UTF_8);
        return new DeltaQaApiException(shown(prefix + " " + code + (message.isEmpty() ? "" : " — " + message) + details
                + (ticket == null ? "" : " (ticket " + ticket + ")")), call.status(), code, ticket, params);
    }

    /** A text the SDK shows, the key taken out — a server or a proxy may echo it. */
    private String shown(String text) {
        return text.replace(apiKey, KEY_SHOWN_AS);
    }

    static byte[] jsonOf(Object value) {
        try {
            return JSON.writeValueAsBytes(value);
        } catch (JacksonException e) {
            throw new IllegalArgumentException("A request of the gate cannot be written as JSON", e);
        }
    }

    private static String encoded(String segment) {
        return URLEncoder.encode(segment, StandardCharsets.UTF_8).replace("+", "%20");
    }

    private record Call(String method, String path, int status, String text, String subject) {
    }

    @Override
    public String toString() {
        return "VisionGate[" + serverUrl + "]";
    }
}
