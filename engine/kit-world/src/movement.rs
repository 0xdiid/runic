//! Walk/run frames for players and NPCs (`MovementQueue`, `Actor`) and the run energy update.

use alloc::collections::VecDeque;
use alloc::vec::Vec;

use crate::collision::CollisionWorld;
use crate::path::can_actor_step;

pub const RUN_ENERGY_MAX: i32 = 10_000;

/// Run energy drain and regen, in hundredths of a percent.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct RunEnergyRules {
    /// Per run step: `drain_base + drain_weight * weight / weight_cap_grams`.
    pub drain_base: i32,
    pub drain_weight: i32,
    pub weight_cap_grams: i32,
    /// Per idle tick: `level / regen_divisor + regen_base` by the regen skill.
    pub regen_divisor: i32,
    pub regen_base: i32,
    /// Wearing this many pieces of a set multiplies regen by `set_bonus.0 / set_bonus.1`.
    pub set_pieces: i32,
    pub set_bonus: (i32, i32),
}

/// Wire traversal codes: 1 walk, 2 run.
pub const TRAVERSAL_WALK: i32 = 1;
pub const TRAVERSAL_RUN: i32 = 2;

/// Tiles an actor moves per tick, walking and running. Player sync
/// carries one or two steps; a frame of more is sent as a teleport.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(
    feature = "serde",
    derive(serde::Deserialize),
    serde(rename_all = "camelCase", default, deny_unknown_fields)
)]
pub struct Speeds {
    pub walk: i32,
    pub run: i32,
}

const QUEUE_CAPACITY: usize = 128;

/// `MovementDirection` for a one-tile delta: SW, S, SE, W, E, NW, N, NE.
pub fn delta_to_direction(dx: i32, dy: i32) -> Option<u8> {
    Some(match (dx, dy) {
        (-1, -1) => 0,
        (0, -1) => 1,
        (1, -1) => 2,
        (-1, 0) => 3,
        (1, 0) => 4,
        (-1, 1) => 5,
        (0, 1) => 6,
        (1, 1) => 7,
        _ => return None,
    })
}

/// The 4-bit run code for a two-tile delta, or -1.
pub fn delta_to_run_direction(dx: i32, dy: i32) -> i32 {
    match (dx, dy) {
        (-2, -2) => 0,
        (-1, -2) => 1,
        (0, -2) => 2,
        (1, -2) => 3,
        (2, -2) => 4,
        (-2, -1) => 5,
        (2, -1) => 6,
        (-2, 0) => 7,
        (2, 0) => 8,
        (-2, 1) => 9,
        (2, 1) => 10,
        (-2, 2) => 11,
        (-1, 2) => 12,
        (0, 2) => 13,
        (1, 2) => 14,
        (2, 2) => 15,
        _ => -1,
    }
}

fn signed_angle_delta(target: i32, current: i32) -> i32 {
    let d = (target - current) & 2047;
    if d > 1024 { d - 2048 } else { d }
}

fn orient_to(fx: i32, fy: i32, tx: i32, ty: i32, fallback: i32) -> i32 {
    use core::cmp::Ordering::*;
    match (fx.cmp(&tx), fy.cmp(&ty)) {
        (Less, Less) => 1280,
        (Less, Greater) => 1792,
        (Less, Equal) => 1536,
        (Greater, Less) => 768,
        (Greater, Greater) => 256,
        (Greater, Equal) => 512,
        (Equal, Less) => 1024,
        (Equal, Greater) => 0,
        (Equal, Equal) => fallback & 2047,
    }
}

/// Destinations, either every route tile or only turn points; frames step toward the head.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct MovementQueue {
    waypoints: VecDeque<(i32, i32)>,
    pub running: bool,
    pub teleported: bool,
    pub last_step_direction: Option<u8>,
}

impl MovementQueue {
    pub fn len(&self) -> usize {
        self.waypoints.len()
    }

    pub fn is_empty(&self) -> bool {
        self.waypoints.is_empty()
    }

    pub fn waypoints(&self) -> impl Iterator<Item = (i32, i32)> + '_ {
        self.waypoints.iter().copied()
    }

    pub fn add_step(&mut self, x: i32, y: i32) -> bool {
        if self.waypoints.back() == Some(&(x, y)) || self.waypoints.len() >= QUEUE_CAPACITY {
            return false;
        }
        self.waypoints.push_back((x, y));
        true
    }

    pub fn replace(&mut self, steps: &[(i32, i32)], running: bool) {
        self.clear();
        self.running = running;
        for &(x, y) in steps {
            if !self.add_step(x, y) && self.waypoints.len() >= QUEUE_CAPACITY {
                break;
            }
        }
    }

    pub fn clear(&mut self) {
        self.waypoints.clear();
        self.last_step_direction = None;
    }

    /// The next `limit` one-tile steps from `(x, y)`, without consuming anything.
    pub fn preview(&self, mut x: i32, mut y: i32, limit: usize) -> Vec<(i32, i32)> {
        let mut out = Vec::new();
        let mut i = 0;
        while out.len() < limit && i < self.waypoints.len() {
            let (dx, dy) = self.waypoints[i];
            if (x, y) == (dx, dy) {
                i += 1;
                continue;
            }
            x += (dx - x).signum();
            y += (dy - y).signum();
            out.push((x, y));
            if (x, y) == (dx, dy) {
                i += 1;
            }
        }
        out
    }

    fn consume_reached(&mut self, x: i32, y: i32) {
        while self.waypoints.front() == Some(&(x, y)) {
            self.waypoints.pop_front();
        }
    }
}

/// One frame step from [`Actor::drain_steps`]. `x`/`y` are sub-tile units
/// (`tile * 128 + size * 64`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct StepRecord {
    pub x: i32,
    pub y: i32,
    pub level: i32,
    pub rot: i32,
    pub running: bool,
    pub traversal: i32,
    pub orientation: i32,
    /// `None` for a turn-in-place record.
    pub direction: Option<u8>,
}

/// A queued step reservation: unset, blocked, or a required tile.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub enum Reservation {
    #[default]
    Unset,
    Blocked,
    Tile(i32, i32),
}

/// The movement state of a player or NPC.
#[derive(Clone, Debug, PartialEq)]
#[cfg_attr(feature = "serde", derive(serde::Serialize, serde::Deserialize))]
pub struct Actor {
    pub tile_x: i32,
    pub tile_y: i32,
    pub level: i32,
    pub size: i32,
    pub queue: MovementQueue,
    pub walk_direction: Option<u8>,
    pub run_direction: Option<i32>,
    pub rot: i32,
    pub orientation: i32,
    pub forced_orientation: i32,
    pub turn_speed: i32,
    pub idle_turn_ticks: i32,
    pub last_tile_x: i32,
    pub last_tile_y: i32,
    pub run_toggle: bool,
    pub run_energy: i32,
    pub reservations: [Reservation; 2],
    moved_last_tick: bool,
    turned_last_tick: bool,
    steps: Vec<StepRecord>,
    movement_lock_until: u32,
    /// A one-tile step the next frame walks even while movement is held (a push).
    #[cfg_attr(feature = "serde", serde(default))]
    forced_step: Option<(i32, i32)>,
    #[cfg_attr(feature = "serde", serde(default, skip_serializing_if = "is_false"))]
    scripted_step: bool,
}

#[cfg(feature = "serde")]
fn is_false(value: &bool) -> bool {
    !value
}

impl Actor {
    pub fn new(tile_x: i32, tile_y: i32, level: i32, size: i32) -> Self {
        Self {
            tile_x,
            tile_y,
            level,
            size: size.max(1),
            queue: MovementQueue::default(),
            walk_direction: None,
            run_direction: None,
            rot: 0,
            orientation: 0,
            forced_orientation: -1,
            turn_speed: 32,
            idle_turn_ticks: 0,
            last_tile_x: tile_x,
            last_tile_y: tile_y,
            run_toggle: false,
            run_energy: RUN_ENERGY_MAX,
            reservations: [Reservation::Unset; 2],
            moved_last_tick: false,
            turned_last_tick: false,
            steps: Vec::new(),
            movement_lock_until: 0,
            forced_step: None,
            scripted_step: false,
        }
    }

    pub fn sub_x(&self) -> i32 {
        self.tile_x * 128 + self.size * 64
    }

    pub fn sub_y(&self) -> i32 {
        self.tile_y * 128 + self.size * 64
    }

    pub fn running(&self) -> bool {
        self.queue.running
    }

    pub fn has_path(&self) -> bool {
        !self.queue.is_empty()
    }

    pub fn did_move(&self) -> bool {
        self.moved_last_tick
    }

    pub fn did_turn(&self) -> bool {
        self.turned_last_tick
    }

    pub fn set_path(&mut self, steps: &[(i32, i32)], run: bool) {
        self.queue.running = run;
        self.forced_orientation = -1;
        self.queue.replace(steps, run);
    }

    pub fn clear_path(&mut self) {
        self.queue.clear();
    }

    pub fn set_run_toggle(&mut self, on: bool) {
        self.run_toggle = on;
        self.queue.running = on;
    }

    /// `setForcedOrientation`: snap to `rot` and hold it.
    pub fn face_rot(&mut self, rot: i32) {
        let rot = rot & 2047;
        self.forced_orientation = rot;
        self.orientation = rot;
        self.rot = rot;
        self.idle_turn_ticks = 0;
    }

    /// `holdMovementUntil`.
    pub fn hold_movement_until(&mut self, tick: u32) {
        self.movement_lock_until = self.movement_lock_until.max(tick);
        self.clear_path();
        self.queue.running = false;
    }

    pub fn teleport(&mut self, tile_x: i32, tile_y: i32, level: Option<i32>) {
        if self.scripted_step {
            self.forced_step = None;
            self.scripted_step = false;
        }
        self.clear_path();
        if let Some(level) = level {
            self.level = level;
        }
        self.tile_x = tile_x;
        self.tile_y = tile_y;
        // No step was taken: the tile left behind is the new one.
        (self.last_tile_x, self.last_tile_y) = (tile_x, tile_y);
        self.queue.running = false;
        self.orientation = self.rot & 2047;
        self.forced_orientation = -1;
        self.idle_turn_ticks = 0;
        self.queue.teleported = true;
    }

    pub fn drain_steps(&mut self) -> Vec<StepRecord> {
        core::mem::take(&mut self.steps)
    }

    fn prepare_frame(&mut self, tick: u32) -> bool {
        self.steps.clear();
        self.turned_last_tick = false;
        self.walk_direction = None;
        self.run_direction = None;
        self.queue.last_step_direction = None;
        self.queue.consume_reached(self.tile_x, self.tile_y);

        if let Some(&(nx, ny)) = self.queue.preview(self.tile_x, self.tile_y, 1).first() {
            let pre = orient_to(self.tile_x, self.tile_y, nx, ny, self.orientation);
            if !self.moved_last_tick
                && signed_angle_delta(pre, self.rot & 2047).abs() > 256 + self.turn_speed
            {
                self.orientation = pre;
            }
        } else if self.forced_orientation >= 0 {
            self.orientation = self.forced_orientation & 2047;
        }

        if tick > 0 && self.movement_lock_until > tick {
            self.clear_path();
            self.moved_last_tick = false;
            return false;
        }
        if self.movement_lock_until != 0 && tick >= self.movement_lock_until {
            self.movement_lock_until = 0;
        }
        true
    }

    fn commit_step(&mut self, x: i32, y: i32, direction: u8, traversal: i32) {
        let (ox, oy) = (self.tile_x, self.tile_y);
        self.last_tile_x = ox;
        self.last_tile_y = oy;
        self.tile_x = x;
        self.tile_y = y;
        let step = orient_to(ox, oy, x, y, self.orientation);
        self.orientation = if self.forced_orientation >= 0 {
            self.forced_orientation & 2047
        } else {
            step
        };
        self.queue.consume_reached(x, y);
        self.queue.last_step_direction = Some(direction);
        self.steps.push(StepRecord {
            x: self.sub_x(),
            y: self.sub_y(),
            level: self.level,
            rot: 0,
            running: traversal == TRAVERSAL_RUN,
            traversal,
            orientation: self.orientation & 2047,
            direction: Some(direction),
        });
    }

    fn finish_frame(&mut self, moved: bool) -> bool {
        if moved {
            self.idle_turn_ticks = 0;
        } else if !self.has_path() && self.forced_orientation >= 0 {
            self.orientation = self.forced_orientation & 2047;
        }

        let rotated = self.turn_toward_orientation();
        let rot = self.rot & 2047;
        for s in &mut self.steps {
            s.rot = rot;
        }
        if !moved && rotated {
            self.steps.push(StepRecord {
                x: self.sub_x(),
                y: self.sub_y(),
                level: self.level,
                rot,
                running: false,
                traversal: TRAVERSAL_WALK,
                orientation: self.orientation & 2047,
                direction: None,
            });
            self.turned_last_tick = true;
        }
        if !moved {
            if rotated {
                self.idle_turn_ticks = (self.idle_turn_ticks + 1).min(25);
            } else if signed_angle_delta(self.orientation, self.rot) == 0 {
                self.idle_turn_ticks = 0;
            }
        }
        self.moved_last_tick = moved;
        moved
    }

    fn turn_toward_orientation(&mut self) -> bool {
        let (target, current) = (self.orientation & 2047, self.rot & 2047);
        let delta = signed_angle_delta(target, current);
        if delta == 0 {
            return false;
        }
        let step = self.turn_speed.min(delta.abs());
        self.rot = if step >= delta.abs() {
            target
        } else {
            (current + delta.signum() * step) & 2047
        };
        true
    }

    /// Pushes the actor one tile: the next frame walks it there, facing as it was, in place
    /// of its own path and through a movement hold.
    pub fn push(&mut self, x: i32, y: i32) {
        self.forced_step = Some((x, y));
        self.scripted_step = false;
    }

    /// An authored one-tile traversal ignores clipping, but never absent geometry.
    pub fn push_scripted(&mut self, x: i32, y: i32) {
        self.forced_step = Some((x, y));
        self.scripted_step = true;
    }

    fn pushed_frame(&mut self, world: &CollisionWorld, (x, y): (i32, i32), scripted: bool) -> bool {
        self.steps.clear();
        self.turned_last_tick = false;
        self.walk_direction = None;
        self.run_direction = None;
        self.queue.last_step_direction = None;
        self.clear_path();
        let dir = x
            .checked_sub(self.tile_x)
            .zip(y.checked_sub(self.tile_y))
            .and_then(|(dx, dy)| delta_to_direction(dx, dy))
            .filter(|_| {
                if scripted {
                    [(self.tile_x, self.tile_y), (x, y)]
                        .into_iter()
                        .all(|(x, y)| {
                            (0..self.size).all(|dx| {
                                (0..self.size).all(|dy| {
                                    x.checked_add(dx).zip(y.checked_add(dy)).is_some_and(
                                        |(x, y)| {
                                            world
                                                .flag_at(x, y, self.level)
                                                .is_some_and(|flags| flags != -1)
                                        },
                                    )
                                })
                            })
                        })
                } else {
                    can_actor_step(world, self.tile_x, self.tile_y, x, y, self.level, self.size)
                }
            });
        let Some(dir) = dir else {
            return self.finish_frame(false);
        };
        let facing = self.orientation;
        self.commit_step(x, y, dir, TRAVERSAL_WALK);
        if !scripted {
            self.orientation = facing;
        }
        self.walk_direction = Some(dir);
        self.finish_frame(true)
    }

    /// One walk or run frame, validated step by step.
    pub fn process_movement(&mut self, world: &CollisionWorld, tick: u32, speeds: Speeds) -> bool {
        if let Some(step) = self.forced_step.take() {
            let scripted = core::mem::take(&mut self.scripted_step);
            return self.pushed_frame(world, step, scripted);
        }
        let (origin_x, origin_y) = (self.tile_x, self.tile_y);
        if !self.prepare_frame(tick) {
            return false;
        }
        let reservations = core::mem::take(&mut self.reservations);
        let count = if self.queue.running && self.run_energy > 0 {
            speeds.run
        } else {
            speeds.walk
        }
        .max(1) as usize;
        let mut planned: Vec<(i32, i32, u8)> = Vec::new();
        let (mut cx, mut cy) = (self.tile_x, self.tile_y);
        for (i, (x, y)) in self.queue.preview(cx, cy, count).into_iter().enumerate() {
            let Some(dir) = delta_to_direction(x - cx, y - cy) else {
                break;
            };
            match reservations.get(i).copied().unwrap_or(Reservation::Unset) {
                Reservation::Unset => {}
                Reservation::Tile(rx, ry) if (rx, ry) == (x, y) => {}
                _ => break,
            }
            if !can_actor_step(world, cx, cy, x, y, self.level, self.size) {
                break;
            }
            planned.push((x, y, dir));
            (cx, cy) = (x, y);
        }
        if planned.len() == 2
            && delta_to_run_direction(planned[1].0 - origin_x, planned[1].1 - origin_y) < 0
        {
            planned.pop();
        }
        if planned.is_empty() {
            return self.finish_frame(false);
        }
        let traversal = if planned.len() as i32 > speeds.walk {
            TRAVERSAL_RUN
        } else {
            TRAVERSAL_WALK
        };
        for &(x, y, dir) in &planned {
            self.commit_step(x, y, dir, traversal);
        }
        self.walk_direction = Some(planned[0].2);
        self.run_direction = (planned.len() == 2)
            .then(|| delta_to_run_direction(planned[1].0 - origin_x, planned[1].1 - origin_y));
        self.finish_frame(true)
    }

    /// Run energy for a player with no stamina or drain-penalty effect: running drains by
    /// weight per run step, anything else regenerates by agility.
    pub fn update_run_energy(
        &mut self,
        steps: &[StepRecord],
        weight_grams: i32,
        agility_level: i32,
        set_pieces: i32,
        r: &RunEnergyRules,
    ) {
        let run_steps = steps.iter().filter(|s| s.running).count() as i32;
        if run_steps > 0 {
            let weight = weight_grams.clamp(0, r.weight_cap_grams);
            let drain = r.drain_base + r.drain_weight * weight / r.weight_cap_grams;
            self.run_energy = (self.run_energy - drain * run_steps).max(0);
            if self.run_energy == 0 {
                self.queue.running = false;
                if self.run_toggle {
                    self.set_run_toggle(false);
                }
            }
        } else {
            let base = agility_level.clamp(1, 99) / r.regen_divisor + r.regen_base;
            let regen = if set_pieces >= r.set_pieces {
                base * r.set_bonus.0 / r.set_bonus.1
            } else {
                base
            };
            if self.run_energy < RUN_ENERGY_MAX {
                self.run_energy = (self.run_energy + regen).min(RUN_ENERGY_MAX);
            }
        }
    }
}
