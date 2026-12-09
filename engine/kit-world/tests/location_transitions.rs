use kit_world::{
    LocShape, LocSwap, LocTransition, OverlayStore, PlacedLoc, TemporaryLocs, flag::*,
};

fn loc(id: u32, x: i32, level: i32) -> PlacedLoc {
    PlacedLoc {
        id,
        x,
        y: 20,
        level,
        shape: 10,
        rotation: 0,
    }
}
fn definition(id: u32) -> LocShape {
    LocShape {
        size_x: if id == 1 {
            3
        } else if id == 4 {
            2
        } else {
            1
        },
        size_y: 1,
        clip_type: if id == 3 || id == 5 { 0 } else { 2 },
        blocks_projectile: id != 2,
    }
}
fn rebuild(
    layers: &[&TemporaryLocs],
    baseline: &[PlacedLoc],
    changes: &[LocTransition],
) -> OverlayStore {
    TemporaryLocs::rebuild_projected_transitions(
        layers,
        baseline,
        changes,
        &mut definition,
        &mut |o| o.clone(),
    )
}

#[test]
fn shared_moves_restore_independent_contributors_and_compose_private_masks() {
    let source = loc(1, 10, 0);
    let neighbor = loc(2, 11, 0);
    let destination = loc(4, 20, 0);
    let changes = [LocTransition {
        from: Some(source),
        to: Some(destination),
    }];
    let baseline = [source, neighbor];
    let shared = rebuild(&[], &baseline, &changes);
    let solid = OBJECT | OBJECT_PROJECTILE_BLOCKER;
    assert_eq!(shared.apply(10, 20, 0, solid | FLOOR), FLOOR);
    assert_eq!(
        shared.apply(11, 20, 0, solid),
        OBJECT,
        "neighbor restores movement but not projectile blocking"
    );
    assert_eq!(shared.apply(12, 20, 0, solid), 0);
    for x in [20, 21] {
        assert_eq!(shared.apply(x, 20, 0, 0), solid);
    }
    let mut private = TemporaryLocs::default();
    private.replace(4, 5, 20, 20, 0, LocSwap::default(), 0);
    let composed = rebuild(&[&private], &baseline, &changes);
    for x in [20, 21] {
        assert_eq!(
            composed.apply(x, 20, 0, 0),
            0,
            "private nonblocking replacement hides full shared footprint"
        );
    }
    assert_eq!(composed.apply(11, 20, 0, solid), OBJECT);
    let restored = rebuild(&[], &baseline, &[]);
    assert_eq!(restored.apply(10, 20, 0, solid), solid);
    assert_eq!(
        restored.apply(20, 20, 0, 0),
        0,
        "removing the transition restores authored geometry"
    );
}

#[test]
fn simultaneous_roots_spawns_and_removals_do_not_chain_by_id() {
    let a = loc(1, 10, 0);
    let b = loc(2, 20, 0);
    let changes = [
        LocTransition {
            from: Some(a),
            to: Some(loc(2, 30, 0)),
        },
        LocTransition {
            from: Some(b),
            to: Some(loc(4, 40, 0)),
        },
        LocTransition {
            from: None,
            to: Some(loc(4, 50, 0)),
        },
    ];
    let overlay = rebuild(&[], &[a, b], &changes);
    assert_eq!(overlay.apply(30, 20, 0, 0), OBJECT);
    assert_eq!(
        overlay.apply(40, 20, 0, 0),
        OBJECT | OBJECT_PROJECTILE_BLOCKER
    );
    assert_eq!(
        overlay.apply(51, 20, 0, 0),
        OBJECT | OBJECT_PROJECTILE_BLOCKER
    );
    assert_eq!(overlay.apply(20, 20, 0, OBJECT), 0);
    let removed = rebuild(
        &[],
        &[a, b],
        &[LocTransition {
            from: Some(a),
            to: None,
        }],
    );
    assert_eq!(
        removed.apply(10, 20, 0, OBJECT | OBJECT_PROJECTILE_BLOCKER),
        0
    );
    assert_eq!(removed.apply(20, 20, 0, OBJECT), OBJECT);
}

#[test]
fn projection_precedes_shared_transition_contribution_restoration() {
    let source = PlacedLoc {
        shape: 0,
        rotation: 0,
        ..loc(1, 21, 1)
    };
    let ground = PlacedLoc { level: 0, ..source };
    let transition = LocTransition {
        from: Some(source),
        to: Some(PlacedLoc { x: 30, ..source }),
    };
    let overlay = TemporaryLocs::rebuild_projected_transitions(
        &[],
        &[source, ground],
        &[transition],
        &mut definition,
        &mut |o| o.project_bridges(|x, y| x == 20 && y == 20),
    );
    let west = WALL_WEST | WALL_WEST_PROJECTILE_BLOCKER;
    assert_eq!(
        overlay.apply(21, 20, 0, west),
        west,
        "overlapping ground wall survives projected removal"
    );
    assert_eq!(overlay.apply(21, 20, 1, west), 0);
    assert_eq!(
        overlay.apply(20, 20, 0, WALL_EAST | WALL_EAST_PROJECTILE_BLOCKER),
        0
    );
    assert_eq!(overlay.apply(30, 20, 1, 0), west);
}

#[test]
fn moved_roots_keep_authored_shape_masks_without_hiding_independent_destinations() {
    let source = loc(1, 10, 0);
    let neighbor = loc(2, 20, 0);
    let destination = loc(4, 20, 0);
    let changes = [LocTransition {
        from: Some(source),
        to: Some(destination),
    }];
    let mut masks = TemporaryLocs::default();
    masks.replace(1, 5, 10, 20, 0, LocSwap::default(), 0);
    let overlay = rebuild(&[&masks], &[source, neighbor], &changes);
    let solid = OBJECT | OBJECT_PROJECTILE_BLOCKER;
    for x in 10..13 {
        assert_eq!(overlay.apply(x, 20, 0, solid), 0);
    }
    assert_eq!(
        overlay.apply(20, 20, 0, OBJECT),
        OBJECT,
        "the independent destination contributor survives"
    );
    assert_eq!(
        overlay.apply(21, 20, 0, 0),
        0,
        "a mask at the authored anchor hides the moved footprint too"
    );
    let visible = rebuild(&[], &[source, neighbor], &changes);
    assert_eq!(visible.apply(21, 20, 0, 0), solid);
    // Identical final geometry can belong to two roots; hiding one must not hide both.
    let other = loc(1, 30, 0);
    let both = [
        changes[0],
        LocTransition {
            from: Some(other),
            to: Some(destination),
        },
    ];
    let overlay = rebuild(&[&masks], &[source, other], &both);
    assert_eq!(overlay.apply(21, 20, 0, 0), solid);
}
