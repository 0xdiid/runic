import {WorldMarkerCanvas} from './markers/WorldMarkerCanvas';
import { getExperiencePreferences } from "./preferences/ExperiencePreferences";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { RenderStatsOverlay } from "../components/RenderStatsOverlay";
import { OsrsLoadingBar } from "../components/OsrsLoadingBar";
import { subscribeChatMessages } from "../network/ServerConnection";
import { DownloadProgress } from "../rs/cache/CacheFiles";
import { Canvas } from "../ui/Canvas";
import { formatBytes } from "../common/utils/BytesUtil";
import { isIos, isMobileMode } from "../common/utils/DeviceUtil";
import { DebugControls } from "./DebugControls";
import "./GameContainer.css";
import { GameRenderer } from "./GameRenderer";
import type { Renderer } from "./render/Renderer";
import { OsrsClient } from "./OsrsClient";
import { FallbackChatBox } from "./chat/FallbackChatBox";
import { fallbackChatBounds } from "./chat/FallbackChat";
import { uiBridge } from "../ui/UiBridge";
import { gameConfig } from "../config/gameConfig";
import { AdventureHud } from "./hud/AdventureHud";

interface OsrsContainerProps {
    osrsClient: OsrsClient;
}

type WidgetActionBridgeEvent = {
    widget?: unknown;

    option?: string;

    target?: string;

    cursorX?: number;

    cursorY?: number;

    slot?: number;

    itemId?: number;

    opIndex?: number;

    opSubIndex?: number;
};

type WidgetLookupInput = {
    groupId?: number;

    childIndex?: number;

    itemId?: number;
};

type CanvasUiBridgeState = {
    mouseX?: number;

    mouseY?: number;

    onWidgetAction?: (event: WidgetActionBridgeEvent) => void;

    onWidgetExamine?: (widget: WidgetLookupInput | undefined) => void;
};

function resolvePointerCoordinate(
    explicitValue: number | undefined,

    fallbackValue: number | undefined,
): number {
    if (typeof explicitValue === "number" && !Number.isNaN(explicitValue)) {
        return explicitValue;
    }

    if (typeof fallbackValue === "number" && !Number.isNaN(fallbackValue)) {
        return fallbackValue;
    }

    return -1;
}

export function GameContainer({ osrsClient }: OsrsContainerProps): JSX.Element {
    const [experience] = useState(getExperiencePreferences);
    // Chat visibility follows login transitions even when the rounded FPS stays
    // constant and no unrelated React state happens to trigger another render.
    const onLoginScreen = useSyncExternalStore(
        useCallback((notify) => osrsClient.stateMachine.subscribe(notify), [osrsClient]),
        () => osrsClient.isOnLoginScreen(),
    );
    const modern = experience.mode === "modern";
    const debugTools = new URLSearchParams(window.location.search).has("debug");
    const Shell = osrsClient.modules.Shell;
    const [renderer, setRenderer] = useState<Renderer>(osrsClient.presenter.view!);

    const [downloadProgress, setDownloadProgress] = useState<DownloadProgress>();

    const [hideUi, setHideUi] = useState(false);

    const [fps, setFps] = useState(0);
    const [chatBounds,setChatBounds] = useState({left:8,bottom:8,width:0,maxHeight:0});
    const chatHost = useRef<HTMLDivElement>(null);

    const [, forceStatsOverlayRefresh] = useState(0);

    const [fishingStatus, setFishingStatus] = useState<{ label: string; detail: string } | null>(
        null,
    );

    const fishingStatusTimer = useRef<number | undefined>(undefined);

    const requestRef = useRef<number | undefined>(undefined);

    const widgetManagerReady = osrsClient.widgetManager != null;

    const fpsUiLastMs = useRef(0);

    const animate = useCallback(
        (_time: DOMHighResTimeStamp) => {
            const now = performance.now();
            // Canvas menus must remain visible and clickable above the DOM chat.
            // Keep the chat mounted so opening a menu preserves its draft/scroll.
            if (chatHost.current) {
                const visibility = osrsClient.menuOpen ? "hidden" : "";
                if (chatHost.current.style.visibility !== visibility) {
                    chatHost.current.style.visibility = visibility;
                }
            }
            // Cap React FPS UI updates (~4Hz). Per-RAF setState was thrashing the tree.
            if (now - fpsUiLastMs.current >= 250) {
                fpsUiLastMs.current = now;
                setFps(Math.round(renderer.stats.frameTimeFps));
                const next=fallbackChatBounds(renderer.getSceneViewportWidgetRect(),renderer.canvas,
                    {width:renderer.canvas.clientWidth,height:renderer.canvas.clientHeight});
                setChatBounds(previous=>previous.left===next.left&&previous.bottom===next.bottom&&
                    previous.width===next.width&&previous.maxHeight===next.maxHeight?previous:next);
                if (!hideUi && osrsClient.hoverOverlayEnabled) {
                    forceStatsOverlayRefresh(renderer.stats.frameCount | 0);
                }
            }

            requestRef.current = requestAnimationFrame(animate);
        },
        [hideUi, osrsClient, renderer],
    );

    useEffect(() => {
        osrsClient.presenter.setUiHidden(hideUi);
    }, [osrsClient, renderer, hideUi]);

    useEffect(() => {
        requestRef.current = requestAnimationFrame(animate);

        return () => cancelAnimationFrame(requestRef.current!);
    }, [animate]);

    useEffect(() => {
        const frameId = requestAnimationFrame(() => {
            if (!widgetManagerReady || !renderer.canvas.isConnected) {
                return;
            }

            renderer.forceResize();

            osrsClient.updateWidgets();
        });

        return () => cancelAnimationFrame(frameId);
    }, [renderer, osrsClient, widgetManagerReady]);

    // Optional: hook to handle widget context-menu actions dispatched from the GL UI

    useEffect(() => {
        try {
            if (!renderer?.canvas) return;

            const uiState = uiBridge as CanvasUiBridgeState;

            uiState.onWidgetAction = (event: WidgetActionBridgeEvent) => {
                const cursorX = resolvePointerCoordinate(event.cursorX, uiState.mouseX);

                const cursorY = resolvePointerCoordinate(event.cursorY, uiState.mouseY);

                osrsClient.handleWidgetAction({
                    ...event,

                    cursorX,

                    cursorY,
                });
            };

            uiState.onWidgetExamine = (widget: WidgetLookupInput | undefined) => {
                osrsClient.examineWidgetItem(widget);
            };

        } catch {}
    }, [renderer, osrsClient]);

    const updateFishingStatus = useCallback((detail?: string) => {
        if (fishingStatusTimer.current) {
            window.clearTimeout(fishingStatusTimer.current);

            fishingStatusTimer.current = undefined;
        }

        if (!detail) {
            setFishingStatus(null);

            return;
        }

        setFishingStatus({ label: "Fishing", detail });

        fishingStatusTimer.current = window.setTimeout(() => {
            setFishingStatus(null);

            fishingStatusTimer.current = undefined;
        }, 4000);
    }, []);

    useEffect(() => {
        const unsubscribe = subscribeChatMessages((msg) => {
            if (!msg || msg.messageType !== "game" || typeof msg.text !== "string") {
                return;
            }

            const normalized = msg.text.trim().toLowerCase();

            const startTriggers = [
                "attempt to catch",

                "catch some",

                "fail to catch anything",

                "haul in",
            ];

            const stopTriggers = [
                "stop fishing",

                "run out of bait",

                "run out of feathers",

                "run out of karambwanji",

                "too full to hold any more fish",

                "you don't have any",
            ];

            if (startTriggers.some((phrase) => normalized.includes(phrase))) {
                updateFishingStatus(msg.text);

                return;
            }

            if (normalized.includes("minnow") && normalized.includes("catch")) {
                updateFishingStatus(msg.text);

                return;
            }

            if (stopTriggers.some((phrase) => normalized.includes(phrase))) {
                updateFishingStatus(undefined);
            }
        });

        return () => {
            unsubscribe();

            if (fishingStatusTimer.current) {
                window.clearTimeout(fishingStatusTimer.current);

                fishingStatusTimer.current = undefined;
            }
        };
    }, [updateFishingStatus]);

    let loadingBarOverlay: JSX.Element | undefined = undefined;

    if (downloadProgress) {
        const formattedCacheSize = formatBytes(downloadProgress.total);

        const progress = ((downloadProgress.current / downloadProgress.total) * 100) | 0;

        loadingBarOverlay = (
            <div className="overlay-container max-height">
                <OsrsLoadingBar
                    text={`Downloading cache (${formattedCacheSize})`}
                    progress={progress}
                />
            </div>
        );
    }

    const session = (
        <div className="game-session">
        <div className={`max-height game-container-root ${modern && experience.layout === "fixed" ? "modern-fixed" : ""} ${modern && experience.smoothPixels ? "modern-smooth" : ""}`}>
            <div
                className={[
                    "game-viewport",
                    isMobileMode ? "game-viewport-mobile" : "",
                    isMobileMode && isIos ? "game-viewport-apple" : "",
                ]
                    .filter(Boolean)
                    .join(" ")}
            >
                <div className="game-canvas-shell">
                    <div className="game-canvas-stage">
                        {loadingBarOverlay}

                        <div className="hud right-top">
                            {debugTools && <div className="fps-counter content-text">{fps}</div>}

                            {!hideUi && (
                                <>
                                    {debugTools && <div className="fps-counter content-text">
                                        {osrsClient.debugText}
                                    </div>}

                                    {fishingStatus && (
                                        <div className="skill-status content-text">
                                            <div className="label">Fishing</div>

                                            <div className="detail">{fishingStatus.detail}</div>
                                        </div>
                                    )}
                                </>
                            )}
                        </div>

                        {/* CSS-based OSRS menu removed in favor of GL overlay */}

                        {!hideUi && osrsClient.customLabelScreens.length > 0 && (
                            <>
                                {osrsClient.customLabelScreens.map((lbl, i) => (
                                    <div
                                        key={`custom-label-${i}`}
                                        className="tile-label content-text"
                                        style={{
                                            position: "absolute",

                                            left: lbl.x,

                                            top: lbl.y - 16,

                                            pointerEvents: "none",
                                        }}
                                    >
                                        {lbl.text}
                                    </div>
                                ))}
                            </>
                        )}

                        <Canvas renderer={renderer} />
                        {!hideUi && <WorldMarkerCanvas client={osrsClient} renderer={renderer}/>}
                        {!hideUi && !onLoginScreen && gameConfig.client.adventureHud && !Shell && <AdventureHud client={osrsClient} />}
                        <div ref={chatHost}>
                            <FallbackChatBox visible={!hideUi && !onLoginScreen && !gameConfig.client.adventureHud && !Shell} cache={osrsClient.cacheSystem} bounds={chatBounds} />
                        </div>
                    </div>
                </div>

                {!hideUi && (
                    <span>
                        {/* Bottom-left performance/optimization overlay (F3 toggles) */}

                        {debugTools && (osrsClient.hoverOverlayEnabled || isMobileMode) && (
                            <>
                                <RenderStatsOverlay
                                    renderer={renderer}
                                    cacheInfo={osrsClient.loadedCache?.info}
                                    showDetails={osrsClient.hoverOverlayEnabled}
                                />
                            </>
                        )}
                        {/* OSRS tabs moved into WebGL devoverlay */}
                    </span>
                )}

            </div>

            {/* Debug controls sidebar (Leva) - top-left corner */}

            {/* 3D renderer tools; another presenter's view has none. */}
            {renderer instanceof GameRenderer && (
                <DebugControls
                    renderer={renderer}
                    hideUi={hideUi || !debugTools}
                    setRenderer={setRenderer}
                    setHideUi={setHideUi}
                    setDownloadProgress={setDownloadProgress}
                />
            )}
        </div>
        </div>
    );
    // A game's own interface (its client module's Shell) wraps the unchanged session.
    return Shell ? <Shell client={osrsClient} active={!onLoginScreen && !hideUi}>{session}</Shell> : session;
}
