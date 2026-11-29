package com.deltaqa.vision.sdk.core;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.deltaqa.vision.sdk.ResourceTooLargeException;
import com.deltaqa.vision.sdk.ResourceUnreadableException;
import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * What the core gives back on every path, a failure halfway included: the notes erased, the frame tags
 * let go, the sessions of Chromium's protocol closed, the read of a body stopped past the limit. A page
 * of two documents, played by a fake adapter that names each call of the capture script.
 */
@DisplayName("what the core gives back on every path")
class LeaksUnitTest {

    @Test
    @DisplayName("a frame whose mark fails lets go of its tag; the session is closed and the notes erased")
    void aFailedMarkLetsGoOfTheTag() {
        FakePage page = new FakePage();
        page.failing.put("markFrame", "mark refused");

        assertThatThrownBy(() -> Snapshot.take(page)).hasMessage("mark refused");

        assertThat(page.held).isEmpty();
        assertThat(page.calls).contains("eraseNotes top", "eraseNotes frame", "Runtime.releaseObjectGroup");
        assertThat(page.closedSessions).isEqualTo(page.openedSessions).isEqualTo(1);
    }

    @Test
    @DisplayName("a frame whose reading fails lets go of its tag")
    void aFailedReadLetsGoOfTheTag() {
        FakePage page = new FakePage();
        page.failing.put("serialize frame", "frame unreadable");

        assertThatThrownBy(() -> Snapshot.take(page)).hasMessage("frame unreadable");

        assertThat(page.held).isEmpty();
        assertThat(page.closedSessions).isEqualTo(1);
    }

    @Test
    @DisplayName("a frame whose mark cannot be taken off still lets go of its tag; the first failure is thrown")
    void aFailedUnmarkStillLetsGo() {
        FakePage page = new FakePage();
        page.failing.put("unmarkFrame", "unmark refused");

        assertThatThrownBy(() -> Snapshot.take(page)).hasMessage("unmark refused");

        assertThat(page.held).isEmpty();
        assertThat(page.calls).contains("eraseNotes top", "eraseNotes frame");
        assertThat(page.closedSessions).isEqualTo(1);
    }

    @Test
    @DisplayName("a note that fails in a frame erases the note already written in the top document")
    void aFailedNoteErasesTheNotesWritten() {
        FakePage page = new FakePage();
        page.failing.put("note frame", "note refused");

        assertThatThrownBy(() -> Snapshot.take(page)).hasMessage("note refused");

        assertThat(page.calls).containsSubsequence("note top", "note frame", "eraseNotes top");
        assertThat(page.closedSessions).isEqualTo(1);
    }

    @Test
    @DisplayName("a failure to erase the notes is attached to the failure of the take, which is thrown")
    void aFailedEraseIsAttached() {
        FakePage page = new FakePage();
        page.failing.put("serialize top", "page unreadable");
        page.failing.put("eraseNotes top", "erase refused");

        assertThatThrownBy(() -> Snapshot.take(page)).hasMessage("page unreadable")
                .satisfies(e -> assertThat(e.getSuppressed()).extracting(Throwable::getMessage).contains("erase refused"));
    }

    @Test
    @DisplayName("a page taken lets go of every tag and closes the one session it opened")
    void aPageTakenGivesEverythingBack() {
        FakePage page = new FakePage();

        Snapshot.PageSnapshot taken = Snapshot.take(page);

        assertThat(taken.html()).isEqualTo("<html>top</html>");
        assertThat(page.held).isEmpty();
        assertThat(page.calls).contains("unmarkFrame", "eraseNotes top", "eraseNotes frame");
        assertThat(page.closedSessions).isEqualTo(page.openedSessions).isEqualTo(1);
    }

    @Test
    @DisplayName("the read of the resources closes its session, read or failed")
    void theReadOfTheResourcesClosesItsSession() {
        FakePage read = new FakePage();
        Resources.read(read, "");
        assertThat(read.closedSessions).isEqualTo(read.openedSessions).isEqualTo(1);

        FakePage failed = new FakePage();
        failed.failing.put("cited top", "cited refused");
        assertThatThrownBy(() -> Resources.read(failed, "")).hasMessage("cited refused");
        assertThat(failed.closedSessions).isEqualTo(failed.openedSessions).isEqualTo(1);
    }

    @Test
    @DisplayName("a body larger than the limit is refused while it is read, the read stopped just past the limit")
    void aBodyPastTheLimitStopsTheRead() {
        Endless body = new Endless();

        assertThatThrownBy(() -> Resources.bounded("https://cdn.example/huge.bin", body))
                .isInstanceOf(ResourceTooLargeException.class).hasMessageContaining("https://cdn.example/huge.bin");

        assertThat(body.served).isGreaterThan(Resources.MAX_RESOURCE_BYTES).isLessThan(Resources.MAX_RESOURCE_BYTES + 128 * 1024);
        assertThat(body.closed).isTrue();
    }

    @Test
    @DisplayName("a body at the limit is read whole")
    void aBodyAtTheLimitIsRead() {
        Endless body = new Endless(Resources.MAX_RESOURCE_BYTES);

        assertThat(Resources.bounded("https://cdn.example/max.bin", body)).hasSize((int) Resources.MAX_RESOURCE_BYTES);
    }

    @Test
    @DisplayName("a body that stalls is cut at its deadline: the read fails, naming the address")
    void aStalledBodyIsCutAtItsDeadline() {
        Stalled body = new Stalled();
        long start = System.nanoTime();

        assertThatThrownBy(() -> Resources.bounded("https://cdn.example/slow.bin", body, System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(200)))
                .isInstanceOf(ResourceUnreadableException.class).hasMessageContaining("https://cdn.example/slow.bin")
                .hasMessageContaining("did not come whole");

        assertThat(TimeUnit.NANOSECONDS.toSeconds(System.nanoTime() - start)).isLessThan(5);
        assertThat(body.released.getCount()).isZero();
    }

    /** A body that sends nothing until it is closed, as a server that stops after its headers. */
    private static final class Stalled extends InputStream {

        private final CountDownLatch released = new CountDownLatch(1);

        @Override
        public int read() throws IOException {
            try {
                released.await();
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IOException("interrupted", e);
            }
            throw new IOException("closed under the read");
        }

        @Override
        public void close() {
            released.countDown();
        }
    }

    /** A body that never ends, or ends at {@code size}: it counts what it served. */
    private static final class Endless extends InputStream {

        private final long size;
        private long served;
        private boolean closed;

        Endless() {
            this(Long.MAX_VALUE);
        }

        Endless(long size) {
            this.size = size;
        }

        @Override
        public int read() {
            throw new UnsupportedOperationException("read by blocks");
        }

        @Override
        public int read(byte[] buffer, int offset, int length) {
            if (served >= size) {
                return -1;
            }
            int count = (int) Math.min(length, size - served);
            served += count;
            return count;
        }

        @Override
        public void close() {
            closed = true;
        }
    }

    /**
     * A page of a top document and one frame. Each call of the capture script is recorded as
     * {@code "<function> <document>"}; a call named in {@code failing} throws its message.
     */
    private static final class FakePage implements PageDriver {

        private final List<String> calls = new ArrayList<>();
        private final Map<String, String> failing = new HashMap<>();
        private final List<Object> held = new ArrayList<>();
        private int openedSessions;
        private int closedSessions;
        private final Map<String, Function<String, Object>> answers = Map.of(
                "serialize", document -> "<html>" + document + "</html>",
                "engineStyles", document -> "",
                "note", document -> List.of(),
                "cited", document -> Map.of("urls", List.of(), "origin", "https://shop.example", "url", "https://shop.example/"),
                "headBytes", document -> 16,
                "environment", document -> Map.of("userAgent", "Chrome/1", "devicePixelRatio", 1));

        @Override
        public String framework() {
            return "Fake";
        }

        @Override
        public BrowserName browser() {
            return new BrowserName(true, "chromium");
        }

        @Override
        public String url() {
            return "https://shop.example/";
        }

        @Override
        public String title() {
            return "Shop";
        }

        @Override
        public List<PageDocument> documents() {
            return List.of(new PageDocument("https://shop.example/", 0, "top"), new PageDocument("https://widget.example/", 1, "frame"));
        }

        @Override
        public Object evaluate(PageDocument document, PageFunction fn, List<?> args) {
            String name = nameOf(fn);
            String call = name + " " + document.handle();
            calls.add(call);
            fail(call);
            fail(name);
            Function<String, Object> answer = answers.get(name);
            if (answer == null) {
                return null;
            }
            return answer.apply((String) document.handle());
        }

        @Override
        public Object hostOf(PageDocument document) {
            Object element = new Object();
            held.add(element);
            return element;
        }

        @Override
        public Object evaluateOn(Object element, PageFunction fn, List<?> args) {
            String name = nameOf(fn);
            calls.add(name);
            fail(name);
            return null;
        }

        @Override
        public void release(Object element) {
            held.remove(element);
        }

        @Override
        public void documentReceived(PageDocument document) {
        }

        @Override
        public CdpSession openCdp() {
            openedSessions++;
            return new CdpSession() {
                @Override
                public Map<String, Object> send(String method, Map<String, Object> params) {
                    calls.add(method);
                    return switch (method) {
                        case "Runtime.evaluate" -> Map.of("result", Map.of("value", false));
                        case "Page.getResourceTree" -> Map.of("frameTree", Map.of("frame", Map.of("id", "top"), "resources", List.of()));
                        default -> Map.of();
                    };
                }

                @Override
                public void close() {
                    closedSessions++;
                }
            };
        }

        @Override
        public Size viewport() {
            return new Size(1280, 720);
        }

        @Override
        public void resize(Size size) {
            throw new UnsupportedOperationException("not resized");
        }

        @Override
        public ZoneSets zoneSelectorSets(Object zone, String kind, PageFunction fn) {
            throw new UnsupportedOperationException("no zone");
        }

        @Override
        public boolean isPageChanging(RuntimeException error) {
            return false;
        }

        private void fail(String call) {
            String message = failing.get(call);
            if (message != null) {
                throw new IllegalStateException(message);
            }
        }

        /** The function of the capture script a page function calls. */
        private static String nameOf(PageFunction fn) {
            String body = fn.body();
            int start = body.lastIndexOf("return DeltaQaCapture.") + "return DeltaQaCapture.".length();
            return body.substring(start, body.indexOf(".apply", start));
        }
    }
}
