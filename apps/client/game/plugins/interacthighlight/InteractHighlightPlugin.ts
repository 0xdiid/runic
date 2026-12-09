import type {
    InteractHighlightPluginConfig,
    InteractHighlightPluginPersistence,
} from "./types";

const DEFAULT_CONFIG: InteractHighlightPluginConfig = Object.freeze({
    enabled: true,
    showHover: true,
    showInteract: true,
    hoverColor: 0x00ffff,
    interactColor: 0xff0000,
});

function sanitizeColor(value: unknown, fallback: number): number {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return fallback & 0xffffff;
    return (Math.floor(numeric) & 0xffffff) >>> 0;
}

export class InteractHighlightPlugin {
    private readonly persistence?: InteractHighlightPluginPersistence;

    private config: InteractHighlightPluginConfig;

    constructor(persistence?: InteractHighlightPluginPersistence) {
        this.persistence = persistence;
        const loaded = persistence?.load();
        this.config = this.sanitizeConfig(loaded);
    }

    getConfig(): InteractHighlightPluginConfig {
        return this.config;
    }

    setConfig(nextConfig: Partial<InteractHighlightPluginConfig>): void {
        this.config = this.sanitizeConfig({
            ...this.config,
            ...nextConfig,
        });
        this.persistence?.save(this.config);
    }

    private sanitizeConfig(
        input: Partial<InteractHighlightPluginConfig> | undefined,
    ): InteractHighlightPluginConfig {
        const src = input ? input : {};
        return {
            enabled: src.enabled !== false,
            showHover: src.showHover !== false,
            showInteract: src.showInteract !== false,
            hoverColor: sanitizeColor(src.hoverColor, DEFAULT_CONFIG.hoverColor),
            interactColor: sanitizeColor(src.interactColor, DEFAULT_CONFIG.interactColor),
        };
    }
}
