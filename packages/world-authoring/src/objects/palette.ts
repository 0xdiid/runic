// The office palette as the client's packed HSL (hue 0..63 = 0..360 degrees, saturation 0..7, lightness
// 0..127). Ranges follow docs/assets/STYLE.md: muted saturations (0..4) and mid lightness, with the
// rendered lightness ending up at roughly 0.9 x this value on upward faces under the loc lighting used
// in library.ts. Names, not numbers, are used in the generators so the look can be retuned here.

import { packHsl } from "../model.ts";

const c = packHsl;

export const P = {
    // building
    drywall: c(8, 1, 108),
    drywallEdge: c(8, 1, 96),
    skirting: c(0, 0, 44),
    chrome: c(0, 0, 100),
    chromeDark: c(0, 0, 72),
    glass: c(33, 1, 104),
    glassDusk: c(40, 3, 30),
    blind: c(8, 1, 112),
    frameWhite: c(8, 1, 114),
    // cubicles
    fabric: c(36, 1, 64),
    fabricTop: c(36, 1, 72),
    laminate: c(7, 2, 92),
    laminateEdge: c(7, 2, 74),
    laminateSide: c(7, 1, 80),
    // devices
    beigePlastic: c(7, 1, 98),
    beigeShadow: c(7, 1, 82),
    screenDark: c(36, 2, 28),
    screenBlue: c(38, 4, 70),
    keyboard: c(7, 1, 86),
    keys: c(7, 1, 70),
    phone: c(0, 0, 38),
    phoneKeys: c(0, 0, 60),
    // seating
    black: c(0, 0, 24),
    blackSoft: c(0, 0, 30),
    guestFabric: c(40, 3, 42),
    // paper, boards
    paper: c(8, 0, 122),
    paperEdge: c(8, 0, 104),
    whiteboard: c(8, 0, 124),
    markerBlue: c(40, 5, 62),
    markerRed: c(1, 5, 60),
    // wood
    wood: c(4, 4, 46),
    woodTop: c(4, 4, 54),
    woodDark: c(4, 4, 36),
    // appliances
    greyMetal: c(0, 0, 72),
    greyMetalDark: c(0, 0, 58),
    offWhite: c(8, 0, 110),
    offWhiteShadow: c(8, 0, 94),
    coolerBlue: c(38, 4, 76),
    coolerBlueDeep: c(38, 4, 60),
    tap: c(36, 5, 56),
    coffeeBlack: c(0, 0, 20),
    coffee: c(3, 4, 30),
    vendingRed: c(1, 5, 58),
    vendingDark: c(1, 5, 44),
    snack: c(10, 5, 80),
    snack2: c(21, 4, 62),
    snack3: c(40, 4, 62),
    // plant
    terracotta: c(3, 5, 62),
    soil: c(4, 3, 26),
    leaf: c(21, 4, 48),
    leafLight: c(20, 4, 60),
    // signs and lights
    exitGreen: c(21, 6, 44),
    exitWhite: c(8, 0, 126),
    tube: c(8, 0, 126),
    housing: c(0, 0, 90),
    clockFace: c(8, 0, 122),
    clockRim: c(0, 0, 22),
    sweets: c(1, 6, 72),
    sweets2: c(10, 6, 80),
    bowl: c(33, 1, 110),
} as const;

/**
 * Outdoor colours for the hand-written outdoor placeholders (fence, trees, rock, flowers), from the
 * adventure style pack's triples. Kept apart from P, which is the office
 * style pack exactly.
 */
export const N = {
    bark: c(4, 3, 28),
    barkLight: c(5, 3, 36),
    oakLeaf: c(19, 4, 44),
    oakLeafDark: c(20, 4, 30),
    oakLeafLight: c(17, 4, 56),
    pine: c(21, 3, 30),
    pineDark: c(22, 3, 22),
    boulder: c(8, 0, 70),
    boulderDark: c(8, 0, 54),
    moss: c(17, 4, 46),
    fenceWood: c(6, 3, 52),
    fenceWoodDark: c(5, 4, 36),
    stem: c(19, 4, 40),
    petalRed: c(1, 5, 58),
    petalYellow: c(9, 5, 80),
    petalWhite: c(8, 1, 112),
} as const;
