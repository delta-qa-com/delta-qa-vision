package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.Checks.SentCheck;
import java.util.List;

/** A check sent: its name, and at each size its identifier, its comparison and what of the page could not be kept. */
public record VisionCheck(String name, List<SentCheck> sizes) {
}
