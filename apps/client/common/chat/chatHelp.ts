import { clientData } from "../gamemode/ClientIds";
import type { HelpTopic } from "../../game/modules/ClientModule";

/**
 * `::help`, MOO style: an index of topics, then `::help [topic]`. Answered on this page (like `::psx`),
 * since the server's `::` commands are declared per game pack. The game's own topics (ClientGameData
 * `helpTopics`) come first; these cover what the core answers for every game.
 */
const TOPICS: Readonly<Record<string, HelpTopic>> = {
    ...clientData.helpTopics,
    effects: {
        summary: "coloured and moving text",
        lines: [
            "Start a message with a colour, an effect, or both (colour first): rainbow:wave:hello everyone",
            "Colours: yellow: red: green: cyan: purple: white:",
            "Flashing: flash1: flash2: flash3:   Glowing: glow1: glow2: glow3:   rainbow:",
            "Moving: wave: wave2: shake: scroll: slide:",
            "Effects work with /me too: glow1:/me shimmers",
        ],
    },
    commands: {
        summary: "every command",
        lines: [
            "::help [topic]   this help",
            "/me [action]   act something out",
            "::psx off · ::psx tasteful · ::psx full   the pixelated look",
            "::fx [on|off|lush]   renderer effects (bloom, glow, water)",
            "::fx quality auto · low · medium · high · off   how much (auto adapts to your device) · ::fx hdr on · off   brighter highlights",
            "Some worlds add their own :: commands for staff.",
        ],
    },
};

export function chatHelp(args: string): string[] {
    const topic = args.trim().toLowerCase().replace(/^::|^\//, "");
    const entry = TOPICS[topic];
    if (entry) return [`Help: ${topic} (${entry.summary})`, ...entry.lines];
    const index = Object.entries(TOPICS).map(([name, t]) => `  ::help ${name}   ${t.summary}`);
    const lead = topic ? `No help on "${topic}". Topics:` : "Type ::help [topic] for more:";
    return [lead, ...index];
}

/** Every line ::help can print, so a chat view can tell help apart from game text that happens to say "red:". */
const HELP_LINES = new Set([
    ...Object.values(TOPICS).flatMap((t) => t.lines),
    ...Object.entries(TOPICS).map(([name, t]) => `Help: ${name} (${t.summary})`),
    ...chatHelp(""),
]);

export function isHelpLine(text: string): boolean {
    return HELP_LINES.has(text) || /^No help on ".*"\. Topics:$/.test(text);
}

/**
 * A help line split into text and commands, for chat views that make them buttons: "run" is a whole
 * command (::help talk, ::psx off), "start" begins a line for the player to finish (/me, red:, wave:).
 */
export type HelpPart = string | { kind: "run" | "start"; text: string };

// Only real topic names follow ::help, so "Type ::help to see…" makes a button of ::help alone.
const COMMAND = new RegExp(String.raw`(::help(?: (?:${Object.keys(TOPICS).join("|")})\b)?|::psx(?: (?:off|tasteful|full))?|/me\b|\b(?:yellow|red|green|cyan|purple|white|flash[123]|glow[123]|rainbow|wave2?|shake|scroll|slide):)`);

export function helpParts(text: string): HelpPart[] {
    return text
        .split(COMMAND)
        .filter(Boolean)
        .map((p) => (p.match(COMMAND)?.[0] === p ? { kind: p.startsWith("::") ? "run" : "start", text: p } : p));
}

/** `/me waves` goes out as `*waves*`: an emote in chat views that know it, and readable in any other. */
export function emoteText(text: string): string | undefined {
    const me = /^\/me(?:\s+(.*))?$/i.exec(text.trim());
    if (!me) return undefined;
    const action = (me[1] ?? "").trim();
    return action ? `*${action}*` : "";
}
