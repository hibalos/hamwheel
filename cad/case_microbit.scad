// Hamwheel - External Bench-Test Enclosure for micro:bit V2
// License: CC BY 4.0 (see LICENSE-hardware)
//
// SAFETY (see docs/safety.md):
// - Mount OUTSIDE the cage only. Never place electronics or cables inside the cage.
// - Verify physical micro:bit V2 dimensions & LSM303AGR magnetometer position on
//   real hardware before printing a final enclosure.
// - Support-free design, oriented flat on Z = 0 (body + lid laid out along Y).

include <params.scad>

/* [micro:bit V2 Options] */
// Leave bottom edge connector open for alligator clips (P0/GND reed-switch Mode B).
edge_access = true;
part        = "both"; // [both, body, lid]

/* [Dimensions & Tolerances] */
wall      = DEFAULT_WALL_MM; // Wall thickness (enforced >= 1.6 mm)
clearance = 0.40;            // Inner PCB clearance per side (mm)

// Approximate LSM303AGR magnetometer offset on micro:bit V2 relative to board center.
// Verify on physical board; used to engrave the rear alignment crosshair.
mag_mark_x = -11.0;
mag_mark_y =  10.0;

// -----------------------------------------------------------------------------
// Safety & Parameter Validation
// -----------------------------------------------------------------------------
assert(part == "both" || part == "body" || part == "lid", "part must be 'both', 'body', or 'lid'");
assert(wall >= MIN_WALL_MM, "SAFETY: wall must be >= 1.6 mm");
assert(clearance >= 0.2 && clearance <= 1.2, "clearance out of range");

// -----------------------------------------------------------------------------
// Derived Dimensions
// -----------------------------------------------------------------------------
floor_t   = wall;
lid_t     = wall;
corner_r  = 2.8;
standoff_h = 2.0; // Clears rear SMD components and onboard speaker

inner_w = MICROBIT_W + 2 * clearance;
inner_l = MICROBIT_L + 2 * clearance;
inner_h = MICROBIT_TOTAL_H + clearance + 1.5;

outer_w = inner_w + 2 * wall;
outer_l = inner_l + 2 * wall;
outer_h = floor_t + inner_h;

// -----------------------------------------------------------------------------
// Enclosure Body (flat on Z = 0)
// -----------------------------------------------------------------------------
module microbit_body() {
    difference() {
        union() {
            // Outer shell centered on X/Y, sitting on Z = 0
            translate([-outer_w / 2, -outer_l / 2, 0])
                rounded_box([outer_w, outer_l, outer_h], r = corner_r, center = false);

            // External zip-tie mounting ears on -X and +X flanks
            translate([outer_w / 2 - 1.5, 0, 0])
                zip_tie_ear(ear_l = 9.0, ear_w = 14.0, ear_h = 3.2);
            translate([-outer_w / 2 + 1.5, 0, 0])
                mirror([1, 0, 0])
                    zip_tie_ear(ear_l = 9.0, ear_w = 14.0, ear_h = 3.2);
        }

        // Main inner cavity
        translate([-inner_w / 2, -inner_l / 2, floor_t])
            rounded_box([inner_w, inner_l, inner_h + EPS], r = 1.4, center = false);

        // Top wall (+Y): Micro-USB port U-slot cutout (support-free)
        translate([-6.5, outer_l / 2 - wall - EPS, floor_t + standoff_h])
            cube([13.0, wall + 2 * EPS, inner_h]);

        // Top wall (+Y): JST battery connector U-slot cutout (support-free)
        translate([11.0, outer_l / 2 - wall - EPS, floor_t + standoff_h])
            cube([10.5, wall + 2 * EPS, inner_h]);

        // Optional bottom edge-connector cutout (-Y) for alligator clips (P0/GND)
        if (edge_access) {
            edge_cut_w = 45.0;
            translate([-edge_cut_w / 2, -outer_l / 2 - EPS, floor_t + standoff_h])
                cube([edge_cut_w, wall + 2 * EPS, inner_h]);
        }

        // Rear exterior magnetometer alignment cross mark (+) on Z = 0 face
        cross_len   = 8.0;
        cross_w     = 0.8;
        cross_depth = 0.45;
        translate([mag_mark_x, mag_mark_y, -EPS]) {
            translate([-cross_len / 2, -cross_w / 2, 0])
                cube([cross_len, cross_w, cross_depth + EPS]);
            translate([-cross_w / 2, -cross_len / 2, 0])
                cube([cross_w, cross_len, cross_depth + EPS]);
            // Outer locator ring around crosshair
            difference() {
                cylinder(h = cross_depth + EPS, d = cross_len + 2.4);
                translate([0, 0, -EPS])
                    cylinder(h = cross_depth + 3 * EPS, d = cross_len + 0.8);
            }
        }

        // Internal snap-fit detents on -X and +X walls
        for (sx = [-1, 1]) {
            translate([sx * (inner_w / 2 + 0.35), 0, outer_h - 1.6])
                cube([0.9, 12.0, 1.0], center = true);
        }
    }

    // Corner PCB support ledges (clear rear SMD components & speaker)
    pad_sz = 4.5;
    for (sx = [-1, 1], sy = [-1, 1]) {
        px = sx * (inner_w / 2 - pad_sz / 2 - 0.2);
        py = sy * (inner_l / 2 - pad_sz / 2 - 0.2);
        translate([px - pad_sz / 2, py - pad_sz / 2, floor_t - EPS])
            cube([pad_sz, pad_sz, standoff_h + EPS]);
    }
}

// -----------------------------------------------------------------------------
// Snap-Fit Front Lid (printed upside-down flat on Z = 0)
// -----------------------------------------------------------------------------
module microbit_lid() {
    lip_h = 2.2;
    lip_t = 1.5;
    lip_w = inner_w - 2 * TOL_SNAP;
    lip_l = inner_l - 2 * TOL_SNAP;

    difference() {
        union() {
            // Lid plate
            translate([-outer_w / 2, -outer_l / 2, 0])
                rounded_box([outer_w, outer_l, lid_t], r = corner_r, center = false);

            // Inner perimeter registration lip
            translate([0, 0, lid_t - EPS])
                difference() {
                    translate([-lip_w / 2, -lip_l / 2, 0])
                        rounded_box([lip_w, lip_l, lip_h + EPS], r = 1.2, center = false);
                    translate([-(lip_w - 2 * lip_t) / 2, -(lip_l - 2 * lip_t) / 2, -EPS])
                        rounded_box([lip_w - 2 * lip_t, lip_l - 2 * lip_t, lip_h + 3 * EPS], r = 0.8, center = false);
                }

            // Snap-fit nubs on -X and +X lip edges
            for (sx = [-1, 1]) {
                translate([sx * (lip_w / 2 + 0.25), 0, lid_t + lip_h - 0.7])
                    cube([0.7, 11.0, 0.8], center = true);
            }
        }

        // Front window exposing 5x5 LED matrix & A/B buttons
        translate([-38.0 / 2, -22.0 / 2 + 1.5, -EPS])
            rounded_box([38.0, 22.0, lid_t + lip_h + 2 * EPS], r = 2.5, center = false);

        // Relieve front lip edge when edge_access is enabled so alligator clips clear easily
        if (edge_access) {
            translate([-43.0 / 2, -outer_l / 2 - EPS, lid_t - EPS])
                cube([43.0, wall + lip_t + 2.0, lip_h + 2 * EPS]);
        }
    }
}

// -----------------------------------------------------------------------------
// Build Plate Layout (flat on Z = 0, comfortably within 180 x 180 mm A1 mini bed)
// -----------------------------------------------------------------------------
if (part == "body") {
    microbit_body();
} else if (part == "lid") {
    microbit_lid();
} else {
    microbit_body();
    translate([0, outer_l + 10.0, 0])
        microbit_lid();
}
