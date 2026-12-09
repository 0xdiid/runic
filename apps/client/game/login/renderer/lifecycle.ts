import type { LoginRendererHost } from "./host";

export function dispose(host: LoginRendererHost): void {

        host.logoSprite = undefined;
        host.logoImage = undefined;
        host.logoImageLoaded = false;
        host.titleboxSprite = undefined;
        host.titlebuttonSprite = undefined;
        host.titlebuttonLargeSprite = undefined;
        host.playNowTextSprite = undefined;
        host.runesSprites = undefined;
        host.titleMuteSprites = undefined;
        host.optionsRadioSprite0 = undefined;
        host.optionsRadioSprite2 = undefined;
        host.optionsRadioSprite4 = undefined;
        host.optionsRadioSprite6 = undefined;
        host.worldSelectLeftSprite = undefined;
        host.worldSelectRightSprite = undefined;
        host.worldSelectButtonSprite = undefined;

        host.fontBold12 = undefined;
        host.fontPlain11 = undefined;
        host.fontPlain12 = undefined;

        if (host.titleBackgroundImage) {
            host.titleBackgroundImage.close();
            host.titleBackgroundImage = undefined;
        }

        if (host.loginScreenRunesAnimation) {
            host.loginScreenRunesAnimation.destroy();
            host.loginScreenRunesAnimation = undefined;
        }

        host.canvas = undefined;
        host.ctx = undefined;
    
}

export function resetAnimationState(host: LoginRendererHost): void {

        host.cycle = 0;
        host.lastTickTime = 0;
        host.caretBlinkMs = 0;
        if (host.loginScreenRunesAnimation) {
            host.loginScreenRunesAnimation.reset();
        }
    
}
