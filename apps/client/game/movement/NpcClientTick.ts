/**
 * Interpolate rotation toward target with given speed.
 * Handles wraparound and exact 180-degree snapping.
 *
 * @param currentRot Current rotation (0-2047)
 * @param targetRot Target rotation (0-2047)
 * @param speed Max rotation per tick
 * @returns New rotation value
 */
export function interpolateRotation(currentRot: number, targetRot: number, speed: number): number {
    const delta = (targetRot - currentRot) & 2047;
    if (delta === 0) return currentRot;

    // Determine shortest rotation direction
    // When delta === 1024 (exactly 180°), pick counterclockwise (dir = -1) as tie-breaker
    // to ensure smooth rotation instead of snapping
    const dir = delta >= 1024 ? -1 : 1;
    let newRot = (currentRot + dir * speed) & 2047;

    // Check if we've passed the target
    const newDelta = (targetRot - newRot) & 2047;
    const minDelta = Math.min(delta, 2048 - delta);
    if (newDelta > 2048 - speed || minDelta <= speed) {
        newRot = targetRot;
    }

    return newRot;
}

