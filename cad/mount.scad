// Hamwheel - External Adjustable Sensor Mount Bracket
// License: CC BY 4.0 (see LICENSE-hardware)
//
// Mounts OUTSIDE the cage (on cage bars or an external wheel stand) and provides
// a 20 mm slotted adjustment slide with 1 mm engraved tick marks to dial in the
// magnet-to-sensor trigger gap. Support-free, oriented flat on Z = 0.

include <params.scad>

/* [Mount Configuration] */
mount_mode  = "cage_bar";  // [cage_bar, wheel_stand]
sensor_type = "hall_unit"; // [hall_unit, reed, microbit]
part        = "both";      // [both, base, sled]

/* [Wheel & Gap Reference] */
wheel_d      = DEFAULT_WHEEL_D; // Outer wheel diameter (mm), reference only
gap          = 5.0;             // Nominal sensor-to-magnet gap (mm, reference only) - verify on hardware
slide_travel = 20.0;            // Slotted gap adjustment range (mm)

/* [Cage Bar / Stand Geometry] */
bar_d           = DEFAULT_BAR_D;     // Cage wire diameter (mm)
bar_pitch       = DEFAULT_BAR_PITCH; // Center-to-center bar spacing (mm)
stand_thickness = 5.0;               // Wheel stand upright thickness for wheel_stand mode (mm)

/* [Structure] */
wall = 3.0; // Base plate & bracket structural thickness (enforced >= 1.6 mm)

// -----------------------------------------------------------------------------
// Safety & Parameter Validation
// -----------------------------------------------------------------------------
assert(mount_mode == "cage_bar" || mount_mode == "wheel_stand", "invalid mount_mode");
assert(
    sensor_type == "hall_unit" || sensor_type == "reed" || sensor_type == "microbit",
    "invalid sensor_type"
);
assert(part == "both" || part == "base" || part == "sled", "invalid part selector");
assert(wall >= MIN_WALL_MM, "SAFETY: wall must be >= 1.6 mm");
assert(wheel_d >= 100.0 && wheel_d <= 400.0, "wheel_d out of range");
assert(gap >= 1.0 && gap <= 25.0, "gap out of range");
assert(slide_travel >= 10.0 && slide_travel <= 40.0, "slide_travel out of range");
assert(bar_d >= 1.0 && bar_d <= 8.0, "bar_d out of range");
assert(stand_thickness >= 1.5 && stand_thickness <= 20.0, "stand_thickness out of range");

// -----------------------------------------------------------------------------
// Derived Dimensions
// -----------------------------------------------------------------------------
base_t        = max(wall, 3.6);
rail_lip_w    = 4.0;
rail_lip_h    = 2.2;
channel_w     = 22.0;
base_w        = channel_w + 2 * rail_lip_w;
slot_len      = slide_travel + M3_CLEARANCE_D;
rail_l        = slide_travel + 18.0;
clamp_l       = (mount_mode == "cage_bar") ? 22.0 : max(18.0, stand_thickness + 12.0);
base_total_l  = clamp_l + rail_l;

sled_t         = max(wall, 3.2);
sled_rail_w    = channel_w - 2 * TOL_SLIDE;
sled_bolt_y    = 9.0; // Aligns sled rear flush with clamp_l at 0 mm scale mark
// Extend narrow carriage neck past front of base guide rails by slide_travel + 1.0 mm
// so wide cradles never intersect the guide rails across the full slide_travel range.
cradle_start_y = sled_bolt_y + (rail_l - 9.0) + 1.0;
sled_neck_l    = cradle_start_y + 2.0;

// -----------------------------------------------------------------------------
// Base Plate (External Clamp + 20 mm Slotted Slide with 1 mm Tick Marks)
// -----------------------------------------------------------------------------
module cage_bar_clamp_features() {
    // Anti-slip registration grooves on the underside (Z = 0) and zip-tie channels
    // so the base straps securely to EITHER vertical or horizontal outer cage bars
    // without protruding inside the cage.
    bar_groove_d = bar_d + TOL_TIGHT;

    // Two parallel bar registration grooves spaced by bar_pitch (or 2 * bar_pitch if small)
    span = (bar_pitch >= 8.0) ? bar_pitch : 2 * bar_pitch;
    for (sx = [-0.5, 0.5]) {
        translate([sx * span, clamp_l / 2, 0])
            rotate([90, 0, 0])
                cylinder(h = clamp_l + 2 * EPS, d = bar_groove_d, center = true);
    }

    // Crosswise horizontal bar registration groove for horizontal-wire cages
    translate([0, clamp_l / 2, 0])
        rotate([0, 90, 0])
            cylinder(h = base_w + 2 * EPS, d = bar_groove_d, center = true);

    // Four zip-tie pass-through slots flanking the clamp block
    for (sx = [-1, 1]) {
        for (sy = [-1, 1]) {
            translate([sx * (base_w / 2 - 4.2), clamp_l / 2 + sy * 5.2, -EPS])
                linear_extrude(height = base_t + rail_lip_h + 2 * EPS)
                    rounded_rect_2d([ZIPTIE_T + 0.6, ZIPTIE_W + 0.8], r = 0.4, center = true);
        }
    }
}

module wheel_stand_clamp_block() {
    // Saddle block straddling an external freestanding wheel stand upright.
    slot_w   = stand_thickness + TOL_SLIDE;
    cheek_t  = 4.0;
    saddle_h = base_t + 12.0;
    saddle_l = slot_w + 2 * cheek_t;

    difference() {
        translate([-base_w / 2, 0, 0])
            rounded_box([base_w, saddle_l, saddle_h], r = 2.0, center = false);

        // Upright channel opening upward (support-free U-saddle)
        translate([-(base_w + 2 * EPS) / 2, cheek_t, base_t])
            cube([base_w + 2 * EPS, slot_w, saddle_h]);

        // Horizontal M3 clamping pinch hole (teardrop, support-free)
        translate([0, saddle_l / 2, base_t + 6.0])
            teardrop_hole(M3_CLEARANCE_D, saddle_l + 2 * EPS, axis = "y", center = true);

        // Two zip-tie strap slots near the saddle base
        for (sx = [-1, 1]) {
            translate([sx * (base_w / 2 - 4.0), saddle_l / 2, -EPS])
                linear_extrude(height = base_t + 2 * EPS)
                    rounded_rect_2d([ZIPTIE_T + 0.6, ZIPTIE_W + 0.8], r = 0.4, center = true);
        }
    }
}

module mount_base() {
    slot_start_y = clamp_l + 9.0;
    slot_mid_y   = slot_start_y + slide_travel / 2;

    difference() {
        union() {
            // Main flat base plate
            translate([-base_w / 2, 0, 0])
                rounded_box([base_w, base_total_l, base_t], r = 2.0, center = false);

            // Twin guide rails along the adjustment section (prevent sled yaw)
            for (sx = [-1, 1]) {
                rail_x = (sx < 0) ? -base_w / 2 : channel_w / 2;
                translate([rail_x, clamp_l, base_t - EPS])
                    rounded_box([rail_lip_w, rail_l, rail_lip_h + EPS], r = 0.8, center = false);
            }

            // Rear clamp geometry for wheel_stand mode
            if (mount_mode == "wheel_stand") {
                wheel_stand_clamp_block();
            }
        }

        // Rear clamp cutouts for cage_bar mode
        if (mount_mode == "cage_bar") {
            cage_bar_clamp_features();
        }

        // 20 mm M3 adjustment slot along Y (flat underside on Z = 0 for support-free
        // printing; use a standard M3 washer under the bolt head on the exterior)
        translate([0, slot_mid_y, -EPS])
            rotate([0, 0, 90])
                linear_extrude(height = base_t + 2 * EPS)
                    stadium_2d(slot_len, M3_CLEARANCE_D);

        // Engraved 1 mm calibration tick marks along both guide rail tops (0..slide_travel)
        tick_depth = 0.5;
        tick_w     = 0.45;
        for (mm = [0 : 1 : floor(slide_travel)]) {
            is_major = (mm % 5 == 0);
            tick_len = is_major ? 2.6 : 1.5;
            ty = slot_start_y + mm;
            // Right-hand scale
            translate([channel_w / 2 + 0.3, ty - tick_w / 2, base_t + rail_lip_h - tick_depth])
                cube([tick_len, tick_w, tick_depth + EPS]);
            // Left-hand scale
            translate([-channel_w / 2 - 0.3 - tick_len, ty - tick_w / 2, base_t + rail_lip_h - tick_depth])
                cube([tick_len, tick_w, tick_depth + EPS]);
        }
    }
}

// -----------------------------------------------------------------------------
// Sensor Sled (Slides in Base Guide Rails, Sensor-Specific Cradle)
// -----------------------------------------------------------------------------
module sensor_cradle_hall() {
    // Cradle for M5Stack Hall Sensor Unit (32 x 24 x 8 mm), sensing face toward +Y.
    cradle_w = HALL_W + 2 * TOL_SLIDE + 2 * 2.0;
    cradle_l = HALL_L + 2 * TOL_SLIDE + 2 * 2.0;
    lip_h    = 5.0;

    translate([0, cradle_start_y, 0]) {
        difference() {
            union() {
                translate([-cradle_w / 2, 0, 0])
                    rounded_box([cradle_w, cradle_l, sled_t + lip_h], r = 2.0, center = false);
            }
            // Inner cavity for M5 Hall Unit
            translate([-(HALL_W + 2 * TOL_SLIDE) / 2, 2.0, sled_t])
                cube([HALL_W + 2 * TOL_SLIDE, HALL_L + 2 * TOL_SLIDE, lip_h + EPS]);

            // Rear Grove cable exit U-slot (on -Y side of cradle, away from wheel)
            translate([-7.0, -EPS, sled_t])
                cube([14.0, 2.0 + 2 * EPS, lip_h + EPS]);

            // Front sensing window relief (minimizes plastic between magnet and Hall IC)
            translate([-6.0, cradle_l - 2.0 - EPS, sled_t + 1.0])
                cube([12.0, 2.0 + 2 * EPS, lip_h + EPS]);

            // Two M2 mounting holes spaced at 16 mm (standard M5 Unit tab spacing)
            for (sx = [-8.0, 8.0]) {
                translate([sx, cradle_l / 2, -EPS])
                    cylinder(h = sled_t + 2 * EPS, d = M2_CLEARANCE_D);
            }

            // Centerline alignment notch on front rim (+Y)
            translate([-0.5, cradle_l - 1.2, -EPS])
                cube([1.0, 1.4, sled_t + 1.2]);
        }
    }
}

module sensor_cradle_reed() {
    // Low-profile V-groove cradle for a glass or plastic-encased reed switch tube.
    cradle_w = 28.0;
    cradle_l = 14.0;
    block_h  = sled_t + 4.5;

    translate([0, cradle_start_y, 0]) {
        difference() {
            translate([-cradle_w / 2, 0, 0])
                rounded_box([cradle_w, cradle_l, block_h], r = 2.0, center = false);

            // Reed tube horizontal cradle groove along X near the front (+Y) edge
            translate([0, cradle_l - 4.5, block_h - 1.0])
                rotate([0, 90, 0])
                    cylinder(h = cradle_w + 2 * EPS, d = 5.5, center = true);

            // Twin zip-tie slots to secure reed switch body & leads cleanly
            for (sx = [-8.5, 8.5]) {
                translate([sx, cradle_l - 9.5, -EPS])
                    linear_extrude(height = block_h + 2 * EPS)
                        rounded_rect_2d([ZIPTIE_W + 0.6, ZIPTIE_T + 0.6], r = 0.3, center = true);
            }

            // Center alignment notch on front edge
            translate([-0.5, cradle_l - 1.2, -EPS])
                cube([1.0, 1.4, block_h + EPS]);
        }
    }
}

module sensor_cradle_microbit() {
    // Cradle ledge holding case_microbit.scad (outer_w = 56.8 mm) facing the wheel.
    // Inner width between 2.4 mm side stops is 57.6 mm (56.8 + 0.8 mm slide clearance).
    stop_t         = 2.4;
    case_outer_w   = MICROBIT_W + 2 * 0.40 + 2 * DEFAULT_WALL_MM;
    cradle_inner_w = case_outer_w + 0.8;
    cradle_w       = cradle_inner_w + 2 * stop_t; // 62.4 mm
    cradle_l       = 20.5;
    lip_h          = 6.0;

    translate([0, cradle_start_y, 0]) {
        difference() {
            union() {
                translate([-cradle_w / 2, 0, 0])
                    rounded_box([cradle_w, cradle_l, sled_t], r = 2.0, center = false);
                // Side alignment stops
                for (sx = [-1, 1]) {
                    tab_x = (sx < 0) ? -cradle_w / 2 : cradle_w / 2 - stop_t;
                    translate([tab_x, 0, sled_t - EPS])
                        rounded_box([stop_t, cradle_l, lip_h + EPS], r = 0.8, center = false);
                }
                // Rear stop rail
                translate([-cradle_w / 2, 0, sled_t - EPS])
                    rounded_box([cradle_w, stop_t, lip_h + EPS], r = 0.8, center = false);
            }

            // Twin zip-tie slots to strap micro:bit case down firmly
            for (sx = [-18.0, 18.0]) {
                translate([sx, cradle_l / 2 + 1.0, -EPS])
                    linear_extrude(height = sled_t + 2 * EPS)
                        rounded_rect_2d([ZIPTIE_W + 0.8, ZIPTIE_T + 0.8], r = 0.4, center = true);
            }

            // Centerline alignment notch on front edge
            translate([-0.5, cradle_l - 1.4, -EPS])
                cube([1.0, 1.6, sled_t + 2 * EPS]);
        }
    }
}

module mount_sled() {
    difference() {
        union() {
            // Sliding carriage body + extended narrow neck clearing base guide rails
            translate([-sled_rail_w / 2, 0, 0])
                rounded_box([sled_rail_w, sled_neck_l, sled_t], r = 1.5, center = false);

            // Sensor-specific cradle extending forward (+Y) past base guide rails
            if (sensor_type == "hall_unit") {
                sensor_cradle_hall();
            } else if (sensor_type == "reed") {
                sensor_cradle_reed();
            } else {
                sensor_cradle_microbit();
            }
        }

        // Center M3 bolt hole (aligns with base 20 mm slot)
        translate([0, sled_bolt_y, -EPS])
            cylinder(h = sled_t + 2 * EPS, d = M3_CLEARANCE_D);

        // Recessed M3 hex nut pocket on top face of sled carriage
        translate([0, sled_bolt_y, sled_t - M3_NUT_H + 0.6])
            cylinder(h = M3_NUT_H + EPS, d = M3_NUT_AF / cos(30), $fn = 6);

        // Reference pointer notches on left/right edges matching base 1 mm scale
        for (sx = [-1, 1]) {
            translate([sx * sled_rail_w / 2, sled_bolt_y, -EPS])
                rotate([0, 0, (sx > 0) ? 0 : 180])
                    linear_extrude(height = sled_t + 2 * EPS)
                        polygon([[0.2, 1.2], [-1.5, 0], [0.2, -1.2]]);
        }
    }
}

// -----------------------------------------------------------------------------
// Build Plate Layout (flat on Z = 0, comfortably within 180 x 180 mm A1 mini bed)
// -----------------------------------------------------------------------------
if (part == "base") {
    mount_base();
} else if (part == "sled") {
    mount_sled();
} else {
    mount_base();
    sled_offset_x = base_w / 2 + ((sensor_type == "microbit") ? 42.0 : 28.0);
    translate([sled_offset_x, 0, 0])
        mount_sled();
}
