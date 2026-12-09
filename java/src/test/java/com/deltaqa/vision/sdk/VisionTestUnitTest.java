package com.deltaqa.vision.sdk;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** A check without a name is refused before the page is touched: the name alone pairs it with its reference. */
@DisplayName("the name of a check")
class VisionTestUnitTest {

    @Test
    @DisplayName("a check without a name is refused, nothing taken")
    void aCheckWithoutANameIsRefused() {
        VisionTest vision = new VisionTest(null, null);

        assertThatThrownBy(() -> vision.check(null)).isInstanceOf(IllegalArgumentException.class).hasMessageContaining("needs its name");
        assertThatThrownBy(() -> vision.check("")).isInstanceOf(IllegalArgumentException.class).hasMessageContaining("needs its name");
    }
}
