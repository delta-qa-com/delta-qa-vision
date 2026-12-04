package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.Launches;
import com.deltaqa.vision.sdk.core.Launches.Result;
import com.deltaqa.vision.sdk.core.PageDriver;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * A Vision test opened on a page, until its close: its checks are sent as the test goes, compared by
 * Delta-QA after the close. {@link #close()} once called, {@link #results()} answers the same verdict again.
 */
public final class VisionTest implements AutoCloseable {

    /** The results that pass a test: a new test, without a reference yet, or the same page as the reference. */
    private static final Set<String> PASSING = Set.of("NEW", "PASSED");

    private final PageDriver driver;
    private final Launches launches;
    private final String name;
    private final String commit;
    private final Set<String> names = new HashSet<>();
    private VisionResults closed;
    private RuntimeException closeFailure;
    private AssertionError verdict;

    VisionTest(PageDriver driver, Launches launches, String name, String commit) {
        this.driver = driver;
        this.launches = launches;
        this.name = name;
        this.commit = commit;
    }

    /** Sends the page as the test sees it now, the whole page compared. */
    public VisionCheck check(String checkName) {
        return check(checkName, CheckSettings.none());
    }

    /**
     * Sends the page as the test sees it now: at each size, the page resized then given back its size;
     * its resources read from the page, those Delta-QA lacks sent once for every size.
     *
     * @throws DuplicateCheckNameException when the name is already taken in this test — nothing taken
     */
    public VisionCheck check(String checkName, CheckSettings settings) {
        if (checkName == null || checkName.isEmpty()) {
            throw new IllegalArgumentException("A check of the Vision API needs its name, a text that is not empty");
        }
        if (isClosed()) {
            throw new IllegalStateException("check after close: this Vision test is closed — open another one");
        }
        if (!names.add(checkName)) {
            throw new DuplicateCheckNameException(checkName);
        }
        List<Object> region = settings.region() == null ? List.of() : List.of(settings.region());
        return new VisionCheck(checkName, launches.check(driver, checkName, settings.ignore(), region));
    }

    /** Whether {@link #close()} was called. */
    public boolean isClosed() {
        return closed != null || closeFailure != null || verdict != null;
    }

    /**
     * Closes every launch of the test and waits for Delta-QA to decide each result — what a
     * try-with-resources does at its end.
     *
     * @throws VisionTestFailedException when a result is not NEW or PASSED: the test fails, the message gives the link of the commit
     */
    @Override
    public void close() {
        results();
    }

    /**
     * The results of the test: closes it first, once — a second call answers the same verdict, without
     * asking Delta-QA again.
     *
     * @throws VisionTestFailedException when a result is not NEW or PASSED
     */
    public VisionResults results() {
        if (verdict != null) {
            throw verdict;
        }
        if (closeFailure != null) {
            throw closeFailure;
        }
        if (closed != null) {
            return closed;
        }
        List<Result> read;
        try {
            read = launches.close();
        } catch (RuntimeException e) {
            // The failure of the close is kept for a second call, then thrown again.
            closeFailure = e;
            throw e;
        }
        VisionResults results = new VisionResults(name, commit, Launches.commitUrl(read.get(0), commit), read);
        if (read.stream().anyMatch(launch -> !PASSING.contains(launch.result()))) {
            verdict = new VisionTestFailedException(results);
            throw verdict;
        }
        closed = results;
        return results;
    }
}
