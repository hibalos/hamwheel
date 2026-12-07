# Hamwheel Animal Safety Guidelines

> **IMPORTANT**: Hamwheel (`v0.1.0`) is designed for **hamsters and other small pets**, is **unverified on live animals**, and is **not a medical or veterinary device**. Read and follow every rule below before placing any hardware near a pet enclosure.

The 5 rules in this document are **non-negotiable** for every Hamwheel build, remix, and derivative.

---

## The 5 Non-Negotiable Safety Rules

### 1. Keep All Electronics, Power, and Cables Strictly Outside the Cage
- Never place microcontrollers, sensors, batteries, power supplies, or wiring inside the pet's enclosure.
- Route USB and sensor cables **at least 15 mm away** from the outer surface of cage bars using [`cad/cable_guide.scad`](../cad/cable_guide.scad) (`standoff_mm >= 15.0`, enforced in CAD) so paws, whiskers, and teeth cannot pull or chew cables through the bars.
- Avoid dangling loops or tensioned wires that could snag a cage door or tip a freestanding wheel stand.

### 2. Use Only One Magnet, Fully Enclosed on the Outer Face of the Wheel
- **Neodymium magnets are life-threatening if swallowed** — swallowing more than one magnet (or a magnet plus metal) can pinch intestinal tissue across bowel walls and cause fatal perforation.
- Use **strictly ONE magnet** per wheel. Never store spare magnets near the cage.
- Mount the magnet exclusively on the **outer (non-running) face** of the wheel — never on the running surface where feet or teeth contact it.
- Fully enclose the magnet inside [`cad/magnet_cap.scad`](../cad/magnet_cap.scad) (`wall >= 1.6 mm`, 100% infill):
  - **`bottom_pocket` mode**: Bond the bottom face flush to the clean outer wheel surface with high-bond, non-solvent double-sided tape (e.g., 3M VHB) so the magnet cannot escape.
  - **`embedded_pause` mode**: Pause the print at the cavity top height, drop the single magnet inside, and finish printing solid PLA over it so all 6 sides are sealed in plastic.
- Avoid liquid superglue or strong solvent adhesives with lingering fumes near the pet enclosure; if any adhesive is used on an outer surface, allow full off-gassing away from the pet before installation.

### 3. Keep 3D-Printed PLA Out of Chewing Reach
- Standard 3D-printed PLA, filament dyes, and layer-line micro-fragments are **not verified safe to ingest**.
- Position external brackets and enclosures where the pet cannot reach or gnaw on them through cage bars or mesh.
- Inspect all printed parts regularly. **Remove the hardware immediately** if you see chew marks, stress whitening, cracks, loose tape, or wobble.

### 4. Perform a Pet-Free Dry-Run Balance & Clearance Check First
Before introducing the wheel back to your pet, spin it by hand at slow, medium, and fast speeds with the pet **out of the enclosure**:
- Confirm **zero physical contact** between the wheel, magnet cap, cage bars, and sensor bracket through a full 360° rotation (including axial shaft play).
- Confirm the wheel spins as freely and quietly as before, with **no new pinch points** between the wheel rim and stand/bars.
- Check rotational balance: if the wheel consistently settles with the magnet cap at the bottom, install a matching non-magnetic dummy cap (`is_counterweight = true` in `cad/magnet_cap.scad`) 180° opposite the magnet.
- Dim or cover status LEDs (default firmware keeps the RGB LED dim and disables per-pulse blinking) so nocturnal pets are not disturbed by flashing light.

### 5. Unverified on Live Animals & Not Veterinary Advice
- Hamwheel `v0.1.0` was designed simulator-first and has **not yet been validated with live animals**.
- Activity metrics and anomaly alerts (`low_activity`, `high_spike`, `offline`) are **observation aids only** and are **never a veterinary diagnosis**.
- Sensor drift, magnet gap shifts, Wi-Fi outages, or normal behavioral variation can trigger false alerts — and a pet can be unwell even when wheel activity looks normal.
- **Always consult a qualified exotic/small-animal veterinarian** if your pet's appetite, posture, coat, breathing, or behavior seems unusual.
- If your pet shows stress, hesitation, or avoids the wheel after installation, **remove the hardware immediately**.

---

## Printable Safety Checklists

### Pre-Install Checklist (Before Putting Hardware Near the Cage)
- [ ] All electronics, power bricks, and cables are mounted **outside** the cage.
- [ ] All cables near cage bars are held **>= 15 mm away** with `cable_guide.scad` (no slack loops within reach).
- [ ] **Only 1 magnet** is used, fully sealed inside `magnet_cap.scad` (`wall >= 1.6 mm`, 100% infill) on the wheel's **outer** face.
- [ ] Spare magnets are stored safely away from pets and children.
- [ ] Adhesive tape (e.g., 3M VHB) is firmly pressed onto a clean, dry outer surface with zero lifting edges and no lingering chemical odor.
- [ ] No 3D-printed part is reachable for chewing through cage bars.
- [ ] Firmware status LED is set to low brightness with pulse blinking OFF.

### Pet-Free Dry-Run Checklist (With Pet Out of Cage)
- [ ] Wheel spins freely through 360° at slow and fast speeds with **zero contact** against the sensor bracket or cage bars (even when gently pushing the wheel sideways on its axle).
- [ ] Wheel balance checked; 180° counterweight dummy cap installed if needed.
- [ ] No new pinch gaps created between the moving wheel and external stand/bars.
- [ ] Sensor triggers reliably per revolution (verified via dashboard or simulator/serial log).

### Weekly Maintenance Checklist
- [ ] Inspect `magnet_cap` and counterweight cap for secure adhesion, cracks, or loosening.
- [ ] Inspect external mount, enclosure, and cable guides for any chew marks, slipping zip ties, or shifted gap.
- [ ] Verify cables remain >= 15 mm outside the cage bars.
- [ ] Confirm your pet is using the wheel comfortably and normally.
