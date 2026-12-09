import { createKit, type Kit } from '@runic/kit';
import { getRunicRoot, ResourceNode } from '../../../packages/runic/src';
export { createKit };
export function register({registry,host}: Kit) {
  const root=getRunicRoot(registry,host);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{
    kind: 'fixture.resource', locIds: [9701], skill: 8, interval: 3,
    reward: { exchange: { give: [{ item: 995, quantity: 1 }] } },
  }} />);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{
    kind: 'fixture.plant', locIds: [9702], skill: 8, interval: 1, mode: 'single',
    respawnTicks: 8, depletedLocId: 9703,
    reward: { exchange: { give: [{ item: 995, quantity: 1 }] } },
  }} />);
  root.mountWorld(<ResourceNode ops={['gather']} definition={{
    kind: 'fixture.hidden', locIds: [9704], skill: 8, interval: 1, mode: 'single',
    respawnTicks: 8, hideWhenDepleted: true,
    reward: { exchange: { give: [{ item: 995, quantity: 1 }] } },
  }} />);
  for (const hide of [false, true]) root.mountWorld(<ResourceNode ops={['gather']} definition={{
    kind: hide ? 'fixture.private-hidden' : 'fixture.private-plant', locIds: [hide ? 9706 : 9705], skill: 8,
    interval: 1, mode: 'single', respawnTicks: 20, depletionScope: 'player',
    ...(hide ? { hideWhenDepleted: true } : { depletedLocId: 9703 }),
    reward: { exchange: { give: [{ item: 995, quantity: 1 }] } },
  }} />);
  const ops=(name:string)=>({open:()=>host.world.state.set("named.clicked",name)});
  const itemOn=(name:string)=>({995:()=>host.world.state.set("named.clicked",`item:${name}`)});
  const first=root.mountWorld(<loc ops={ops("one")} itemOn={itemOn("one")} sourceKey="one" id={9700} at={{x:3224,y:3220,level:0}} shape={10} />);
  const second=root.mountWorld(<loc ops={ops("two")} itemOn={itemOn("two")} sourceKey="two" id={9700} at={{x:3224,y:3220,level:0}} shape={10} />);
  const privateFirst=root.mountPlayer(<loc ops={ops("private-one")} itemOn={itemOn("private-one")} sourceKey="private-one" id={9700} at={{x:3230,y:3220,level:0}} shape={10} />);
  const privateSecond=root.mountPlayer(<loc ops={ops("private-two")} itemOn={itemOn("private-two")} sourceKey="private-two" id={9700} at={{x:3230,y:3220,level:0}} shape={10} />);
  registry.onButton(548,9980,()=>privateFirst());
  registry.onButton(548,9981,()=>privateSecond());
  registry.onButton(548,9970,()=>first());
  registry.onButton(548,9971,()=>second());
}
