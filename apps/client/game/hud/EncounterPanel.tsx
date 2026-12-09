import type { EncounterView } from '@runic/protocol/adventureHud';

/** Renders authored meters and feedback without knowing the game's combat model. */
export function EncounterPanel({view}: {view: EncounterView}) {
    return <div className="adventure-encounter">
        <div className="adventure-health-pair">{view.participants.map((actor, index) =>
            <div key={index} className={index ? 'rival' : ''}>
                <div><strong>{actor.name}</strong><span>{actor.value} / {actor.max}</span></div>
                <meter aria-label={`${actor.name} ${actor.label}`} min={0} max={actor.max} value={actor.value}/>
            </div>)}</div>
        {view.resources.map((resource, index) => <div key={index} className="adventure-stamina">
            <span>{resource.label}</span>
            {resource.display === 'pips'
                ? <span aria-label={`${resource.value} of ${resource.max} ${resource.label}`}>
                    {Array.from({length: resource.max}, (_, i) => <i key={i} className={i < resource.value ? 'filled' : ''}/>)}</span>
                : <meter aria-label={resource.label} min={0} max={resource.max} value={resource.value}/>}
        </div>)}
        {view.status && <p className="adventure-encounter-status">{view.status}</p>}
        {view.hint && <p className="adventure-tell">{view.hint}</p>}
        <p className="adventure-exchange" role="status">{view.note}</p>
    </div>;
}
