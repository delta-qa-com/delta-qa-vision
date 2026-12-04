package com.deltaqa.vision.sdk;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/** The settings of a Vision test refuse a launch Delta-QA would refuse, before anything is sent. */
@DisplayName("the settings of a Vision test")
class VisionSettingsUnitTest {

    @Test
    @DisplayName("a branch absent is refused: a launch is always under a branch")
    void anAbsentBranchIsRefused() {
        assertThatThrownBy(() -> VisionSettings.of("checkout", "Checkout", "c0ffee", null, null, null))
                .isInstanceOf(NullPointerException.class)
                .hasMessage("The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. System.getenv(\"GITHUB_HEAD_REF\"), else System.getenv(\"GITHUB_REF_NAME\"); got null");
    }

    @Test
    @DisplayName("an empty branch is refused: a launch is always under a branch")
    void anEmptyBranchIsRefused() {
        assertThatThrownBy(() -> VisionSettings.of("checkout", "Checkout", "c0ffee", null, "", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("The setting branch of a Vision test is required, a text that is not empty — the branch tested, e.g. System.getenv(\"GITHUB_HEAD_REF\"), else System.getenv(\"GITHUB_REF_NAME\"); got an empty text");
    }

    @Test
    @DisplayName("a branch given is kept as the CI gives it")
    void aBranchIsKept() {
        assertThat(VisionSettings.of("checkout", "Checkout", "c0ffee", null, "feature/cart", "main").branch()).isEqualTo("feature/cart");
    }
}
