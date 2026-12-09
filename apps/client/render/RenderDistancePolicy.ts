

type FogRangeOptions = {
    renderDistance: number;
    autoFogDepth: boolean;
    autoFogDepthFactor: number;
    manualFogDepth: number;
};

export function resolveFogRange(options: FogRangeOptions): { fogEnd: number; fogDepth: number } {
    const fogEnd = options.renderDistance;
    const fogDepth = options.autoFogDepth
        ? Math.max(0, fogEnd * options.autoFogDepthFactor)
        : options.manualFogDepth;
    return { fogEnd, fogDepth };
}
