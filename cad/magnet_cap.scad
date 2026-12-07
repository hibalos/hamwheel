// Hamwheel - Outer-Wheel Single-Magnet Encapsulation Cap
// License: CC BY 4.0 (see LICENSE-hardware)
//
// SAFETY (see docs/safety.md):
// - Use ONLY ONE magnet on the wheel, mounted exclusively on the OUTER
//   (non-running) face, fully enclosed inside this cap.
// - Never expose bare magnets where a pet could detach or ingest them.
// - Print at 0.12-0.16 mm layer height, 4 walls, 100% infill.

include <params.scad>

/* [Encapsulation Mode] */
// "bottom_pocket": sealed against outer wheel face with non-solvent 3M VHB tape.
// "embedded_pause": fully enclosed internal cavity; insert magnet during slicer pause.
encapsulation_mode = "bottom_pocket"; // [bottom_pocket, embedded_pause]

// Set true to print a matching 180-degree counterweight dummy cap (no magnet).
is_counterweight = false;

/* [Magnet Dimensions] */
magnet_shape = "cube"; // [cube, cylinder]
magnet_size  = 3.175;  // Side length (cube) or diameter (cylinder) in mm (1/8 in = 3.175)
magnet_h     = 3.175;  // Magnet height / thickness in mm
magnet_tol   = 0.25;   // Radial / side drop-in clearance in mm

/* [Cap Geometry] */
wall        = 2.0;  // Side wall around magnet (enforced >= 1.6 mm)
top_wall    = 2.0;  // Roof thickness above magnet (enforced >= 1.6 mm; >= 2.0 keeps bevel corner thick)
pause_floor = 0.8;  // Bottom layer thickness in embedded_pause mode
flange_d    = 16.0; // Outer adhesive base diameter in mm
flange_h    = 1.6;  // Base flange thickness in mm

// -----------------------------------------------------------------------------
// Safety & Parameter Validation
// -----------------------------------------------------------------------------
assert(
    encapsulation_mode == "bottom_pocket" || encapsulation_mode == "embedded_pause",
    "encapsulation_mode must be 'bottom_pocket' or 'embedded_pause'"
);
assert(
    magnet_shape == "cube" || magnet_shape == "cylinder",
    "magnet_shape must be 'cube' or 'cylinder'"
);
assert(wall >= MIN_WALL_MM, "SAFETY: wall must be >= 1.6 mm");
assert(top_wall >= MIN_WALL_MM, "SAFETY: top_wall must be >= 1.6 mm");
assert(pause_floor >= 0.6, "pause_floor must be >= 0.6 mm");
assert(magnet_size > 0 && magnet_h > 0, "magnet dimensions must be > 0");
assert(flange_h >= 1.2, "flange_h must be >= 1.2 mm");

// -----------------------------------------------------------------------------
// Derived Dimensions
// -----------------------------------------------------------------------------
cav_xy    = magnet_size + 2 * magnet_tol;
cav_h     = magnet_h + magnet_tol;
cav_span  = (magnet_shape == "cube") ? cav_xy * sqrt(2) : cav_xy;

boss_d    = cav_span + 2 * wall;
eff_flange_d = max(flange_d, boss_d + 3.6);

cav_z0        = (encapsulation_mode == "embedded_pause") ? pause_floor : 0;
cav_top_z     = cav_z0 + cav_h;
total_h       = max(flange_h + 1.6, cav_top_z + top_wall);
// Clamp 45-deg crown bevel so diagonal perpendicular wall thickness at the cavity
// corner remains strictly >= MIN_WALL_MM (1.6 mm) in all directions.
crown_chamfer = max(
    0,
    min(1.8, wall + top_wall - MIN_WALL_MM * sqrt(2) - 0.01, total_h - flange_h - 0.6)
);
eff_top_wall  = total_h - cav_top_z;
corner_wall   = (wall + eff_top_wall - crown_chamfer) / sqrt(2);
assert(
    corner_wall >= MIN_WALL_MM,
    "SAFETY: diagonal corner wall at crown bevel must be >= 1.6 mm"
);

// Informative slicer hint when using pause-at-height encapsulation
if (!is_counterweight && encapsulation_mode == "embedded_pause") {
    echo(str("Hamwheel magnet_cap pause Z height (mm): ", cav_top_z));
}

// -----------------------------------------------------------------------------
// Geometry
// -----------------------------------------------------------------------------
module cap_outer_body() {
    // Low-profile smooth frustum + rounded flange; all slopes <= 45 deg (support-free).
    transition_h = min(1.6, (eff_flange_d - boss_d) / 2);
    boss_start_z = flange_h + transition_h;
    crown_z      = total_h - crown_chamfer;

    union() {
        // Adhesive base flange
        cylinder(h = flange_h, d = eff_flange_d);

        // Smooth 45-deg transition from flange to central magnet dome
        if (transition_h > EPS) {
            translate([0, 0, flange_h - EPS])
                cylinder(h = transition_h + EPS, d1 = eff_flange_d, d2 = boss_d);
        }

        // Main cylindrical wall
        if (crown_z > boss_start_z) {
            translate([0, 0, boss_start_z - EPS])
                cylinder(h = crown_z - boss_start_z + EPS, d = boss_d);
        }

        // Smooth beveled crown (no sharp edges)
        if (crown_chamfer > EPS) {
            translate([0, 0, crown_z - EPS])
                cylinder(
                    h = crown_chamfer + EPS,
                    d1 = boss_d,
                    d2 = max(2.0, boss_d - 2 * crown_chamfer)
                );
        }
    }
}

module magnet_cavity() {
    if (encapsulation_mode == "bottom_pocket") {
        // Opens strictly on the bottom (Z = 0) mounting face; sealed by 3M VHB tape.
        if (magnet_shape == "cube") {
            translate([-cav_xy / 2, -cav_xy / 2, -EPS])
                cube([cav_xy, cav_xy, cav_h + EPS]);
        } else {
            translate([0, 0, -EPS])
                cylinder(h = cav_h + EPS, d = cav_xy);
        }
    } else {
        // Completely sealed internal cavity; insert magnet at pause_z during print.
        if (magnet_shape == "cube") {
            translate([-cav_xy / 2, -cav_xy / 2, cav_z0])
                cube([cav_xy, cav_xy, cav_h]);
        } else {
            translate([0, 0, cav_z0])
                cylinder(h = cav_h, d = cav_xy);
        }
    }
}

module counterweight_marker() {
    // Shallow recessed ring on the bottom face to distinguish dummy counterweight
    // from the active magnet cap without compromising VHB tape adhesion.
    translate([0, 0, -EPS])
        difference() {
            cylinder(h = 0.4 + EPS, d = max(4.0, boss_d * 0.55));
            cylinder(h = 0.4 + 2 * EPS, d = max(2.0, boss_d * 0.55 - 1.6));
        }
}

module magnet_cap() {
    difference() {
        cap_outer_body();
        if (is_counterweight) {
            counterweight_marker();
        } else {
            magnet_cavity();
        }
    }
}

magnet_cap();
