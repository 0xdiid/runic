import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RunicUpdates, type PreviewStatus, type PreviewUpdate } from '../src/runic-updates.ts';

const live: PreviewUpdate = { kind: 'live', hash: 'snapshot', pack: 'pack', changes: 1 };
test('rapid changes coalesce; unrelated rooms and old revisions do not export', async () => {
    const statuses: PreviewStatus[] = [], calls: string[] = [];
    const updates = new RunicUpdates({ delayMs: 10000, publish: s => statuses.push(s), update: async slug => { calls.push(slug); return live; } });
    try {
        updates.open('office', 1);
        updates.changed('hamlet', 20); updates.changed('office', 1);
        await updates.flush(); assert.equal(calls.length, 0);
        updates.changed('office', 2); updates.changed('office', 3);
        await updates.flush();
        assert.deepEqual(calls, ['office']);
        assert.deepEqual(statuses.map(s => [s.version, s.state]), [[3, 'updating'], [3, 'live']]);
    } finally { updates.close(); }
});

test('an edit during export invalidates that result and serializes the next export', async () => {
    let finish!: (result: PreviewUpdate) => void, current!: () => boolean;
    const statuses: PreviewStatus[] = [];
    let calls = 0;
    const updates = new RunicUpdates({ delayMs: 10000, publish: s => statuses.push(s), update: async (_slug, isCurrent) => {
        calls++; current = isCurrent;
        return calls === 1 ? new Promise<PreviewUpdate>(resolve => { finish = resolve; }) : live;
    } });
    try {
        updates.open('office', 1); updates.changed('office', 2);
        const first = updates.flush();
        assert.equal(current(), true);
        updates.changed('office', 3); assert.equal(current(), false);
        await updates.flush(); assert.equal(calls, 1);
        finish(live); await first;
        await updates.flush();
        assert.equal(calls, 2);
        assert.deepEqual(statuses.filter(s => s.state === 'live').map(s => s.version), [3]);
    } finally { updates.close(); }
});

test('closing or replacing a session discards in-flight success and errors', async () => {
    let reject!: (error: Error) => void;
    const statuses: PreviewStatus[] = [];
    const updates = new RunicUpdates({ delayMs: 10000, publish: s => statuses.push(s), update: () => new Promise((_resolve, fail) => { reject = fail; }) });
    try {
        updates.open('office', 0); updates.changed('office', 1);
        const first = updates.flush(); updates.open('hamlet', 0);
        reject(Error('old preview stopped')); await first;
        assert.deepEqual(statuses.map(s => s.state), ['updating']);
    } finally { updates.close(); }
});

test('rebuild requirements are surfaced without claiming a live update', async () => {
    const statuses: PreviewStatus[] = [];
    const updates = new RunicUpdates({ delayMs: 10000, publish: s => statuses.push(s), update: async () => ({ kind: 'rebuild', reasons: ['terrain'] }) });
    try {
        updates.open('office', 0); updates.changed('office', 1); await updates.flush();
        assert.equal(statuses.at(-1)?.state, 'rebuild');
        assert.match(statuses.at(-1)?.message ?? '', /terrain/);
    } finally { updates.close(); }
});

test('a current export failure is reported and a subsequent edit can recover', async () => {
    const statuses: PreviewStatus[] = [];
    let calls=0;
    const updates=new RunicUpdates({delayMs:10000,publish:s=>statuses.push(s),update:async()=>{
        if(++calls===1)throw Error('invalid edited room');
        return live;
    }});
    try{
        updates.open('office',0);updates.changed('office',1);await updates.flush();
        assert.equal(statuses.at(-1)?.state,'error');
        assert.equal(statuses.at(-1)?.message,'invalid edited room');
        updates.changed('office',2);await updates.flush();
        assert.equal(statuses.at(-1)?.state,'live');
    }finally{updates.close();}
});
