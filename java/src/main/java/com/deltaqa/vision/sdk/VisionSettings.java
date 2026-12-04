package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.PageDriver.Size;
import java.util.List;
import java.util.Objects;

/**
 * The settings of a Vision test — only those Delta-QA applies exist. {@code commit} and
 * {@code branch} are required; {@code tag} and {@code baseBranch} are required too, {@code null} for a
 * value that does not exist: the SDK guesses nothing.
 *
 * @param id the key of the test: what pairs it with its reference
 * @param name the name it is shown under
 * @param app the application, {@code null} without one
 * @param commit the commit under test, read in the variables of the CI
 * @param tag the tag of the commit, {@code null} without one
 * @param branch the branch of the run, as the CI gives it; never {@code null}
 * @param baseBranch the branch the run is merged into, {@code null} without one
 * @param sizes the sizes each page is taken at, one launch each; {@code null}, the page's own size
 */
public record VisionSettings(String id, String name, String app, String commit, String tag, String branch, String baseBranch, List<Size> sizes) {

    public VisionSettings {
        requireText(id, "id");
        requireText(name, "name");
        requireText(commit, "commit");
        if (app != null) {
            requireText(app, "app");
        }
        requireNullOrText(tag, "tag");
        requireBranch(branch);
        requireNullOrText(baseBranch, "baseBranch");
        sizes = sizes == null ? null : List.copyOf(sizes);
    }

    /** The settings of a test at the page's own size. */
    public static VisionSettings of(String id, String name, String commit, String tag, String branch, String baseBranch) {
        return new VisionSettings(id, name, null, commit, tag, branch, baseBranch, null);
    }

    /** The same settings, taken at these sizes. */
    public VisionSettings withSizes(Size... sizes) {
        return new VisionSettings(id, name, app, commit, tag, branch, baseBranch, List.of(sizes));
    }

    /** The same settings, in this application. */
    public VisionSettings withApp(String app) {
        return new VisionSettings(id, name, app, commit, tag, branch, baseBranch, sizes);
    }

    private static void requireText(String value, String setting) {
        if (Objects.requireNonNull(value, () -> "The setting " + setting + " of a Vision test is required").isEmpty()) {
            throw new IllegalArgumentException("The setting " + setting + " of a Vision test is a text that is not empty");
        }
    }

    private static void requireBranch(String branch) {
        if (branch == null || branch.isEmpty()) {
            String message = "The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. System.getenv(\"GITHUB_HEAD_REF\"), else System.getenv(\"GITHUB_REF_NAME\"); got "
                    + (branch == null ? "null" : "an empty text");
            throw branch == null ? new NullPointerException(message) : new IllegalArgumentException(message);
        }
    }

    private static void requireNullOrText(String value, String setting) {
        if (value != null && value.isEmpty()) {
            throw new IllegalArgumentException("The setting " + setting + " of a Vision test is a text that is not empty, or null when there is none");
        }
    }
}
