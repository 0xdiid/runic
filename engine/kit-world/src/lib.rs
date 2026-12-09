//! Maps, collision, pathfinding and movement. Integer-only and deterministic; no I/O
//! (callers hand in collision files, or cache files through `SceneSource`).
#![no_std]

extern crate alloc;

mod collision;
pub mod flag;
mod los;
mod movement;
mod npc;
mod overlay;
mod path;
mod pathfinder;
mod route;
mod scene;

pub use collision::{
    CollisionBounds, CollisionReadPolicy, CollisionScope, CollisionSquare, CollisionWorld,
    ViewCollision,
};
pub use los::{los_coordinate, projectile_clear, projectile_clear_to_surface};
pub use movement::{
    Actor, MovementQueue, RUN_ENERGY_MAX, Reservation, RunEnergyRules, Speeds, StepRecord,
    TRAVERSAL_RUN, TRAVERSAL_WALK, delta_to_direction, delta_to_run_direction,
};
pub use npc::{Idle, Npc, NpcFrame, NpcTurn, NpcWorld};
pub use overlay::{
    LocSwap, LocTransition, OverlayStore, PlacedLoc, TemporaryLocs, transition_door_collision,
};
pub use path::{
    DEFAULT_GRAPH_SIZE, DEFAULT_MAX_STEPS, PathError, PathRequest, PathService, PathSteps,
    can_actor_step, npc_step,
};
pub use route::RouteStrategy;
pub use scene::{
    Floor, LocPlacement, LocShape, SceneSource, build_collision_file, build_instance_collision,
    floors, in_scene_interior, loc_placements, rotate_chunk_anchor, shape, underlay_triangles,
};
