// The editor's icons (16 px grid, 1.6 stroke).

const s = { fill: "none", stroke: "currentColor", strokeWidth: 1.6 } as const;

export const Icon = {
    mark: () => (
        <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2.5 21 7.5v9L12 21.5 3 16.5v-9z" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" opacity=".55" />
            <path d="M12 12 21 7.5M12 12v9.5M12 12 3 7.5" stroke="currentColor" strokeWidth="1.5" opacity=".55" />
            <path d="M12 12 3 7.5 12 2.5 21 7.5z" fill="var(--accent)" opacity=".9" />
        </svg>
    ),
    chevron: () => <svg viewBox="0 0 16 16" {...s}><path d="m4.5 6.5 3.5 3.5 3.5-3.5" /></svg>,
    build: () => <svg viewBox="0 0 16 16" {...s}><path d="M2.5 13.5h11M4 13.5V7l4-3.5L12 7v6.5M6.5 13.5V10h3v3.5" /></svg>,
    play: () => <svg viewBox="0 0 16 16" fill="currentColor"><path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5z" /></svg>,
    publish: () => <svg viewBox="0 0 16 16" {...s}><path d="M8 10.5V2.5M4.8 5.5 8 2.3l3.2 3.2M3 9.5v3.2c0 .5.4.8.8.8h8.4c.4 0 .8-.3.8-.8V9.5" /></svg>,
    undo: () => <svg viewBox="0 0 16 16" {...s}><path d="M5.5 9 2.5 6l3-3M2.8 6H10a3.5 3.5 0 0 1 0 7H7" /></svg>,
    redo: () => <svg viewBox="0 0 16 16" {...s}><path d="M10.5 9l3-3-3-3M13.2 6H6a3.5 3.5 0 0 0 0 7h3" /></svg>,
    check: () => <svg viewBox="0 0 16 16" {...s} strokeWidth={1.7}><path d="m3.5 8.5 3 3 6-7" /></svg>,
    cloudOff: () => <svg viewBox="0 0 16 16" {...s}><path d="M4.5 12.5h7a2.5 2.5 0 0 0 .4-5 4 4 0 0 0-7.5-1A3 3 0 0 0 4.5 12.5zM2.5 2.5l11 11" /></svg>,
    theme: () => <svg viewBox="0 0 16 16" {...s}><circle cx="8" cy="8" r="5.2" /><path d="M8 2.8v10.4A5.2 5.2 0 0 0 8 2.8z" fill="currentColor" /></svg>,
    search: () => <svg viewBox="0 0 16 16" {...s}><circle cx="7" cy="7" r="4.5" /><path d="m10.5 10.5 3 3" /></svg>,
    plus: () => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M12 5v14M5 12h14" /></svg>,
    select: () => <svg viewBox="0 0 16 16" fill="currentColor"><path d="M3.5 2.2 12.6 8l-4 .9 2.3 4.3-1.6.8-2.2-4.3-3 2.7z" /></svg>,
    floor: () => <svg viewBox="0 0 16 16" {...s}><path d="M3 10.5 8 13l5-2.5L8 8z" /><path d="M8 8V3.5l3 1.5" /></svg>,
    height: () => <svg viewBox="0 0 16 16" {...s}><path d="M1.8 12.5h12.4M2.5 12.5 6 6.5l2.2 3 1.8-2.5 3.5 5.5" /><path d="M11 2.5v3M9.6 3.9 11 2.5l1.4 1.4" /></svg>,
    wall: () => <svg viewBox="0 0 16 16" {...s}><path d="M3 13V5l5-2.5L13 5v8M3 9h10M8 2.5V13" /></svg>,
    spawn: () => <svg viewBox="0 0 16 16" {...s}><circle cx="8" cy="5" r="2" /><path d="M8 7v6M5 13h6" /></svg>,
    exit: () => <svg viewBox="0 0 16 16" {...s}><path d="M9 2.5H4v11h5M7 8h7M11.5 5.5 14 8l-2.5 2.5" /></svg>,
    turnL: () => <svg viewBox="0 0 16 16" {...s}><path d="M3 4v3.2h3.2" /><path d="M3.4 7A5 5 0 1 1 4.6 11.6" /></svg>,
    turnR: () => <svg viewBox="0 0 16 16" {...s}><path d="M13 4v3.2H9.8" /><path d="M12.6 7A5 5 0 1 0 11.4 11.6" /></svg>,
    grid: () => <svg viewBox="0 0 16 16" {...s} strokeWidth={1.4}><path d="M2.5 2.5h11v11h-11zM6.2 2.5v11M9.8 2.5v11M2.5 6.2h11M2.5 9.8h11" /></svg>,
    send: () => <svg viewBox="0 0 16 16" {...s} strokeWidth={1.9}><path d="M8 13V3.5M3.8 7.5 8 3.3l4.2 4.2" /></svg>,
    close: () => <svg viewBox="0 0 16 16" {...s}><path d="m4 4 8 8M12 4l-8 8" /></svg>,
    door: () => <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2"><path d="M9 3H4v10h5M7 8h7" /></svg>,
    objects: () => <svg viewBox="0 0 16 16" {...s}><path d="M8 1.9 13.3 4.8v6.4L8 14.1 2.7 11.2V4.8z" strokeLinejoin="round" /><path d="M2.9 4.9 8 7.8l5.1-2.9M8 7.8v6.1" strokeLinejoin="round" /></svg>,
    inspect: () => <svg viewBox="0 0 16 16" {...s}><rect x="2.5" y="2.5" width="11" height="11" rx="2" /><path d="M5.5 6h5M5.5 8.5h5M5.5 11h3" /></svg>,
    room: () => <svg viewBox="0 0 16 16" {...s}><path d="M2.5 4.5h4M9.5 4.5h4M2.5 11.5h7M12.5 11.5h1" /><circle cx="8" cy="4.5" r="1.5" /><circle cx="11" cy="11.5" r="1.5" /></svg>,
    history: () => <svg viewBox="0 0 16 16" {...s}><path d="M2.6 8a5.4 5.4 0 1 0 1.6-3.8L2.5 5.9" /><path d="M2.5 2.8v3.1h3.1M8 5v3.2l2.2 1.4" /></svg>,
    pin: () => <svg viewBox="0 0 16 16" {...s}><path d="M6 2.5h4M6.8 2.5v3.6L4.5 9h7L9.2 6.1V2.5M8 9v4.5" strokeLinejoin="round" /></svg>,
    external: () => <svg viewBox="0 0 16 16" {...s}><path d="M9.5 2.5h4v4M13.5 2.5 7.5 8.5M11.5 9.5v3.2c0 .5-.4.8-.8.8H3.3c-.4 0-.8-.3-.8-.8V5.3c0-.5.4-.8.8-.8h3.2" /></svg>,
};
