package com.deltaqa.vision.sdk;

import com.deltaqa.vision.sdk.core.Launches.SentCheck;
import java.util.List;

/** A check sent: its name, and at each size its rank and what of the page could not be kept. */
public record VisionCheck(String name, List<SentCheck> sizes) {
}
