# Hamwheel 3D-Printed Parts (`cad/`)

> **License**: All 3D models and CAD documentation in `cad/` are licensed under **CC BY 4.0** (see [`../LICENSE-hardware`](../LICENSE-hardware)).
>
> **Safety first**: Read [`../docs/safety.md`](../docs/safety.md) before printing or installing any part. Every electronic part, cable, and 3D-printed bracket stays **outside** the cage; only a single fully enclosed magnet cap mounts on the **outer** (non-running) face of the wheel.

All parts are parametric OpenSCAD designs, oriented flat on `Z = 0`, support-free (`<= 45°` overhangs), and sized to fit comfortably on a **Bambu Lab A1 mini** (`180 × 180 × 180 mm` build volume).

## Parts Overview

| File | Purpose | Key Parameters (`params.scad` shared) |
|---|---|---|
| `params.scad` | Shared tolerances, M2/M3 fastener dimensions, safety minimums (`wall >= 1.6 mm`, `standoff_mm >= 15.0 mm`), and support-free helpers | `MIN_WALL_MM`, `MIN_STANDOFF_MM`, `TOL_SLIDE`, `TOL_SNAP` |
| `mount.scad` | External sensor bracket clamping onto cage bars or an external wheel stand, with a `20 mm` slotted gap slide and `1 mm` tick marks | `mount_mode` (`cage_bar` \| `wheel_stand`), `sensor_type` (`hall_unit` \| `reed` \| `microbit`), `bar_d`, `bar_pitch`, `stand_thickness` |
| `magnet_cap.scad` | Low-profile rounded cap that **fully encloses a single magnet** on the wheel's outer face (+ optional 180° counterweight dummy cap) | `encapsulation_mode` (`bottom_pocket` \| `embedded_pause`), `magnet_shape` (`cube` \| `cylinder`), `magnet_size`, `magnet_h`, `is_counterweight` |
| `case_atom.scad` | External enclosure for M5Stack ATOM Lite (`24×24×10 mm`), standalone or combined with M5 Hall Unit (`32×24×8 mm`); USB-C, Grove, LED/button window, M2 mount, vents, zip-tie ears | `layout` (`atom_only` \| `combined`), `lid_type` (`snap` \| `m2_screw`), `wall`, `clearance` |
| `case_microbit.scad` | External bench-test enclosure for micro:bit V2 with optional alligator-clip edge cutout and rear magnetometer alignment crosshair | `edge_access` (`true` \| `false`), `wall`, `clearance`, `mag_mark_x`, `mag_mark_y` |
| `cable_guide.scad` | Clip-on cage-bar cable standoff routing USB/Grove cables **>= 15 mm** outside the cage bars | `standoff_mm` (`18.0`, enforced `>= 15.0`), `bar_d`, `bar_pitch`, `cable_d`, `slot_count` |

## Bambu Lab A1 mini Print Settings (PLA Basic, 0.4 mm Nozzle)

| Part Group | Layer Height | Walls | Infill | Supports | Adhesion / Notes |
|---|---|---|---|---|---|
| `mount.scad`, `case_atom.scad`, `case_microbit.scad`, `cable_guide.scad` | `0.20 mm` | 3–4 | 20–30% Gyroid | **None** | Standard textured PEI plate |
| `magnet_cap.scad` | `0.12–0.16 mm` | 4 | **100%** | **None** | Optional 3 mm outer brim. In `embedded_pause` mode, add a slicer pause at the `pause Z height` printed in OpenSCAD console, drop the magnet in with a dab of non-solvent adhesive if loose, and resume. |

Estimated filament for one full ATOM Lite set (mount + magnet cap + counterweight + case + 2 cable guides): **~35–60 g** (~1.5–2.5 h on A1 mini).

## Rendering STL Files Locally

Open any `.scad` file in [OpenSCAD](https://openscad.org/) and customize parameters in the Customizer panel, or export from the command line:

```bash
mkdir -p build && openscad --hardwarnings -o build/mount_cage_hall.stl \
  -D 'mount_mode="cage_bar"' -D 'sensor_type="hall_unit"' \
  cad/mount.scad
```

All CI-verified presets are listed in [`presets.json`](./presets.json).

## Hardware Verification & Prototype Log

> **Status**: Unverified on real hardware / live pets (`v0.1.0`). Always verify fit, magnet trigger gap, and mechanical clearance on your specific wheel and cage before use.

| Rev | Date | Printer / Material | Part(s) | Measured Fit / Notes | Status |
|---|---|---|---|---|---|
| `v0.1.0` | — | Bambu Lab A1 mini / PLA Basic | All parts | Initial parametric design; awaiting first physical test print & HW-01..HW-05 checks | Pending print |
