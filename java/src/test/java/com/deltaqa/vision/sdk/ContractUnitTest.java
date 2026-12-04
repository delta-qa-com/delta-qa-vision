package com.deltaqa.vision.sdk;

import static org.assertj.core.api.Assertions.assertThat;

import com.deltaqa.vision.sdk.core.CaptureScript;
import com.deltaqa.vision.sdk.core.Resources;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.dataformat.yaml.YAMLFactory;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Base64;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * What the Java SDK shares with every SDK and with the server, read where it is written once: the
 * vectors of the SHA-256, the contract of the gate ({@code contract/openapi/v1.yaml}), the capture script
 * ({@code capture/}).
 */
@DisplayName("the contracts the Java SDK shares")
class ContractUnitTest {

    private static final Path REPOSITORY = Path.of("..");
    private static final Path VECTORS = REPOSITORY.resolve("contract/sha256-vectors.json");
    private static final Path CONTRACT = REPOSITORY.resolve("contract/openapi/v1.yaml");
    private static final Path CAPTURE = REPOSITORY.resolve("capture/delta-qa-capture.js");

    @Test
    @DisplayName("the SHA-256 of a resource is the server's: the shared vectors")
    void theSha256IsTheServers() throws IOException {
        JsonNode vectors = new ObjectMapper().readTree(VECTORS.toFile()).path("vectors");
        assertThat(vectors).isNotEmpty();
        for (JsonNode vector : vectors) {
            byte[] bytes = Base64.getDecoder().decode(vector.path("base64").asText());
            assertThat(Resources.sha256Hex(bytes)).as(vector.path("name").asText()).isEqualTo(vector.path("sha256").asText());
        }
    }

    @Test
    @DisplayName("the routes the gate calls are those of openapi/v1.yaml, with their methods")
    void theRoutesAreTheContracts() throws IOException {
        JsonNode paths = yaml().path("paths");
        for (List<String> route : List.of(List.of("post", "/launches"), List.of("get", "/launches/{launchId}"), List.of("post", "/launches/{launchId}/checks"),
                List.of("post", "/launches/{launchId}/close"), List.of("post", "/resources/missing"), List.of("put", "/resources/{sha256}"))) {
            assertThat(paths.path(route.get(1)).has(route.get(0))).as(route.toString()).isTrue();
        }
    }

    @Test
    @DisplayName("the fields the SDK sends are those of the schemas, their required ones included")
    void theFieldsAreTheSchemas() throws IOException {
        JsonNode schemas = yaml().path("components").path("schemas");
        assertFields(schemas.path("OpenLaunchRequest"), Set.of("appName", "testKey", "testName", "commit", "tag", "branch", "baseBranch", "environment"),
                Set.of("browser"));
        assertFields(schemas.path("Environment"), Set.of("browser", "width", "height", "language", "timezone", "colorScheme"), Set.of());
        assertFields(schemas.path("CheckRequest"), Set.of("name", "url", "title", "html", "engineStyles", "resources", "zones"), Set.of());
        assertFields(schemas.path("CitedResource"), Set.of("url", "method", "requestBodyHash", "status", "contentType", "sha256"), Set.of());
        assertFields(schemas.path("DeclareResourcesRequest"), Set.of("sha256"), Set.of());
    }

    @Test
    @DisplayName("the jar carries the capture script of capture/ — none missing, none behind")
    void theJarCarriesTheCaptureScript() throws IOException {
        assertThat(CAPTURE).as("the capture script of the repository").exists();
        assertThat(CaptureScript.source()).isEqualTo(Files.readString(CAPTURE));
    }

    /**
     * The properties of {@code schema} are those the SDK sends and those it leaves out on purpose, every
     * one left out optional, and every required one among those sent.
     */
    private static void assertFields(JsonNode schema, Set<String> sent, Set<String> notSent) {
        Set<String> properties = new HashSet<>();
        schema.path("properties").fieldNames().forEachRemaining(properties::add);
        Set<String> known = new HashSet<>(sent);
        known.addAll(notSent);
        assertThat(properties).as("the properties of the schema").containsExactlyInAnyOrderElementsOf(known);
        schema.path("required").forEach(required -> assertThat(sent).contains(required.asText()));
    }

    private static JsonNode yaml() throws IOException {
        return new ObjectMapper(new YAMLFactory()).readTree(CONTRACT.toFile());
    }
}
