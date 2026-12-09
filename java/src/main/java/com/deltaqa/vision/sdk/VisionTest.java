package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.Checks;
import com.deltaqa.vision.sdk.core.PageDriver;
import java.util.List;

/**
 * A Vision test opened on a page: each check is sent alone as the test goes, and Delta-QA compares it in
 * the background. Nothing closes it: the last step of the CI reads the result of the commit
 * ({@code npx @delta-qa/vision wait --commit <sha>}).
 */
public final class VisionTest {

    private final PageDriver driver;
    private final Checks checks;

    VisionTest(PageDriver driver, Checks checks) {
        this.driver = driver;
        this.checks = checks;
    }

    /** Sends the page as the test sees it now, the whole page compared. */
    public VisionCheck check(String checkName) {
        return check(checkName, CheckSettings.none());
    }

    /**
     * Sends the page as the test sees it now: at each size, the page resized then given back its size;
     * its resources read from the page, those Delta-QA lacks sent once for every size; then one check
     * per size. A name sent again in this test is sent again: the last check of a name replaces the former one.
     *
     * @throws IllegalArgumentException when the name is {@code null} or empty — nothing taken
     */
    public VisionCheck check(String checkName, CheckSettings settings) {
        if (checkName == null || checkName.isEmpty()) {
            throw new IllegalArgumentException("A check of the Vision API needs its name, a text that is not empty: the name alone pairs it with its reference");
        }
        List<Object> region = settings.region() == null ? List.of() : List.of(settings.region());
        return new VisionCheck(checkName, checks.check(driver, checkName, settings.ignore(), region));
    }
}
