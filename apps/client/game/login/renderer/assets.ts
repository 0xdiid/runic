import { CacheIndex } from "../../../rs/cache/CacheIndex";
import { CacheSystem } from "../../../rs/cache/CacheSystem";
import { IndexType } from "@runic/cache/IndexType";
import { BitmapFont } from "../../../rs/font/BitmapFont";
import { SpriteLoader } from "../../../rs/sprite/SpriteLoader";
import { LoginScreenAnimation } from "../LoginScreenAnimation";
import { FONT_BOLD_12, FONT_PLAIN_11, FONT_PLAIN_12, clientData } from "../../../common/gamemode/ClientIds";
import type { TitleSprite } from "../../modules/ClientModule";
import type { LoginRendererHost } from "./host";

function loadSprite(spriteIndex: CacheIndex, role: TitleSprite) {

        try {
            const name = clientData.login?.titleSprites?.[role];
            if (!name) return undefined;
            const archiveId = spriteIndex.getArchiveId(name);
            if (archiveId === -1) return undefined;
            return SpriteLoader.loadIntoIndexedSprite(spriteIndex, archiveId);
        } catch {
            return undefined;
        }
    
}

function loadSprites(spriteIndex: CacheIndex, role: TitleSprite) {

        try {
            const name = clientData.login?.titleSprites?.[role];
            if (!name) return undefined;
            const archiveId = spriteIndex.getArchiveId(name);
            if (archiveId === -1) return undefined;
            return SpriteLoader.loadIntoIndexedSprites(spriteIndex, archiveId);
        } catch {
            return undefined;
        }
    
}

export function loadLogoImage(host: LoginRendererHost): Promise<boolean> {

        if (host.logoImage && host.logoImageLoaded) {
            return Promise.resolve(true);
        }
        const src = clientData.login?.logo;
        if (!src) return Promise.resolve(false);

        return new Promise((resolve) => {
            host.logoImage = new Image();
            host.logoImage.onload = () => {
                host.logoImageLoaded = true;
                console.log("[LoginRenderer] Logo image loaded from PNG");
                resolve(true);
            };
            host.logoImage.onerror = () => {
                console.warn("[LoginRenderer] Failed to load logo image from PNG");
                host.logoImage = undefined;
                host.logoImageLoaded = false;
                resolve(false);
            };
            host.logoImage.src = src;
        });
    
}

export async function loadTitleBackground(host: LoginRendererHost): Promise<boolean> {

        const src = clientData.login?.background;
        if (!src) return false;
        try {
            const response = await fetch(src);
            if (response.ok) {
                const blob = await response.blob();
                // Chromium does not decode SVG blobs directly in createImageBitmap.
                // Authored games can supply vector title art, just as they can logos.
                let imageBitmap: ImageBitmap;
                if (blob.type.split(";")[0] === "image/svg+xml") {
                    const url = URL.createObjectURL(blob);
                    try {
                        const image = new Image();
                        image.src = url;
                        await image.decode();
                        imageBitmap = await createImageBitmap(image);
                    } finally {
                        URL.revokeObjectURL(url);
                    }
                } else {
                    imageBitmap = await createImageBitmap(blob);
                }
                host.titleBackgroundImage = imageBitmap;
                console.log("[LoginRenderer] Title background loaded");
                return true;
            }
        } catch (e) {
            console.warn("[LoginRenderer] Title background load failed:", e);
        }
        return false;
    
}

export function loadTitleSprites(host: LoginRendererHost, cache: CacheSystem) {

        try {
            // Note: Logo PNG image is loaded separately via loadLogoImage()
            // This avoids async race conditions during phased loading

            const spriteIndex = cache.getIndex(IndexType.DAT2.sprites);

            host.logoSprite = loadSprite(spriteIndex, "logo");
            host.titleboxSprite = loadSprite(spriteIndex, "titlebox");
            host.titlebuttonSprite = loadSprite(spriteIndex, "titlebutton");
            host.titlebuttonLargeSprite = loadSprite(spriteIndex, "titlebuttonLarge");
            host.playNowTextSprite = loadSprite(spriteIndex, "playNowText");
            host.runesSprites = loadSprites(spriteIndex, "runes");
            host.titleMuteSprites = loadSprites(spriteIndex, "titleMute");

            const radioSprites = loadSprites(spriteIndex, "radioButtons");
            if (radioSprites) {
                host.optionsRadioSprite0 = radioSprites[0];
                host.optionsRadioSprite2 = radioSprites[2];
                host.optionsRadioSprite4 = radioSprites[4];
                host.optionsRadioSprite6 = radioSprites[6];
            }

            host.worldSelectLeftSprite = loadSprite(spriteIndex, "leftArrow");
            host.worldSelectRightSprite = loadSprite(spriteIndex, "rightArrow");
            host.worldSelectButtonSprite = loadSprite(spriteIndex, "worldButton");
            host.worldSelectBackSprites = loadSprites(spriteIndex, "worldBack");
            host.worldSelectFlagSprites = loadSprites(spriteIndex, "worldFlags");
            host.worldSelectStarSprites = loadSprites(spriteIndex, "worldStars");
            host.worldSelectArrowSprites = loadSprites(spriteIndex, "worldArrows");

            if (host.runesSprites) {
                host.loginScreenRunesAnimation = new LoginScreenAnimation(host.runesSprites);
            }

            return true;
        } catch (e) {
            console.warn("[LoginRenderer] Failed to load title sprites:", e);
            return false;
        }
    
}

export function loadFonts(host: LoginRendererHost, cache: CacheSystem) {

        try {
            host.fontBold12 = BitmapFont.tryLoad(cache, FONT_BOLD_12);
            host.fontPlain11 = BitmapFont.tryLoad(cache, FONT_PLAIN_11);
            host.fontPlain12 = BitmapFont.tryLoad(cache, FONT_PLAIN_12);
            return !!(host.fontBold12 && host.fontPlain11 && host.fontPlain12);
        } catch (e) {
            console.warn("[LoginRenderer] Failed to load fonts:", e);
            return false;
        }
    
}
