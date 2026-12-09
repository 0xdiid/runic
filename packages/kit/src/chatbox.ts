/** OSRS chatbox lines hold about 48 characters. */
export const CHATBOX_LINE_CHARS = 48;

/** Split prose greedily on spaces into lines of at most `width` characters; a newline starts a new line and a word
 *  longer than the width stays whole on its own line. */
export function wrapLines(text: string, width = CHATBOX_LINE_CHARS): string[] {
    const lines: string[] = [];
    for (const paragraph of text.split("\n")) {
        let line = "";
        for (const word of paragraph.split(/\s+/).filter(Boolean)) {
            if (line && line.length + 1 + word.length > width) {
                lines.push(line);
                line = word;
            } else {
                line = line ? `${line} ${word}` : word;
            }
        }
        if (line) lines.push(line);
    }
    return lines;
}
