import assert from 'node:assert/strict';
import {test} from 'node:test';
import {runicPreviews} from '../src/runic.ts';
import {HttpError} from '../../src/api-types.ts';
import type {PreviewTool} from '../src/game.ts';

test('Runic adapter reports intentional cancellation as a conflict and scopes room stops',async()=>{
 const stopped:Array<string|undefined>=[];
 const tool:PreviewTool={
  async startPreview(){const e=Object.assign(new Error('cancelled'),{code:'PREVIEW_CANCELLED'});throw e;},
  async stopPreview(room){stopped.push(room);return true;},
  async updatePreview(){return {kind:'superseded'};},
 };
 const previews=runicPreviews(tool);
 await assert.rejects(previews.start({room:'office'},()=>{}),e=>e instanceof HttpError&&e.status===409);
 assert.equal(await previews.stop('office'),true);
 assert.equal(await previews.stop(),true);
 assert.deepEqual(stopped,['office',undefined]);
});
