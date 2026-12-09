import type {AdventureHudView,HudPanel} from '@runic/protocol/adventureHud';
/** Independent game fixture: no imports from a game and no shared-client registration. */
export function salvageHud(page='briefing',claimed=false): AdventureHudView {
    const panels:Record<string,HudPanel>={
        briefing:{id:'briefing',kind:'dialogue',title:'Dockmaster transmission',eyebrow:'Channel 7',description:'',prose:'The relay is silent.\n\nBring the survey home.',notice:'',pageLabel:'',actions:[{id:'survey.start',label:'Launch survey'}]},
        hold:{id:'hold',kind:'inventory',title:'Cargo hold',eyebrow:'Survey vessel',description:'',prose:'',notice:'',pageLabel:'',actions:[],inventory:{capacity:6,label:'Cargo cells',summary:'2 manifest entries',hint:'Choose a specimen.',tools:[{id:'cargo.sort',label:'Sort manifest'}],items:[{name:'Basalt sample',quantity:3,action:{id:'sample.inspect',label:'Inspect basalt'}},{name:'Sealed capsule',quantity:1,action:{id:'capsule.open',label:'Open capsule',disabled:true}}]}},
        survey:{id:'survey',kind:'encounter',title:'Silent relay',eyebrow:'Remote operation',description:'',prose:'',notice:'',pageLabel:'',actions:[{id:'survey.claim',label:claimed?'Report filed':'File report',disabled:claimed}],encounter:{version:1,participants:[{name:'Drone',label:'integrity',value:90,max:120},{name:'Relay',label:'signal',value:0.5,max:1},{name:'Seal',label:'strength',value:18,max:80}],resources:[{label:'Battery',value:72.5,max:100,display:'meter'},{label:'Probes',value:6,max:8,display:'pips'}],status:'Survey complete',hint:'Return the recorder.',note:'No hostiles detected.',prose:''}},
        report:{id:'report',kind:'text',title:'Survey ledger',eyebrow:'Archive',description:'',prose:claimed?'Report accepted.':'No report filed.',notice:'',pageLabel:'Reports',actions:[],previous:{id:'report.previous',label:'Older reports',disabled:true}},
    };
    return {version:1,identity:{name:'Pilot',subtitle:'Survey Corps',detail:'Clearance 2',progress:37,icon:'compass'},location:{label:'Sector',name:'Helix Reach'},
        tracker:{label:'Assignment',title:'Restore the relay',detail:claimed?'Report recorded.':'File your survey report.',action:{id:'report.open',label:'Read assignment'}},
        panel:panels[page]??panels.briefing,navigation:[{id:'briefing.open',label:'Transmission',key:'T',icon:'chat',active:page==='briefing'},{id:'hold.open',label:'Cargo',key:'H',icon:'bag',active:page==='hold'},{id:'survey.open',label:'Survey',key:'S',active:page==='survey'}],
        help:{id:'help',label:'Flight manual'},hint:'Choose a destination on the chart.',toast:'',chat:{label:'Ship channel',placeholder:'Transmit to nearby pilots…'},modal:false};
}
