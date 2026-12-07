// Hamwheel - Cage-Bar Cable Standoff Guide
// License: CC BY 4.0 (see LICENSE-hardware)
//
// SAFETY (see docs/safety.md):
// - Clips onto the OUTSIDE of cage bars and holds USB / Grove cables at least
//   15 mm away from the bars so paws and teeth cannot reach them.
// - Printed flat on Z = 0 with zero overhangs (support-free, strong layer lines).

include <params.scad>

/* [Safety Standoff] */
// Clear distance from outer cage-bar surface to nearest cable edge (enforced >= 15 mm).
standoff_mm = DEFAULT_STANDOFF_MM;

/* [Cage Bar Geometry] */
bar_d         = DEFAULT_BAR_D;     // Cage wire diameter in mm
bar_pitch     = DEFAULT_BAR_PITCH; // Center-to-center bar spacing in mm
dual_bar_clip = true;              // Clip onto 2 adjacent bars to prevent twisting

/* [Cable Slots] */
cable_d    = DEFAULT_CABLE_D; // Cable outer diameter in mm (USB-C / Grove ~3.5-4.5 mm)
slot_count = 2;               // Number of parallel snap-in cable slots (1..4)

/* [Print Structure] */
wall   = DEFAULT_WALL_MM; // Wall thickness (enforced >= 1.6 mm)
height = 12.0;            // Extrusion height on print bed (Z) in mm

// -----------------------------------------------------------------------------
// Safety & Parameter Validation
// -----------------------------------------------------------------------------
assert(
    standoff_mm >= MIN_STANDOFF_MM,
    "SAFETY: standoff_mm must be >= 15.0 mm to keep cables out of pet reach"
);
assert(wall >= MIN_WALL_MM, "SAFETY: wall must be >= 1.6 mm");
assert(slot_count >= 1 && slot_count <= 4, "slot_count must be between 1 and 4");
assert(bar_d >= 1.0 && bar_d <= 8.0, "bar_d out of supported range");
assert(cable_d >= 2.0 && cable_d <= 8.0, "cable_d out of supported range");
assert(height >= 6.0 && height <= 30.0, "height out of supported range");

// -----------------------------------------------------------------------------
// Derived Geometry
// -----------------------------------------------------------------------------
bar_hole_d   = bar_d + TOL_TIGHT;
bar_outer_d  = bar_hole_d + 2 * wall;
assert(
    !dual_bar_clip || bar_pitch >= bar_outer_d + 0.4,
    "bar_pitch must be >= bar_outer_d + 0.4 mm when dual_bar_clip is enabled"
);
bar_mouth_w  = bar_d * 0.78;

cable_hole_d = cable_d + TOL_SNAP;
slot_pitch   = cable_hole_d + wall;
comb_w       = slot_count * cable_hole_d + (slot_count + 1) * wall;

// Cage bars sit centered on Y = 0; +Y is OUTSIDE the cage.
// Ensure nearest cable edge is strictly >= standoff_mm from outer bar face (Y = bar_d / 2).
cable_center_y = bar_d / 2 + standoff_mm + cable_hole_d / 2;
comb_base_y    = cable_center_y - cable_hole_d / 2 - wall;
comb_top_y     = cable_center_y + cable_hole_d / 2 + wall * 0.9;

arm_w = max(wall * 3.0, min(comb_w, 10.0));

// -----------------------------------------------------------------------------
// 2D Profile Modules (extruded along Z for zero-overhang print strength)
// -----------------------------------------------------------------------------
module single_bar_clip_2d() {
    difference() {
        union() {
            circle(d = bar_outer_d);
            // Smooth transition into outer bridge on +Y
            translate([-bar_outer_d / 2, 0])
                square([bar_outer_d, bar_outer_d / 2]);
        }
        // Bar cavity
        circle(d = bar_hole_d);
        // Snap-on mouth facing -Y (clamps from outside onto bars)
        translate([-bar_mouth_w / 2, -bar_outer_d])
            square([bar_mouth_w, bar_outer_d]);
        // Lead-in bevel anchored at interior trim plane (y = -bar_d * 0.55)
        bevel_bot_y = -bar_d * 0.55;
        bevel_top_y = -bar_d * 0.42;
        polygon([
            [-bar_mouth_w / 2,   bevel_top_y],
            [ bar_mouth_w / 2,   bevel_top_y],
            [ bar_hole_d * 0.55, bevel_bot_y - EPS],
            [-bar_hole_d * 0.55, bevel_bot_y - EPS]
        ]);
        // Trim cage-interior protrusion so minimal plastic extends past bar centerline
        translate([-bar_outer_d, -bar_outer_d + bevel_bot_y])
            square([2 * bar_outer_d, bar_outer_d]);
    }
}

module cable_comb_2d() {
    cable_mouth_w = cable_d * 0.78;
    difference() {
        // Rounded comb block
        translate([-comb_w / 2, comb_base_y])
            rounded_rect_2d([comb_w, comb_top_y - comb_base_y], r = 2.0, center = false);

        // Snap-in cable slots opening toward +Y (away from cage)
        for (i = [0 : slot_count - 1]) {
            cx = -comb_w / 2 + wall + cable_hole_d / 2 + i * slot_pitch;
            translate([cx, cable_center_y])
                circle(d = cable_hole_d);
            translate([cx - cable_mouth_w / 2, cable_center_y])
                square([cable_mouth_w, comb_top_y - cable_center_y + EPS]);
            // Funnel lead-in at outer mouth
            polygon([
                [cx - cable_mouth_w / 2, comb_top_y - wall * 0.7],
                [cx + cable_mouth_w / 2, comb_top_y - wall * 0.7],
                [cx + cable_hole_d * 0.55, comb_top_y + EPS],
                [cx - cable_hole_d * 0.55, comb_top_y + EPS]
            ]);
        }
    }
}

module cable_guide_2d() {
    clip_span = dual_bar_clip ? bar_pitch : 0;
    bridge_w  = max(arm_w, clip_span + bar_outer_d);

    union() {
        // Cage-bar clips
        if (dual_bar_clip) {
            translate([-bar_pitch / 2, 0]) single_bar_clip_2d();
            translate([ bar_pitch / 2, 0]) single_bar_clip_2d();
            // Outer anti-rotation bridge
            translate([-bridge_w / 2, bar_hole_d / 2])
                rounded_rect_2d([bridge_w, wall * 1.6], r = 1.0, center = false);
        } else {
            single_bar_clip_2d();
        }

        // Rigid standoff arm ending tangent to bottom of cable holes
        hull() {
            translate([-arm_w / 2, bar_hole_d / 2])
                square([arm_w, wall]);
            translate([-arm_w / 2, comb_base_y])
                square([arm_w, wall]);
        }

        // Cable comb at >= standoff_mm outside the cage bars
        cable_comb_2d();
    }
}

module cable_guide() {
    difference() {
        linear_extrude(height = height, convexity = 4)
            cable_guide_2d();

        // Full-height side zip-tie relief notches (zero overhang, prints cleanly on Z = 0)
        mid_y = bar_d / 2 + standoff_mm / 2;
        for (sx = [-1, 1]) {
            translate([sx * (arm_w / 2), mid_y, -EPS])
                linear_extrude(height = height + 2 * EPS)
                    rounded_rect_2d([1.6, ZIPTIE_W], r = 0.4, center = true);
        }
    }
}

cable_guide();
