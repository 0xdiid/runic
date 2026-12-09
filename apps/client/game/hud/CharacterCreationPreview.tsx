import type { GameConfig } from '../../config/gameConfig';

type Portraits = NonNullable<GameConfig['client']['adventureHud']>['creatorPortraits'];
/** Game assets are served under /game/ (tooling/vite-plugins.mjs); the pack names them relative to the game. */
export function gameAssetUrl(src: string): string {
    return /^(\/|https?:)/.test(src) ? src : `/game/${src}`;
}

/** The game declares its portrait atlas; the server selects a cell. */
export function CharacterCreationPreview({ portraits, index }: { portraits?: Portraits; index: number }) {
    if (!portraits || !Number.isSafeInteger(portraits.columns) || !Number.isSafeInteger(portraits.rows)
        || portraits.columns < 1 || portraits.rows < 1) return null;
    const safeIndex = Number.isSafeInteger(index) && index >= 0 && index < portraits.columns * portraits.rows ? index : 0;
    const size = 192;
    return <figure className="character-creation-preview">
        <div role="img" aria-label="Your chosen character" style={{
            width: size, height: size,
            backgroundImage: `url("${gameAssetUrl(portraits.src)}")`,
            backgroundSize: `${portraits.columns * size}px ${portraits.rows * size}px`,
            backgroundPosition: `${-(safeIndex % portraits.columns) * size}px ${-Math.floor(safeIndex / portraits.columns) * size}px`,
        }} />
    </figure>;
}
