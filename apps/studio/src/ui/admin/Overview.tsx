// The Overview section: the world's vital signs as stat tiles, who joined when, where everyone is right now
// and which rooms hold players longest, from GET /api/admin/worlds/<id>/overview.

import { api, type WorldDetail } from "../../api.ts";
import { Bars, Card, Columns, Empty, Err, Main, playtime, span, Stat, useFetch, when } from "./shared.tsx";

export function Overview({ detail }: { detail: WorldDetail }) {
    // the shell refreshes `detail` every 10 s; the overview follows it
    const { data: o, error } = useFetch(() => api.adminOverview(detail.id), [detail.id, detail.tick, detail.server.online]);
    return (
        <Main title="Overview" count={detail.id} testid="con-overview">
            <section className="con-stats" aria-label="World">
                <Stat label="Server" value={detail.server.up ? `Up, ${detail.server.online} online` : "Down"} hint={detail.server.up ? "live from status.json" : "no status from kit-server in 15 s"} tone={detail.server.up ? "up" : "down"} />
                <Stat label="Tick" value={detail.tick.toLocaleString()} hint={`${span(detail.tick * detail.tickMs)} of game time`} />
                <Stat label="Started" value={when(detail.genesisMs)} />
                <Stat label="Accounts" value={String(detail.accounts)} hint={o ? `${o.signedIn} signed in, ${o.guests} guests, ${detail.saves} with a save` : `${detail.saves} with a save`} />
                <Stat label="Queued actions" value={String(detail.pendingActions)} hint="taken on the next tick" />
                <Stat label="Last save" value={when(detail.lastSave)} />
                {o && Object.entries(o.totals).map(([label, n]) => <Stat key={label} label={label} value={String(n)} />)}
            </section>
            {error && <Err>{error}</Err>}
            {o && (
                <div className="con-cards three">
                    <Card title="New accounts, last 14 days">{o.newPerDay.some((d) => d.count) ? <Columns points={o.newPerDay.map((d) => ({ label: d.day, value: d.count }))} /> : <Empty>Nobody joined in the last two weeks.</Empty>}</Card>
                    <Card title="Where players are now">
                        <Bars rows={o.byRoom.map((r) => ({ label: r.room ?? "off the map", value: r.count }))} empty={detail.server.up ? "Nobody is online." : "The server is down, so nobody is anywhere."} />
                    </Card>
                    <Card title="Top rooms by time">
                        <Bars rows={o.topRooms.map((r) => ({ label: r.room, value: r.seconds, hint: `${r.visits} visits` }))} format={playtime} empty="No room time in any save yet." />
                    </Card>
                </div>
            )}
        </Main>
    );
}
