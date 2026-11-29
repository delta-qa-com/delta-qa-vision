package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.PageDriver.Size;
import java.util.List;
import java.util.Objects;

/**
 * The settings of a Vision test — only those Delta-QA applies exist. {@code commit} is
 * required; {@code tag}, {@code branch} and {@code baseBranch} are required too, {@code null} for a
 * value that does not exist: the SDK guesses nothing.
 *
 * @param id the key of the test: what pairs it with its reference
 * @param name the name it is shown under
 * @param app the application, {@code null} without one
 * @param commit the commit under test, read in the variables of the CI
 * @param tag the tag of the commit, {@code null} without one
 * @param branch the branch of the run, {@code null} without one
 * @param baseBranch the branch the run is merged into, {@code null} without one
 * @param sizes the sizes each page is taken at, one launch each; {@code null}, the page's own size
 * @param saveNewTests whether a test without a reference becomes one (its result is {@code NEW})
 */
public record VisionSettings(String id, String name, String app, String commit, String tag, String branch, String baseBranch, List<Size> sizes,
        boolean saveNewTests) {

    public VisionSettings {
        requireText(id, "id");
        requireText(name, "name");
        requireText(commit, "commit");
        if (app != null) {
            requireText(app, "app");
        }
        requireNullOrText(tag, "tag");
        requireNullOrText(branch, "branch");
        requireNullOrText(baseBranch, "baseBranch");
        sizes = sizes == null ? null : List.copyOf(sizes);
    }

    /** The settings of a test at the page's own size, saved as a reference when new. */
    public static VisionSettings of(String id, String name, String commit, String tag, String branch, String baseBranch) {
        return new VisionSettings(id, name, null, commit, tag, branch, baseBranch, null, true);
    }

    /** The same settings, taken at these sizes. */
    public VisionSettings withSizes(Size... sizes) {
        return new VisionSettings(id, name, app, commit, tag, branch, baseBranch, List.of(sizes), saveNewTests);
    }

    /** The same settings, in this application. */
    public VisionSettings withApp(String app) {
        return new VisionSettings(id, name, app, commit, tag, branch, baseBranch, sizes, saveNewTests);
    }

    private static void requireText(String value, String setting) {
        if (Objects.requireNonNull(value, () -> "The setting " + setting + " of a Vision test is required").isEmpty()) {
            throw new IllegalArgumentException("The setting " + setting + " of a Vision test is a text that is not empty");
        }
    }

    private static void requireNullOrText(String value, String setting) {
        if (value != null && value.isEmpty()) {
            throw new IllegalArgumentException("The setting " + setting + " of a Vision test is a text that is not empty, or null when there is none");
        }
    }
}
