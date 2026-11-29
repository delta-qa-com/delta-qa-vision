package com.deltaqa.vision.sdk.core;

import static com.deltaqa.vision.sdk.core.CaptureScript.capture;

import com.deltaqa.vision.sdk.ZoneNotFoundException;
import com.deltaqa.vision.sdk.core.PageDriver.Size;
import com.deltaqa.vision.sdk.core.PageDriver.ZoneSets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Designates each zone of a check by the selector set of its elements, built in the page as the check
 * takes it ({@code selectorSets} of the capture script): every element a zone designates is one zone.
 */
public final class Zones {

    /** The most zones of a kind Delta-QA admits in a check. */
    static final int MAX_ZONES = 100;

    private Zones() {
    }

    /**
     * @return the zones of the check, {@code null} without any
     * @throws ZoneNotFoundException naming the zone that designates no element
     * @throws IllegalArgumentException when a zone designates an element of a frame, or too many elements
     */
    public static Map<String, Object> designate(PageDriver driver, List<?> ignore, List<?> check, Size size) {
        List<Map<String, Object>> ignored = designate(driver, "ignore", ignore, size);
        List<Map<String, Object>> checked = designate(driver, "check", check, size);
        if (ignored.isEmpty() && checked.isEmpty()) {
            return null;
        }
        Map<String, Object> zones = new LinkedHashMap<>();
        if (!ignored.isEmpty()) {
            zones.put("ignore", ignored);
        }
        if (!checked.isEmpty()) {
            zones.put("check", checked);
        }
        return zones;
    }

    private static List<Map<String, Object>> designate(PageDriver driver, String kind, List<?> designated, Size size) {
        List<Map<String, Object>> zones = new ArrayList<>();
        for (Object zone : designated) {
            ZoneSets sets = driver.zoneSelectorSets(zone, kind, capture("selectorSets"));
            if (sets.sets().isEmpty()) {
                throw new ZoneNotFoundException(kind, sets.described(), size == null ? null : size.width() + "x" + size.height());
            }
            for (Map<String, Object> selectorSet : sets.sets()) {
                if (selectorSet == null) {
                    throw new IllegalArgumentException("The zone to " + kind + " " + sets.described()
                            + " designates an element of a frame: a zone is an element of the page itself");
                }
                zones.add(Map.of("selectorSet", selectorSet));
            }
        }
        if (zones.size() > MAX_ZONES) {
            throw new IllegalArgumentException("The zones to " + kind + " designate " + zones.size() + " elements, more than the " + MAX_ZONES
                    + " Delta-QA admits in a check");
        }
        return zones;
    }
}
