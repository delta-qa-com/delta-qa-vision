package com.deltaqa.vision.sdk.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.deltaqa.vision.sdk.DeltaQaUnreachableException;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** A gate that sends its headers then stalls its body is cut at the timeout of the call, never waited for. */
@DisplayName("the timeout of a call to the gate")
class GateTimeoutHttpTest {

    @Test
    @DisplayName("bounds the whole answer, its body included")
    void boundsTheWholeAnswer() throws IOException {
        CountDownLatch released = new CountDownLatch(1);
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/", exchange -> {
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(200, 100);
            exchange.getResponseBody().write('{');
            exchange.getResponseBody().flush();
            try {
                released.await(30, TimeUnit.SECONDS);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            exchange.close();
        });
        server.start();
        try {
            VisionGate gate = new VisionGate("http://127.0.0.1:" + server.getAddress().getPort(), "dqa_test", Duration.ofMillis(500));
            long start = System.nanoTime();

            assertThatThrownBy(() -> gate.sendCheck(Map.of("name", "Cart")))
                    .isInstanceOf(DeltaQaUnreachableException.class).hasMessageContaining("whole within");

            assertThat(TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - start)).isLessThan(5);
        } finally {
            released.countDown();
            server.stop(0);
        }
    }
}
