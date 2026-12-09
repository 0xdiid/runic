// @test-environment: unit
import assert from 'node:assert/strict';
import { MenuTargetType } from '../rs/MenuEntry';
import { worldEntriesToSimple } from '../ui/menu/MenuBridge';
import { chooseDefaultMenuEntry } from '../ui/menu/MenuEngine';
import { MenuOpcode, MenuState } from '../ui/menu/MenuState';

// An authored verb must reach its numbered op even when its text matches a client command.
for (const option of ['Inspect', 'Examine', 'Use', 'Cast', 'Cancel']) {
  const state = new MenuState();
  const rows = worldEntriesToSimple([
    { option:'Walk here', targetType:MenuTargetType.LOC, targetId:0, targetName:'', targetLevel:-1 },
    { option, targetType:MenuTargetType.LOC, targetId:400, targetName:'Arrival ledger', targetLevel:-1, actionIndex:0, mapX:16, mapY:29 },
    { option:'Examine', targetType:MenuTargetType.LOC, targetId:400, targetName:'Arrival ledger', targetLevel:-1, mapX:16, mapY:29 },
  ], {menuState:state});
  const primary=chooseDefaultMenuEntry(rows)!;
  assert.equal(primary.actionIndex,0,option+' should be the primary authored op');
  assert.equal(state.opcodes[primary.menuStateIndex!],MenuOpcode.GameObjectFirstOption,option+' should dispatch loc op 1');
  const examine=rows.find(r=>r.option==='Examine' && r.actionIndex===undefined)!;
  assert.equal(state.opcodes[examine.menuStateIndex!],MenuOpcode.ExamineObject,'built-in examine remains local');
}
console.log('Authored world verbs retain their operation slots, including Inspect');
