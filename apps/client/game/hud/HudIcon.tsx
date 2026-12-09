// Original 16px field-kit sprites. Integer geometry keeps edges aligned at 2x.
const glyphs:Record<string,{color:string;path:string;detail:string}>={
 worker:{color:'#b0a88b',path:'M5 1h6v6H5zM3 8h10v2h2v5H1v-5h2z',detail:'M5 1h6v2H5zM7 9h2v5H7z'},
 paper:{color:'#c7b98b',path:'M3 1h8v2h2v12H3z',detail:'M5 5h6v1H5zM5 8h6v1H5zM5 11h4v1H5z'},
 bag:{color:'#ad7847',path:'M5 1h6v2H5zM4 4h8v2h2v8H2V6h2z',detail:'M5 7h6v2H5zM7 10h2v3H7z'},
 book:{color:'#a85a47',path:'M2 2h11v1h1v11H2z',detail:'M4 2h1v12H4zM7 4h4v1H7zM7 7h4v1H7zM7 10h4v1H7z'},
 map:{color:'#c7b98b',path:'M1 3l4-2 6 2 4-2v12l-4 2-6-2-4 2z',detail:'M4 3h1v8H4zM10 4h1v8h-1zM7 6h2v2H7zM6 9h2v1H6z'},
 leaf:{color:'#8ba650',path:'M5 3h6v1h2v2h1v3h1v4h-2v1H3v-1H1V9h1V6h1V4h2z',detail:'M4 7h2v2H4zM10 7h2v2h-2zM6 11h4v1H6z'},
 face:{color:'#b49b74',path:'M2 2h12v8h-1v2h-2v2H5v-2H3v-2H2z',detail:'M4 5h2v2H4zM10 5h2v2h-2zM5 10h6v1H5z'},
 star:{color:'#bea35f',path:'M7 1h2v3h2v2h4v3h-3v2h1v4H9v-2H7v2H3v-4h1V9H1V6h4V4h2z',detail:'M7 6h2v4H7z'},
 chat:{color:'#c7b98b',path:'M1 2h14v10H6l-3 3v-3H1z',detail:'M3 5h10v1H3zM3 8h7v1H3z'},
 compass:{color:'#b39a68',path:'M6 1h4v2h3v3h2v4h-2v3h-3v2H6v-2H3v-3H1V6h2V3h3z',detail:'M8 3l3 8-3-2-3 2z'},
};
export function HudIcon({name}:{name:string}){const icon=glyphs[name]??glyphs.star;return <svg viewBox="0 0 16 16" aria-hidden="true" shapeRendering="crispEdges"><path d={icon.path} fill={icon.color} stroke="#29251c" strokeWidth="1"/><path d={icon.detail} fill="#342d22"/></svg>;}

