// Play: the service starts a preview world of the room (`POST /api/draft/:slug/session`) and the game client it
// serves is embedded in a frame. The frame stays alive when you go back to Build (it shrinks to the
// picture-in-picture); after each edit the service updates the preview world and reports it on the room's
// socket (`draft.runic`).

import { useCallback, useEffect, useRef, useState } from "react";

import type { Editor } from "./useEditor.ts";

export type PlayState = "off" | "starting" | "loading" | "live" | "error";

export type Play = {
  state: PlayState;
  error: string | null;
  /** the frame's src (null while off) */
  url: string | null;
  frameRef: React.RefObject<HTMLIFrameElement | null>;
  /** the last room version the preview world confirmed, and when */
  last: { rev: number; at: number } | null;
  /** the preview world is catching up with an edit */
  rebasing: boolean;
  rebuild: () => void;
  start: () => void;
  stop: () => void;
};

type Session = { slug: string; url: string; cache: string; cacheBase: string };

async function openSession(slug: string): Promise<Session> {
  const r = await fetch(`/api/draft/${slug}/session`, { method: "POST" });
  const body = (await r.json().catch(() => ({}))) as Session & {
    error?: string;
    message?: string;
  };
  if (!r.ok)
    throw new Error(
      body.error ?? body.message ?? `${r.status} ${r.statusText}`,
    );
  return body;
}

export function usePlay(ed: Editor, wanted: boolean): Play {
  const slug = ed.slug;
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const [state, setState] = useState<PlayState>("off");
  const [error, setError] = useState<string | null>(null);
  const [url, setUrl] = useState<string | null>(null);
  const [last, setLast] = useState<Play["last"]>(null);
  const [rebasing, setRebasing] = useState(false);
  const session = useRef<Session | null>(null);
  const opening = useRef(false);
  const generation = useRef(0);

  const open = useCallback(
    (rebuild = false) => {
      if (opening.current || (session.current && !rebuild)) return;
      const request = ++generation.current;
      session.current = null;
      setUrl(null);
      opening.current = true;
      setState("starting");
      setError(null);
      setLast(null);
      setRebasing(false);
      openSession(slug)
        .then((s) => {
          if (request !== generation.current) return;
          session.current = s;
          setUrl(s.url);
          setState("loading");
        })
        .catch((e: Error) => {
          if (request !== generation.current) return;
          setState("error");
          setError(e.message);
        })
        .finally(() => {
          if (request === generation.current) opening.current = false;
        });
    },
    [slug],
  );

  const start = useCallback(() => open(), [open]);
  const rebuild = useCallback(() => open(true), [open]);

  const stop = useCallback(() => {
    const hadPreview = Boolean(session.current) || opening.current;
    generation.current++;
    opening.current = false;
    if (hadPreview)
      void fetch(`/api/draft/${slug}/session`, { method: "DELETE" }).catch(
        () => {},
      );
    session.current = null;
    setLast(null);
    setRebasing(false);
    setUrl(null);
    setState("off");
  }, [slug]);

  // the frame has loaded the preview world's client
  useEffect(() => {
    const frame = frameRef.current;
    if (!url || !frame) return;
    const ready = () => setState("live");
    frame.addEventListener("load", ready);
    return () => frame.removeEventListener("load", ready);
  }, [url]);

  // Play asked for: open the session (once; Build keeps it running in the picture-in-picture)
  useEffect(() => {
    if (wanted) start();
  }, [wanted, start]);
  // another room: this session ends
  useEffect(() => () => stop(), [slug]); // eslint-disable-line react-hooks/exhaustive-deps

  // the service's reports on the preview world after every edit (ours and the room's other editors')
  useEffect(
    () =>
      ed.onDraft((m) => {
        if (!session.current || m.slug !== slug) return;
        setRebasing(m.state === "updating");
        setError(
          m.state === "error" || m.state === "rebuild"
            ? (m.message ?? "Preview update failed")
            : null,
        );
        if (m.state === "live") setLast({ rev: m.version, at: Date.now() });
      }),
    [ed, slug],
  );

  return { state, error, url, frameRef, last, rebasing, rebuild, start, stop };
}
