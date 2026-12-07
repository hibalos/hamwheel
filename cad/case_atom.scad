// Hamwheel - External Enclosure for M5Stack ATOM Lite (+ Optional M5 Hall Unit)
// License: CC BY 4.0 (see LICENSE-hardware)
//
// SAFETY (see docs/safety.md):
// - Mount OUTSIDE the cage only. Never place electronics inside the cage.
// - Support-free design, oriented flat on Z = 0 (body + lid laid out along Y).
// - Verify physical board tolerances before final print.

include <params.scad>

/* [Enclosure Layout] */
// "atom_only": compact box for ATOM Lite (24 x 24 x 10 mm).
// "combined":  side-by-side box for ATOM Lite + M5 Hall Unit (32 x 24 x 8 mm).
layout   = "atom_only"; // [atom_only, combined]
lid_type = "snap";      // [snap, m2_screw]
part     = "both";      // [both, body, lid]

/* [Dimensions & Tolerances] */
wall      = DEFAULT_WALL_MM; // Wall thickness (enforced >= 1.6 mm)
clearance = TOL_SLIDE;       // Inner PCB clearance per side (mm)

// -----------------------------------------------------------------------------
// Safety & Parameter Validation
// -----------------------------------------------------------------------------
assert(layout == "atom_only" || layout == "combined", "layout must be 'atom_only' or 'combined'");
assert(lid_type == "snap" || lid_type == "m2_screw", "lid_type must be 'snap' or 'm2_screw'");
assert(part == "both" || part == "body" || part == "lid", "part must be 'both', 'body', or 'lid'");
assert(wall >= MIN_WALL_MM, "SAFETY: wall must be >= 1.6 mm");
assert(clearance >= 0.15 && clearance <= 1.0, "clearance out of range");

// -----------------------------------------------------------------------------
// Derived Dimensions
// -----------------------------------------------------------------------------
floor_t   = wall;
lid_t     = wall;
corner_r  = 2.5;

atom_cav_w = ATOM_W + 2 * clearance;
atom_cav_l = ATOM_L + 2 * clearance;
hall_cav_w = HALL_W + 2 * clearance;
// Internal Grove jumper bay in combined layout (room for two opposing HY2.0-4P plugs + bend)
cable_bay  = 22.0;

inner_w = (layout == "atom_only")
    ? atom_cav_w
    : (atom_cav_w + cable_bay + hall_cav_w);
inner_l = max(ATOM_L, HALL_L) + 2 * clearance;
inner_h = ATOM_H + clearance + 1.5; // Extra 1.5 mm headroom for snap lip

outer_w = inner_w + 2 * wall;
outer_l = inner_l + 2 * wall;
outer_h = floor_t + inner_h;

// Center X of ATOM Lite bay inside the enclosure
atom_cx = (layout == "atom_only")
    ? 0
    : (-inner_w / 2 + atom_cav_w / 2);

// Center X of Hall Unit bay (combined layout only)
hall_cx = (layout == "combined")
    ? (inner_w / 2 - hall_cav_w / 2)
    : 0;

// M2 screw boss offsets (external corner lugs when lid_type == "m2_screw")
screw_lug_d = 6.0;
screw_ox    = outer_w / 2 + 1.2;
screw_oy    = outer_l / 2 - 3.0;

// -----------------------------------------------------------------------------
// Enclosure Body (centered on X/Y, sitting flat on Z = 0)
// -----------------------------------------------------------------------------
module render_body() {
    difference() {
        union() {
            translate([-outer_w / 2, -outer_l / 2, 0])
                rounded_box([outer_w, outer_l, outer_h], r = corner_r, center = false);

            // External zip-tie mounting ears on port-free flanks
            if (layout == "atom_only") {
                translate([outer_w / 2 - 1.5, 0, 0])
                    zip_tie_ear(ear_l = 9.0, ear_w = 12.0, ear_h = 3.2);
                translate([-outer_w / 2 + 1.5, 0, 0])
                    mirror([1, 0, 0])
                        zip_tie_ear(ear_l = 9.0, ear_w = 12.0, ear_h = 3.2);
            } else {
                // Combined layout: ears on -Y rear wall so -X USB-C and +Y Hall face stay clear
                for (ex = [atom_cx, hall_cx]) {
                    translate([ex, -outer_l / 2 + 1.5, 0])
                        rotate([0, 0, -90])
                            zip_tie_ear(ear_l = 9.0, ear_w = 12.0, ear_h = 3.2);
                }
            }

            if (lid_type == "m2_screw") {
                for (sx = [-1, 1], sy = [-1, 1]) {
                    translate([sx * screw_ox, sy * screw_oy, 0])
                        cylinder(h = outer_h, d = screw_lug_d);
                }
            }
        }

        // Main inner cavity
        translate([-inner_w / 2, -inner_l / 2, floor_t])
            rounded_box([inner_w, inner_l, inner_h + EPS], r = 1.2, center = false);

        // Port & sensing window U-slot openings:
        // - atom_only: USB-C on -Y wall, Grove PORT.A on +Y wall.
        // - combined:  ATOM Lite rotated 90 deg so USB-C exits -X and Grove PORT.A faces +X
        //              into cable_bay; Hall Unit Grove faces -X into cable_bay with front
        //              Hall sensing window relief on +Y wall.
        if (layout == "atom_only") {
            // USB-C U-slot on rear wall (-Y)
            translate([atom_cx - 6.0, -outer_l / 2 - EPS, floor_t + 1.2])
                cube([12.0, wall + 2 * EPS, inner_h]);
            // Grove PORT.A U-slot on front wall (+Y)
            translate([atom_cx - 6.5, outer_l / 2 - wall - EPS, floor_t + 1.0])
                cube([13.0, wall + 2 * EPS, inner_h]);
        } else {
            // USB-C U-slot on left wall (-X) for 90-deg rotated ATOM Lite
            translate([-outer_w / 2 - EPS, -6.0, floor_t + 1.2])
                cube([wall + 2 * EPS, 12.0, inner_h]);
            // Hall Unit front sensing window relief on front wall (+Y)
            translate([hall_cx - 6.0, outer_l / 2 - wall - EPS, floor_t + 3.0])
                cube([12.0, wall + 2 * EPS, inner_h]);
        }

        // Rear M2 mounting hole centered under ATOM Lite with 45-deg countersink
        translate([atom_cx, 0, -EPS])
            cylinder(h = floor_t + 2 * EPS, d = M2_CLEARANCE_D);
        translate([atom_cx, 0, -EPS])
            cylinder(h = 1.0 + EPS, d1 = M2_HEAD_D, d2 = M2_CLEARANCE_D);

        // Side-wall thermal vent slots (kept well below snap-fit detents)
        vent_z0 = floor_t + 1.8;
        vent_h  = max(2.4, outer_h - 4.2 - vent_z0);
        if (layout == "atom_only") {
            for (sx = [-1, 1]) {
                for (vy = [-5.0, 0.0, 5.0]) {
                    translate([sx * (outer_w / 2 - wall / 2), vy, vent_z0 + vent_h / 2])
                        cube([wall + 2 * EPS, 2.0, vent_h], center = true);
                }
            }
        } else {
            // Right (+X) wall vents behind Hall bay (avoid -X USB-C slot)
            for (vy = [-5.0, 0.0, 5.0]) {
                translate([outer_w / 2 - wall / 2, vy, vent_z0 + vent_h / 2])
                    cube([wall + 2 * EPS, 2.0, vent_h], center = true);
            }
            // Rear (-Y) wall vents across center cable bay
            for (vx = [-5.0, 0.0, 5.0]) {
                translate([vx, -outer_l / 2 + wall / 2, vent_z0 + vent_h / 2])
                    cube([2.0, wall + 2 * EPS, vent_h], center = true);
            }
        }

        // Internal snap-fit detents on solid port-free walls (above thermal vents)
        if (lid_type == "snap") {
            if (layout == "atom_only") {
                for (sx = [-1, 1]) {
                    translate([sx * (inner_w / 2 + 0.35), 0, outer_h - 1.6])
                        cube([0.9, min(10.0, inner_l * 0.4), 1.0], center = true);
                }
            } else {
                // In combined layout, X = 0 (cable_bay center) is solid on both -Y and +Y
                for (sy = [-1, 1]) {
                    translate([0, sy * (inner_l / 2 + 0.35), outer_h - 1.6])
                        cube([10.0, 0.9, 1.0], center = true);
                }
            }
        }

        // M2 tap holes
        if (lid_type == "m2_screw") {
            for (sx = [-1, 1], sy = [-1, 1]) {
                translate([sx * screw_ox, sy * screw_oy, floor_t])
                    cylinder(h = outer_h - floor_t + EPS, d = M2_TAP_D);
            }
        }
    }

    if (layout == "combined") {
        // 2.0 mm floor riser under the 8 mm-tall Hall Unit
        translate([hall_cx - hall_cav_w / 2 + 0.2, -inner_l / 2 + 0.2, floor_t - EPS])
            cube([hall_cav_w - 0.4, inner_l - 0.4, (ATOM_H - HALL_H) + EPS]);

        // Low bay divider with wide Grove plug & cable passage into cable_bay
        div_x = -inner_w / 2 + atom_cav_w;
        difference() {
            translate([div_x, -inner_l / 2, floor_t - EPS])
                cube([1.6, inner_l, 6.0 + EPS]);
            translate([div_x - EPS, -7.0, floor_t + 0.8])
                cube([1.6 + 2 * EPS, 14.0, 6.0]);
        }
    }
}

module render_lid() {
    lip_h  = 2.2;
    lip_t  = 1.4;
    lip_w  = inner_w - 2 * TOL_SNAP;
    lip_l  = inner_l - 2 * TOL_SNAP;
    win_sz = 11.0;

    difference() {
        union() {
            translate([-outer_w / 2, -outer_l / 2, 0])
                rounded_box([outer_w, outer_l, lid_t], r = corner_r, center = false);

            if (lid_type == "m2_screw") {
                for (sx = [-1, 1], sy = [-1, 1]) {
                    translate([sx * screw_ox, sy * screw_oy, 0])
                        cylinder(h = lid_t, d = screw_lug_d);
                }
            }

            // Inner perimeter registration lip (relieved across port U-slots)
            translate([0, 0, lid_t - EPS])
                difference() {
                    translate([-lip_w / 2, -lip_l / 2, 0])
                        rounded_box([lip_w, lip_l, lip_h + EPS], r = 1.0, center = false);
                    translate([-(lip_w - 2 * lip_t) / 2, -(lip_l - 2 * lip_t) / 2, -EPS])
                        rounded_box([lip_w - 2 * lip_t, lip_l - 2 * lip_t, lip_h + 3 * EPS], r = 0.6, center = false);

                    if (layout == "atom_only") {
                        // Relieve -Y USB-C and +Y Grove PORT.A U-slots
                        translate([-6.5, -lip_l / 2 - EPS, -EPS])
                            cube([13.0, lip_t + 2 * EPS, lip_h + 3 * EPS]);
                        translate([-7.0, lip_l / 2 - lip_t - EPS, -EPS])
                            cube([14.0, lip_t + 2 * EPS, lip_h + 3 * EPS]);
                    } else {
                        // Lid flips 180 deg around Y (X -> -X):
                        // +X edge aligns with body -X USB-C U-slot
                        translate([lip_w / 2 - lip_t - EPS, -6.5, -EPS])
                            cube([lip_t + 2 * EPS, 13.0, lip_h + 3 * EPS]);
                        // +Y edge at -hall_cx aligns with body Hall sensing window
                        translate([-hall_cx - 6.5, lip_l / 2 - lip_t - EPS, -EPS])
                            cube([13.0, lip_t + 2 * EPS, lip_h + 3 * EPS]);
                    }
                }

            // Snap-fit nubs matching body detents on solid port-free walls
            if (lid_type == "snap") {
                if (layout == "atom_only") {
                    for (sx = [-1, 1]) {
                        translate([sx * (lip_w / 2 + 0.25), 0, lid_t + lip_h - 0.7])
                            cube([0.7, min(9.0, inner_l * 0.36), 0.8], center = true);
                    }
                } else {
                    for (sy = [-1, 1]) {
                        translate([0, sy * (lip_l / 2 + 0.25), lid_t + lip_h - 0.7])
                            cube([9.0, 0.7, 0.8], center = true);
                    }
                }
            }
        }

        // LED & G39 push-button access window (mirrored in X for 180-deg lid flip)
        translate([-atom_cx - win_sz / 2, -win_sz / 2, -EPS])
            rounded_box([win_sz, win_sz, lid_t + lip_h + 2 * EPS], r = 1.6, center = false);

        if (lid_type == "m2_screw") {
            for (sx = [-1, 1], sy = [-1, 1]) {
                translate([sx * screw_ox, sy * screw_oy, -EPS])
                    cylinder(h = lid_t + 2 * EPS, d = M2_CLEARANCE_D);
            }
        }
    }
}

if (part == "body") {
    render_body();
} else if (part == "lid") {
    render_lid();
} else {
    render_body();
    translate([0, outer_l + 10.0, 0])
        render_lid();
}
