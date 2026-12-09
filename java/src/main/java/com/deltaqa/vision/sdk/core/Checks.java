package com.deltaqa.vision.sdk.core;

import com.deltaqa.vision.sdk.core.PageDriver.Size;
import com.deltaqa.vision.sdk.core.Resources.ReadResource;
import com.deltaqa.vision.sdk.core.Resources.ReadResources;
import com.deltaqa.vision.sdk.core.Snapshot.PageSnapshot;
import tools.jackson.databind.JsonNode;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;

/**
 * The checks of one Vision test, one per size declared — the steps of the JavaScript SDK: each check
 * takes the page at each size, resized in the browser of the test, declares the resources once, then
 * sends one check per size, alone ({@code POST /checks}). Nothing is opened before, nothing is closed
 * after.
 */
public final class Checks {

    private final VisionGate gate;
    private final Map<String, Object> test;
    private final List<Sized> sizes;
    private final boolean resizes;

    private Checks(VisionGate gate, Map<String, Object> test, List<Sized> sizes, boolean resizes) {
        this.gate = gate;
        this.test = test;
        this.sizes = sizes;
        this.resizes = resizes;
    }

    /** A size the pages are taken at, and the environment its checks are sent in. */
    private record Sized(Size size, Map<String, Object> environment) {
    }

    /** A page taken: its snapshot, its resources read, its zones. */
    public record TakenPage(PageSnapshot snapshot, ReadResources read, Map<String, Object> zones) {
    }

    /**
     * A check sent at one size: its identifier, whether its name has no reference yet, its comparison in
     * Delta-QA, and what of the page could not be kept.
     */
    public record SentCheck(Size size, String checkId, boolean isNew, String comparisonUrl, List<String> unreadableCanvases,
            List<String> unreachableResources) {
    }

    /**
     * Reads the environment of each size declared in the browser; without sizes, the size the page has.
     * Nothing is sent. A base branch equal to the branch is not sent.
     *
     * @param test what every check of the test carries, but its environment
     */
    public static Checks of(VisionGate gate, PageDriver driver, Map<String, Object> test, List<Size> sizes) {
        if (sizes != null) {
            requireSizes(sizes);
        }
        Map<String, Object> read = Environment.read(driver);
        Map<String, Object> sent = new LinkedHashMap<>(test);
        if (sent.get("baseBranch") == null || sent.get("baseBranch").equals(sent.get("branch"))) {
            sent.remove("baseBranch");
        }
        List<Sized> sized = new ArrayList<>();
        for (Size size : sizes == null ? List.of(new Size(((Number) read.get("width")).intValue(), ((Number) read.get("height")).intValue())) : sizes) {
            Map<String, Object> environment = new LinkedHashMap<>(read);
            environment.put("width", size.width());
            environment.put("height", size.height());
            sized.add(new Sized(size, environment));
        }
        return new Checks(gate, sent, sized, sizes != null);
    }

    /**
     * Sends the page at every size: taken at each size, its resources declared once, then one check per
     * size.
     *
     * @return the check sent at each size, in the order of the sizes
     */
    public List<SentCheck> check(PageDriver driver, String name, List<?> ignore, List<?> check) {
        List<TakenPage> taken = new ArrayList<>();
        if (resizes) {
            Size before = driver.viewport();
            RuntimeException failure = null;
            try {
                for (Sized sized : sizes) {
                    driver.resize(sized.size());
                    taken.add(take(driver, ignore, check, sized.size()));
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
        for (int rank = 0; rank < sizes.size(); rank++) {
            Sized sized = sizes.get(rank);
            TakenPage page = taken.get(rank);
            Map<String, Object> request = new LinkedHashMap<>(test);
            request.put("environment", sized.environment());
            request.put("name", name);
            request.put("url", page.snapshot().url());
            request.put("title", page.snapshot().title());
            request.put("html", page.snapshot().html());
            request.put("engineStyles", page.snapshot().engineStyles());
            request.put("resources", page.read().resources().stream().map(Resources::cited).toList());
            if (page.zones() != null) {
                request.put("zones", page.zones());
            }
            JsonNode answer = gate.sendCheck(request);
            sent.add(new SentCheck(sized.size(), answer.path("checkId").asString(), answer.path("isNew").asBoolean(),
                    answer.path("comparisonUrl").asString(), page.snapshot().unreadableCanvases(), page.read().unreachable()));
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
                throw new IllegalArgumentException("The size " + size.width() + "x" + size.height() + " is declared twice: each size is one check");
            }
        }
    }
}
