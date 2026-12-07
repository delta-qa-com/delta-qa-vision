package com.deltaqa.vision.sdk.core;

import com.deltaqa.vision.sdk.DeltaQaApiException;
import com.deltaqa.vision.sdk.LaunchResultTimeoutException;
import com.deltaqa.vision.sdk.core.PageDriver.Size;
import com.deltaqa.vision.sdk.core.Resources.ReadResource;
import com.deltaqa.vision.sdk.core.Resources.ReadResources;
import com.deltaqa.vision.sdk.core.Snapshot.PageSnapshot;
import tools.jackson.databind.JsonNode;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

/**
 * The launches of one Vision test, one per size declared — the steps of {@code SizedLaunches} of the
 * JavaScript SDK: each check takes the page at each size, resized in the browser of the test, declares
 * the resources once, then sends one check per launch; the close waits for the result of each.
 */
public final class Launches {

    /** The wait for the result of a closed launch: 15 minutes, a reading every 2 seconds. */
    static final Duration RESULT_TIMEOUT = Duration.ofMinutes(15);
    static final Duration POLL_INTERVAL = Duration.ofSeconds(2);

    private final VisionGate gate;
    private final List<Launch> launches;
    private final boolean resizes;

    private Launches(VisionGate gate, List<Launch> launches, boolean resizes) {
        this.gate = gate;
        this.launches = launches;
        this.resizes = resizes;
    }

    /** A launch of the test, and the size its pages are taken at. */
    public record Launch(Size size, String launchId) {
    }

    /** A page taken: its snapshot, its resources read, its zones. */
    public record TakenPage(PageSnapshot snapshot, ReadResources read, Map<String, Object> zones) {
    }

    /** A check sent at one size: its rank, and what of the page could not be kept. */
    public record SentCheck(Size size, int step, List<String> unreadableCanvases, List<String> unreachableResources) {
    }

    /** The result of a launch, as Delta-QA decides it. */
    public record Result(Size size, String launchId, String result, boolean isNew, String comparisonUrl) {
    }

    /**
     * Opens one launch per size declared, in the environment read in the browser at its size; without
     * sizes, one at the size the page has. A base branch equal to the branch is not sent.
     *
     * @param request what opens the launches, but their environment
     */
    public static Launches open(VisionGate gate, PageDriver driver, Map<String, Object> request, List<Size> sizes) {
        if (sizes != null) {
            requireSizes(sizes);
        }
        Map<String, Object> read = Environment.read(driver);
        Map<String, Object> sent = new LinkedHashMap<>(request);
        if (sent.get("baseBranch") == null || sent.get("baseBranch").equals(sent.get("branch"))) {
            sent.remove("baseBranch");
        }
        List<Launch> launches = new ArrayList<>();
        for (Size size : sizes == null ? List.of(new Size(((Number) read.get("width")).intValue(), ((Number) read.get("height")).intValue())) : sizes) {
            Map<String, Object> environment = new LinkedHashMap<>(read);
            environment.put("width", size.width());
            environment.put("height", size.height());
            Map<String, Object> opening = new LinkedHashMap<>(sent);
            opening.put("environment", environment);
            launches.add(new Launch(size, gate.openLaunch(opening).path("launchId").asString()));
        }
        return new Launches(gate, launches, sizes != null);
    }

    /**
     * Sends the page to every launch: taken at each size, its resources declared once.
     *
     * @return the check of each launch, in the order of the sizes
     */
    public List<SentCheck> check(PageDriver driver, String name, List<?> ignore, List<?> check) {
        List<TakenPage> taken = new ArrayList<>();
        if (resizes) {
            Size before = driver.viewport();
            RuntimeException failure = null;
            try {
                for (Launch launch : launches) {
                    driver.resize(launch.size());
                    taken.add(take(driver, ignore, check, launch.size()));
                }
            } catch (RuntimeException e) {
                // The viewport is given back, then the failure thrown.
                failure = e;
            }
            try {
                driver.resize(before);
            } catch (RuntimeException e) {
                // The failure to give the size back joins the failure of the check.
                if (failure != null) {
                    failure.addSuppressed(e);
                    throw failure;
                }
                throw e;
            }
            if (failure != null) {
                throw failure;
            }
        } else {
            taken.add(take(driver, ignore, check, null));
        }
        Map<String, ReadResource> unique = new LinkedHashMap<>();
        taken.forEach(page -> page.read().resources().forEach(resource -> unique.putIfAbsent(resource.sha256(), resource)));
        Resources.sendMissing(gate, new ArrayList<>(unique.values()));
        List<SentCheck> sent = new ArrayList<>();
        for (int rank = 0; rank < launches.size(); rank++) {
            Launch launch = launches.get(rank);
            TakenPage page = taken.get(rank);
            Map<String, Object> request = new LinkedHashMap<>();
            if (name != null) {
                request.put("name", name);
            }
            request.put("url", page.snapshot().url());
            request.put("title", page.snapshot().title());
            request.put("html", page.snapshot().html());
            request.put("engineStyles", page.snapshot().engineStyles());
            request.put("resources", page.read().resources().stream().map(Resources::cited).toList());
            if (page.zones() != null) {
                request.put("zones", page.zones());
            }
            JsonNode added = gate.addCheck(launch.launchId(), request);
            sent.add(new SentCheck(launch.size(), added.path("step").asInt(), page.snapshot().unreadableCanvases(), page.read().unreachable()));
        }
        return sent;
    }

    /**
     * Refuses a page at another density than 1, designates the zones in the page as the test left it,
     * then takes the page and reads the resources it cites; nothing is sent.
     */
    public static TakenPage take(PageDriver driver, List<?> ignore, List<?> check, Size size) {
        Environment.require(driver);
        Map<String, Object> zones = Zones.designate(driver, ignore, check, size);
        PageSnapshot snapshot = Snapshot.take(driver);
        return new TakenPage(snapshot, Resources.read(driver, snapshot.engineStyles()), zones);
    }

    /** Closes every launch, then waits for the result of each. */
    public List<Result> close() {
        launches.forEach(launch -> closeWithoutWaiting(launch.launchId()));
        List<Result> results = new ArrayList<>();
        for (Launch launch : launches) {
            JsonNode read = waitForResult(launch.launchId());
            results.add(new Result(launch.size(), launch.launchId(), read.path("result").asString(), read.path("isNew").asBoolean(),
                    read.path("comparisonUrl").asString()));
        }
        return results;
    }

    private void closeWithoutWaiting(String launchId) {
        try {
            gate.closeLaunch(launchId);
        } catch (DeltaQaApiException e) {
            if (!"LAUNCH_CLOSED".equals(e.code())) {
                throw e;
            }
            // Closed by the server, left without a check for its delay, and compared the same way.
        }
    }

    private JsonNode waitForResult(String launchId) {
        long deadline = System.nanoTime() + RESULT_TIMEOUT.toNanos();
        String last = null;
        for (;;) {
            long remaining = deadline - System.nanoTime();
            if (remaining <= 0) {
                throw new LaunchResultTimeoutException(launchId, RESULT_TIMEOUT.toMillis(), last);
            }
            JsonNode read = gate.readLaunch(launchId, Duration.ofNanos(remaining));
            last = read.path("result").asString();
            if (!"RUNNING".equals(last)) {
                return read;
            }
            try {
                Thread.sleep(Math.min(POLL_INTERVAL.toMillis(), Math.max(remaining / 1_000_000, 0)));
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                throw new IllegalStateException("Interrupted while waiting for the result of launch " + launchId, e);
            }
        }
    }

    /**
     * The page of a commit in Delta-QA, {@code <app>/ci/commit/<commit>}, from the address Delta-QA gives
     * the comparison of a launch ({@code <app>/comparisons/<launchId>}).
     */
    public static String commitUrl(Result result, String commit) {
        String suffix = "/comparisons/" + result.launchId();
        if (!result.comparisonUrl().endsWith(suffix)) {
            throw new IllegalStateException("Delta-QA gave launch " + result.launchId() + " the comparison address " + result.comparisonUrl()
                    + ", not <app>" + suffix + ": the SDK cannot compose the link of commit " + commit);
        }
        return result.comparisonUrl().substring(0, result.comparisonUrl().length() - suffix.length()) + "/ci/commit/"
                + java.net.URLEncoder.encode(commit, java.nio.charset.StandardCharsets.UTF_8);
    }

    private static void requireSizes(List<Size> sizes) {
        if (sizes.isEmpty()) {
            throw new IllegalArgumentException("sizes is empty: declare at least one size, or leave sizes out to take the page at its own size");
        }
        LinkedHashSet<Size> seen = new LinkedHashSet<>();
        for (Size size : sizes) {
            if (size.width() <= 0 || size.height() <= 0) {
                throw new IllegalArgumentException("A size is two whole numbers of CSS points above 0, got " + size);
            }
            if (!seen.add(size)) {
                throw new IllegalArgumentException("The size " + size.width() + "x" + size.height() + " is declared twice: each size is one launch");
            }
        }
    }
}
