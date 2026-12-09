import { useEffect, useMemo, useRef, useState } from "react";
import { UI_TEXT_MAX_CHARS } from "@runic/protocol/wire";

import { FONT_PLAIN_12 } from "../../common/gamemode/ClientIds";
import { sendChat } from "../../network/ServerConnection";
import type { CacheSystem } from "../../rs/cache/CacheSystem";
import { chatHistory } from "../../rs/cs2/ChatHistory";
import { BitmapFont } from "../../rs/font/BitmapFont";
import { drawChatLine, fallbackChatLines, needsFallbackChat, type fallbackChatBounds } from "./FallbackChat";

/** One line in the game's font, or as plain text when its cache has none. */
function ChatLine({ font, text, width, wrap=true }: { font: BitmapFont | undefined; text: string; width:number; wrap?:boolean }): JSX.Element {
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        if (font && canvas.current) drawChatLine(canvas.current, font, text, width, wrap);
    }, [font, text, width, wrap]);
    if (!font) return <div>{text}</div>;
    return <canvas className="fallback-chat-line" ref={canvas} role="img" aria-label={text} />;
}

/** Game messages and a chat input for a game with no gameframe chatbox, in the game's FONT_PLAIN_12. */
export function FallbackChatBox({ visible, cache, bounds }: { visible: boolean; cache: CacheSystem | undefined; bounds:ReturnType<typeof fallbackChatBounds> }): JSX.Element | null {
    const [lines, setLines] = useState(fallbackChatLines);
    const [draft, setDraft] = useState("");
    const log = useRef<HTMLDivElement>(null);
    const font = useMemo(() => (cache ? BitmapFont.tryLoad(cache, FONT_PLAIN_12) : undefined), [cache]);

    useEffect(() => chatHistory.subscribe(() => setLines(fallbackChatLines())), []);
    useEffect(() => {
        log.current?.scrollTo({ top: log.current.scrollHeight });
    }, [lines, bounds.width]);

    if (!visible || !needsFallbackChat() || bounds.width<32) return null;
    return (
        <div className="fallback-chat content-text" style={bounds}>
            <div className="fallback-chat-log" ref={log}>
                {lines.map((line, i) => (
                    <ChatLine key={i} font={font} text={line} width={bounds.width-12} />
                ))}
            </div>
            <form
                className={font ? "fallback-chat-input bitmap" : "fallback-chat-input"}
                onSubmit={(e) => {
                    e.preventDefault();
                    sendChat(draft);
                    setDraft("");
                }}
            >
                <input
                    aria-label="Chat"
                    placeholder={font ? undefined : "Type to chat"}
                    value={draft}
                    maxLength={UI_TEXT_MAX_CHARS}
                    onChange={(e) => setDraft(e.target.value)}
                />
                {/* The typed line, drawn over the input's hidden text with the game's cursor. */}
                {font && <ChatLine font={font} text={`${draft}*`} width={bounds.width-20} wrap={false} />}
            </form>
        </div>
    );
}
