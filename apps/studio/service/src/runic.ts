// Play and "Try in game": preview worlds started, updated and stopped by the game's preview tool.
import { HttpError, type Line } from '../../src/api-types.ts';
import type { PreviewRequest, PreviewTool } from './game.ts';

export type Previews = ReturnType<typeof runicPreviews>;

export function runicPreviews(tool: PreviewTool | null) {
 const need = (): PreviewTool => {
  if (!tool) throw new HttpError(404, 'The game declares no preview tool (game.json studio.preview)');
  return tool;
 };
 return {
  async start(request: PreviewRequest, line: (line: Line) => void) {
   try { return await need().startPreview(request, line); }
   catch (error) { if (error && typeof error === 'object' && 'code' in error && error.code === 'PREVIEW_CANCELLED') throw new HttpError(409, 'Preview request cancelled'); throw error; }
  },
  async stop(room?: string) { return tool ? tool.stopPreview(room) : false; },
  update(request: { room: string; roomsDir: string }, current: () => boolean) { return need().updatePreview(request, () => {}, current); },
 };
}
