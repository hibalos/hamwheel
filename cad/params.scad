// Hamwheel - Shared CAD Parameters & Helper Modules
// License: CC BY 4.0 (see LICENSE-hardware)
// Target printer: Bambu Lab A1 mini (180 x 180 x 180 mm, 0.4 mm nozzle, PLA Basic)
// All parts are support-free (<= 45 deg overhangs) and oriented flat on Z = 0.

// -----------------------------------------------------------------------------
// Global Resolution & Numeric Epsilon
// -----------------------------------------------------------------------------
$fn = 48;
EPS = 0.05;
MAX_PRINT_BED_MM = 180.0;

// -----------------------------------------------------------------------------
// Print Tolerances (0.4 mm nozzle, PLA Basic)
// -----------------------------------------------------------------------------
TOL_SLIDE = 0.35; // Sliding fit / enclosure inner clearance
TOL_SNAP  = 0.25; // Snap-fit lip clearance
TOL_TIGHT = 0.15; // Snug clip fit

// -----------------------------------------------------------------------------
// Non-Negotiable Safety Minimums (see docs/safety.md)
// -----------------------------------------------------------------------------
MIN_WALL_MM         = 1.6;  // Minimum 4 walls at 0.4 mm nozzle
DEFAULT_WALL_MM     = 2.0;  // Standard structural wall thickness
MIN_STANDOFF_MM     = 15.0; // Minimum cable standoff distance outside cage bars
DEFAULT_STANDOFF_MM = 18.0; // Default cable standoff distance outside cage bars

// -----------------------------------------------------------------------------
// Standard Metric Fasteners & Zip-Ties
// -----------------------------------------------------------------------------
M2_CLEARANCE_D = 2.3;
M2_TAP_D       = 1.8;
M2_HEAD_D      = 4.2;
M2_HEAD_H      = 1.8;

M3_CLEARANCE_D = 3.4;
M3_TAP_D       = 2.8;
M3_HEAD_D      = 6.0;
M3_NUT_AF      = 5.7; // Across-flats with print clearance
M3_NUT_H       = 2.6;

ZIPTIE_W = 3.2; // Fits standard 2.5 mm nylon cable ties
ZIPTIE_T = 1.6;

// -----------------------------------------------------------------------------
// Nominal Board, Sensor & Cage Dimensions (verify on physical hardware)
// -----------------------------------------------------------------------------
ATOM_W = 24.0;
ATOM_L = 24.0;
ATOM_H = 10.0;

HALL_W = 32.0;
HALL_L = 24.0;
HALL_H = 8.0;

MICROBIT_W       = 52.0;
MICROBIT_L       = 42.0;
MICROBIT_TOTAL_H = 11.7;

DEFAULT_WHEEL_D   = 210.0; // Outer wheel diameter (inner running track ~195 mm)
DEFAULT_BAR_D     = 2.5;
DEFAULT_BAR_PITCH = 10.0;
DEFAULT_CABLE_D   = 4.0;

// -----------------------------------------------------------------------------
// Reusable Support-Free Geometry Helpers
// -----------------------------------------------------------------------------

// 2D rounded rectangle (manifold hull of 4 corner circles).
module rounded_rect_2d(size, r = 2.0, center = false) {
    w = size[0];
    l = size[1];
    rad = max(0.1, min(r, w / 2 - EPS, l / 2 - EPS));
    offset_x = center ? -w / 2 : 0;
    offset_y = center ? -l / 2 : 0;

    translate([offset_x, offset_y])
        hull() {
            translate([rad, rad]) circle(r = rad);
            translate([w - rad, rad]) circle(r = rad);
            translate([rad, l - rad]) circle(r = rad);
            translate([w - rad, l - rad]) circle(r = rad);
        }
}

// 3D box with vertical rounded edges, sitting flat on Z = 0 when center = false.
module rounded_box(size, r = 2.0, center = false) {
    if (center) {
        linear_extrude(height = size[2], center = true)
            rounded_rect_2d([size[0], size[1]], r = r, center = true);
    } else {
        linear_extrude(height = size[2], center = false)
            rounded_rect_2d([size[0], size[1]], r = r, center = false);
    }
}

// 2D stadium / slot centered at the origin along the X axis.
module stadium_2d(length, width) {
    r = width / 2;
    span = max(0, length - width);
    hull() {
        translate([-span / 2, 0]) circle(r = r);
        translate([ span / 2, 0]) circle(r = r);
    }
}

// 2D teardrop profile with exact 45-degree tangent crown pointing toward +Y.
module teardrop_2d(d) {
    r = d / 2;
    t = r / sqrt(2);
    hull() {
        circle(r = r);
        polygon([
            [0, r * sqrt(2)],
            [ t, t],
            [-t, t]
        ]);
    }
}

// Support-free horizontal teardrop hole along "x" or "y" axis (45-deg peak points +Z).
module teardrop_hole(d, length, axis = "x", center = true) {
    assert(axis == "x" || axis == "y", "teardrop_hole axis must be 'x' or 'y'");
    if (axis == "x") {
        rotate([90, 0, 90])
            linear_extrude(height = length, center = center)
                teardrop_2d(d);
    } else {
        rotate([90, 0, 0])
            linear_extrude(height = length, center = center)
                teardrop_2d(d);
    }
}

// Flat zip-tie mounting ear sitting on Z = 0, centered on Y, extending along +X from X = 0.
module zip_tie_ear(ear_l = 9.0, ear_w = 11.0, ear_h = 3.2, slot_w = ZIPTIE_W, slot_t = ZIPTIE_T) {
    difference() {
        translate([0, -ear_w / 2, 0])
            rounded_box([ear_l, ear_w, ear_h], r = 2.0, center = false);
        translate([ear_l / 2 + 0.5, 0, -EPS])
            linear_extrude(height = ear_h + 2 * EPS)
                rounded_rect_2d([slot_t, slot_w + 1.4], r = 0.4, center = true);
    }
}
