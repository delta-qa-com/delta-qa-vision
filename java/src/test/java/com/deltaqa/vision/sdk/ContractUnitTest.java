package com.deltaqa.vision.sdk;

import static org.assertj.core.api.Assertions.assertThat;

import com.deltaqa.vision.sdk.core.CaptureScript;
import com.deltaqa.vision.sdk.core.Resources;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.dataformat.yaml.YAMLMapper;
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
            byte[] bytes = Base64.getDecoder().decode(vector.path("base64").asString());
            assertThat(Resources.sha256Hex(bytes)).as(vector.path("name").asString()).isEqualTo(vector.path("sha256").asString());
        }
    }

    @Test
    @DisplayName("the routes the gate calls are those of openapi/v1.yaml, with their methods")
    void theRoutesAreTheContracts() throws IOException {
        JsonNode paths = yaml().path("paths");
        for (List<String> route : List.of(List.of("post", "/checks"), List.of("post", "/resources/missing"), List.of("put", "/resources/{sha256}"))) {
            assertThat(paths.path(route.get(1)).has(route.get(0))).as(route.toString()).isTrue();
        }
    }

    @Test
    @DisplayName("the fields the SDK sends are those of the schemas, their required ones included")
    void theFieldsAreTheSchemas() throws IOException {
        JsonNode schemas = yaml().path("components").path("schemas");
        assertFields(schemas.path("SendCheckRequest"), Set.of("appName", "testKey", "testName", "environment", "commit", "tag", "branch", "baseBranch",
                "name", "url", "title", "html", "engineStyles", "resources", "zones"), Set.of("browser"));
        assertFields(schemas.path("Environment"), Set.of("browser", "width", "height", "language", "timezone", "colorScheme"), Set.of());
        assertFields(schemas.path("CitedResource"), Set.of("url", "method", "requestBodyHash", "status", "contentType", "sha256"), Set.of());
        assertFields(schemas.path("DeclareResourcesRequest"), Set.of("sha256"), Set.of());
    }

    @Test
    @DisplayName("the fields the SDK reads of a check sent are required by its answer, SentCheck")
    void theFieldsReadAreTheAnswers() throws IOException {
        JsonNode sentCheck = yaml().path("components").path("schemas").path("SentCheck");
        Set<String> required = new HashSet<>();
        sentCheck.path("required").forEach(field -> required.add(field.asString()));
        assertThat(required).contains("checkId", "isNew", "comparisonUrl");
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
        Set<String> properties = new HashSet<>(schema.path("properties").propertyNames());
        Set<String> known = new HashSet<>(sent);
        known.addAll(notSent);
        assertThat(properties).as("the properties of the schema").containsExactlyInAnyOrderElementsOf(known);
        schema.path("required").forEach(required -> assertThat(sent).contains(required.asString()));
    }

    private static JsonNode yaml() throws IOException {
        return new YAMLMapper().readTree(CONTRACT.toFile());
    }
}
