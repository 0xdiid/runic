// Publish: a draft goes to review, an owner publishes it into the game's copy and the running world.

import { useState } from "react";

import { stream, type Session } from "../api.ts";
import type { Editor } from "../state/useEditor.ts";

const GAME_LEAD: Record<string, string> = {
    draft: "A draft: not in the game. Ask for a review when it is ready.",
    review: "Waiting for review. Publishing puts this version into the game; players reach a new room only through a door from a room already in it.",
    live: "In the game, with nothing changed since it was published.",
    edited: "In the game, but these edits are not. Ask for a review to publish them.",
};

export function PublishSheet({ ed, session }: { ed: Editor; session: Session }) {
    const [lines, setLines] = useState<string[]>([]);
    const [error, setError] = useState<string | null>(null);
    const [publishing, setPublishing] = useState(false);
    const state = ed.status?.state ?? ed.room?.status ?? "draft";
    const publish = async () => {
        setPublishing(true);
        setError(null);
        setLines([]);
        try {
            await stream(`/api/rooms/${ed.slug}/publish`, (l) => setLines((x) => [...x.slice(-5), l.text]));
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setPublishing(false);
        }
    };
    return (
        <div className="pub" data-testid="publish">
            <span className="h-label">Publish</span>
            <h2>{ed.room?.name ?? ed.slug}</h2>
            <p className="lead">{GAME_LEAD[state] ?? ""}</p>
            {(state === "draft" || state === "edited") && (
                <button className="btn solid" onClick={() => void ed.submit()} disabled={ed.run !== "idle"} data-testid="submit-review">
                    {ed.run === "submitting" ? "Sending…" : "Ask for a review"}
                </button>
            )}
            {state === "review" &&
                (session.owner || session.noAuth ? (
                    <button className="btn solid" onClick={() => void publish()} disabled={publishing} data-testid="publish-room">
                        {publishing ? "Publishing…" : "Publish into the game"}
                    </button>
                ) : (
                    <p className="muted">An owner publishes it.</p>
                ))}
            {lines.length > 0 && <pre className="muted" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }} data-testid="publish-log">{lines.join("\n")}</pre>}
            {error && <p style={{ color: "var(--alarm)" }} data-testid="publish-error">{error}</p>}
        </div>
    );
}
