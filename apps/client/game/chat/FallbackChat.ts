import { getClientLayout } from "../../common/gamemode/ClientLayout";
import type { BitmapFont } from "../../rs/font/BitmapFont";
import { chatHistory, type ChatMessage } from "../../rs/cs2/ChatHistory";

const MAX_LINES = 50;
const tags = /<[^>]*>/g;

/** A game whose layout names no chatbox (no gameframe) gets the plain chat; OSRS draws its own. */
export function needsFallbackChat(): boolean {
    return getClientLayout().chatInput.group < 0;
}

/** One chat line as text: the sender, then the message, without markup tags. */
export function chatLine(msg: Pick<ChatMessage, "from" | "text">): string {
    const text = msg.text.replace(tags, "");
    return msg.from ? `${msg.from.replace(tags, "")}: ${text}` : text;
}

/** The chat history's latest lines, newest last. */
export function fallbackChatLines(): string[] {
    return chatHistory.all().slice(-MAX_LINES).map(chatLine);
}

export function fallbackChatBounds(
    viewport: {x:number;y:number;width:number;height:number},
    buffer: {width:number;height:number}, css: {width:number;height:number},
): {left:number;bottom:number;width:number;maxHeight:number} {
    const sx=css.width/Math.max(1,buffer.width),sy=css.height/Math.max(1,buffer.height);
    return {left:viewport.x*sx+8,bottom:Math.max(0,css.height-(viewport.y+viewport.height)*sy)+8,
        width:Math.max(0,Math.min(480,viewport.width*sx-16)),maxHeight:Math.max(0,viewport.height*sy*.4)};
}

/** Wrap words, splitting an overlong name/token rather than losing its ending. */
export function wrapChatText(text:string, width:number, measure:(text:string)=>number):string[] {
    const lines:string[]=[];
    for(const paragraph of text.split('\n')){
        let line='';
        for(const word of paragraph.split(/\s+/)){
            const candidate=line?line+' '+word:word;
            if(measure(candidate)<=width){line=candidate;continue;}
            if(line){lines.push(line);line='';}
            for(const char of word){
                if(line&&measure(line+char)>width){lines.push(line);line='';}
                line+=char;
            }
        }
        lines.push(line);
    }
    return lines;
}

/** Draw chat in the game's font, wrapping the log and retaining the input cursor. */
export function drawChatLine(canvas: HTMLCanvasElement, font: BitmapFont, text: string, maxWidth?:number, wrap=true): void {
    const width=maxWidth===undefined?font.measure(text)+1:Math.max(1,Math.floor(maxWidth));
    let lines=wrap?wrapChatText(text,width-1,t=>font.measure(t)):[text];
    if(!wrap)while(lines[0].length>1&&font.measure(lines[0])>=width)lines[0]=lines[0].slice(1);
    canvas.width = Math.min(width,Math.max(...lines.map(t=>font.measure(t)))+1);
    const lineHeight=font.ascent+font.maxDescent+1;
    canvas.height = lineHeight*lines.length;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    lines.forEach((line,i)=>{
        font.draw(ctx, line, 1, font.ascent+lineHeight*i+1, "#000");
        font.draw(ctx, line, 0, font.ascent+lineHeight*i, "#fff");
    });
}
