// A minimal Runic-style reconciler: runes are host elements whose mount registers a binding
// through the kit registry and whose unmount unregisters it (as packages/runic does).
import { createKit } from "@runic/kit";
import { useState } from "react";
import Reconciler from "react-reconciler";
import { DiscreteEventPriority, LegacyRoot, NoEventPriority } from "react-reconciler/constants";

function bind(rune) {
  const { registry, type, props } = rune;
  const run = (event) => rune.props.run(event);
  if (type === "loc") rune.registration = registry.registerLocInteraction(props.id, run, props.op);
  else if (type === "npc") rune.registration = registry.registerNpcInteraction(props.id, run, props.op);
  else if (type === "tick") rune.registration = registry.registerTickHandler(run);
  else throw new Error(`unknown rune <${type}>`);
}

function unbind(rune) {
  rune.registration?.unregister();
  rune.registration = undefined;
}

let currentUpdatePriority = NoEventPriority;
const reconciler = Reconciler({
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  supportsMicrotasks: true,
  scheduleMicrotask: queueMicrotask,
  isPrimaryRenderer: true,
  noTimeout: -1,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  getRootHostContext: () => ({}),
  getChildHostContext: (parent) => parent,
  shouldSetTextContent: () => false,
  createInstance: (type, props, container) => ({ type, props, registry: container.kit.registry }),
  createTextInstance: (text) => {
    throw new Error(`runes cannot contain text: "${text}"`);
  },
  appendInitialChild() {},
  appendChild() {},
  appendChildToContainer() {},
  insertBefore() {},
  insertInContainerBefore() {},
  removeChild() {},
  removeChildFromContainer() {},
  finalizeInitialChildren: () => true,
  commitMount: bind,
  commitUpdate(rune, _type, prev, next) {
    rune.props = next;
    if (prev.id !== next.id || prev.op !== next.op) {
      unbind(rune);
      bind(rune);
    }
  },
  // Called for every host node of a deleted subtree.
  detachDeletedInstance: unbind,
  commitTextUpdate() {},
  prepareForCommit: () => null,
  resetAfterCommit() {},
  clearContainer() {},
  getPublicInstance: (rune) => rune,
  preparePortalMount() {},
  prepareScopeUpdate() {},
  getInstanceFromScope: () => null,
  getInstanceFromNode: () => null,
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  maySuspendCommit: () => false,
  maySuspendCommitOnUpdate: () => false,
  maySuspendCommitInSyncRender: () => false,
  preloadInstance: () => true,
  startSuspendingCommit() {},
  suspendInstance() {},
  waitForCommitToBeReady: () => null,
  NotPendingTransition: null,
  HostTransitionContext: {
    $$typeof: Symbol.for("react.context"),
    Consumer: null,
    Provider: null,
    _currentValue: null,
    _currentValue2: null,
    _threadCount: 0,
  },
  resetFormInstance() {},
  requestPostPaintCallback() {},
  shouldAttemptEagerTransition: () => false,
  trackSchedulerEvent() {},
  resolveEventType: () => null,
  resolveEventTimeStamp: () => -1.1,
  setCurrentUpdatePriority: (priority) => {
    currentUpdatePriority = priority;
  },
  getCurrentUpdatePriority: () => currentUpdatePriority,
  resolveUpdatePriority: () => (currentUpdatePriority !== NoEventPriority ? currentUpdatePriority : DiscreteEventPriority),
  rendererPackageName: "kit-content-fixture",
  rendererVersion: "0.1.0",
});

const PLAYER = 1;
const STAGE_VARP = 50;

// Stage 0: the door is bound. Stage 1: the door is gone, the NPC and a chest are bound.
function Quest({ kit, stage }) {
  const { messages } = kit.host;
  if (stage === 0) {
    return (
      <loc
        id={100}
        op="open"
        run={(e) => {
          e.player.vars.setVarp(STAGE_VARP, 1);
          messages.game(e.player, "The door creaks open.");
        }}
      />
    );
  }
  return (
    <>
      <npc id={200} op="talk-to" run={(e) => messages.game(e.player, `Well done, rolled ${Math.random()}`)} />
      <loc id={101} op="search" run={() => ({ found: Date.now() })} />
    </>
  );
}

// Local state: each "count" op moves the binding to the next npc id.
function Counter() {
  const [n, setN] = useState(0);
  return <npc id={300 + n} op="count" run={() => setN(n + 1)} />;
}

export { createKit };

export function register(kit) {
  const onError = (error) => console.error("react error", error);
  const root = reconciler.createContainer({ kit }, LegacyRoot, null, false, null, "pack", onError, onError, onError, () => {}, null);
  const render = () => {
    reconciler.updateContainerSync(
      <>
        <Quest kit={kit} stage={kit.player(PLAYER).vars.getVarp(STAGE_VARP)} />
        <Counter />
        <tick run={render} />
      </>,
      root,
      null,
      null,
    );
    reconciler.flushSyncWork();
  };
  render();
}
