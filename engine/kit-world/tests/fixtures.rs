//! Differential tests against `fixtures/world.json` and the collision files beside it,
//! both dumped from the TypeScript server by `fixtures/generate-world.ts`.

use std::path::PathBuf;
use std::time::Instant;

use kit_world::{
    CollisionSquare, CollisionWorld, DEFAULT_GRAPH_SIZE, PathRequest, PathService, RouteStrategy,
    npc_step,
};
use serde_json::Value;

fn fixtures() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../fixtures")
}

fn load() -> (Value, CollisionWorld) {
    let json: Value =
        serde_json::from_slice(&std::fs::read(fixtures().join("world.json")).unwrap()).unwrap();
    let mut world = CollisionWorld::new();
    for sq in json["squares"].as_array().unwrap() {
        let (mx, my) = (int(&sq[0]), int(&sq[1]));
        let path = fixtures().join(format!("collision/{mx}_{my}.bin"));
        let bytes = std::fs::read(&path)
            .unwrap_or_else(|e| panic!("{}: {e} (a frozen fixture recording)", path.display()));
        world.insert(
            mx,
            my,
            CollisionSquare::decode(&bytes).expect("collision file decodes"),
        );
    }
    (json, world)
}

fn int(v: &Value) -> i32 {
    v.as_i64().unwrap() as i32
}

fn point(v: &Value) -> (i32, i32) {
    (int(&v[0]), int(&v[1]))
}

fn points(v: &Value) -> Option<Vec<(i32, i32)>> {
    v.as_array().map(|a| a.iter().map(point).collect())
}

fn strategy(v: &Value) -> Option<RouteStrategy> {
    let kind = v["kind"].as_str()?;
    let (x, y, width, height) = (
        int(&v["x"]),
        int(&v["y"]),
        int(&v["width"]),
        int(&v["height"]),
    );
    Some(match kind {
        "rect" => RouteStrategy::Rect {
            x,
            y,
            width,
            height,
        },
        "rectAdjacent" => RouteStrategy::RectAdjacent {
            x,
            y,
            width,
            height,
            allow_overlap: v["allowOverlap"].as_bool().unwrap(),
            allow_large_diagonal: v["allowLargeDiagonal"].as_bool().unwrap(),
            block_access: int(&v["blockAccess"]),
        },
        "rectWithinRange" => RouteStrategy::RectWithinRange {
            x,
            y,
            width,
            height,
            range: int(&v["range"]),
        },
        other => panic!("unknown strategy {other}"),
    })
}

#[test]
fn collision_flags_match_server() {
    let (json, world) = load();
    for f in json["flags"].as_array().unwrap() {
        let got = world.flag_at(int(&f["x"]), int(&f["y"]), int(&f["plane"]));
        let want = f["flag"].as_i64().map(|v| v as i32);
        assert_eq!(got, want, "flag at {f}");
    }
}

#[test]
fn npc_steps_match_server() {
    let (json, world) = load();
    for c in json["npcSteps"].as_array().unwrap() {
        let ((fx, fy), (tx, ty)) = (point(&c["from"]), point(&c["to"]));
        let got = npc_step(&world, fx, fy, tx, ty, int(&c["plane"]), int(&c["size"]));
        // Reviewed perimeter corrections override the original recording.
        let expected = c.get("perimeterStep").unwrap_or(&c["step"]);
        let want = expected.as_array().map(|_| point(expected));
        assert_eq!(got, want, "npc step {c}");
    }
}

#[test]
fn paths_match_server() {
    let (json, world) = load();
    let cases = json["paths"].as_array().unwrap();
    let mut service = PathService::new(DEFAULT_GRAPH_SIZE);
    let mut runs = 0u32;
    let start = Instant::now();
    for c in cases {
        let ((from_x, from_y), (to_x, to_y)) = (point(&c["from"]), point(&c["to"]));
        let req = PathRequest {
            from_x,
            from_y,
            plane: int(&c["plane"]),
            to_x,
            to_y,
            size: int(&c["size"]),
        };
        let route = strategy(&c["strategy"]);
        let max_steps = c["maxSteps"].as_u64().unwrap() as usize;

        let waypoints = service.find_path(&world, &req, route);
        assert_eq!(
            waypoints.as_ref().ok().cloned(),
            points(&c["waypoints"]),
            "waypoints {c}"
        );
        assert_eq!(
            waypoints.err().map(|e| e.message()),
            c["waypointsError"].as_str(),
            "{c}"
        );

        let steps = service.find_path_steps(&world, &req, max_steps, route);
        match steps {
            Ok(s) => {
                if req.size > 1 && c["stepsError"].as_str() == Some("path trace blocked") {
                    // Legacy search accepted these turn points, but its one-tile
                    // body checks rejected the trace. Expand the independently
                    // recorded turn points to verify the repaired movement path.
                    let mut expected = Vec::new();
                    let (mut x, mut y) = (from_x, from_y);
                    let turns = points(&c["waypoints"]).unwrap();
                    for &(tx, ty) in &turns {
                        while (x, y) != (tx, ty) {
                            x += (tx - x).signum();
                            y += (ty - y).signum();
                            expected.push((x, y));
                        }
                    }
                    expected.truncate(max_steps);
                    assert_eq!(s.steps, expected, "repaired trace {c}");
                    assert_eq!(s.end, turns.last().copied(), "repaired end {c}");
                    runs += 1;
                    continue;
                }
                assert_eq!(Some(s.steps), points(&c["steps"]), "steps {c}");
                assert_eq!(
                    s.end,
                    c["end"].as_array().map(|_| point(&c["end"])),
                    "end {c}"
                );
            }
            Err(e) => assert_eq!(Some(e.message()), c["stepsError"].as_str(), "{c}"),
        }
        runs += 1;
    }
    let secs = start.elapsed().as_secs_f64();
    eprintln!(
        "{runs} cases (find_path + find_path_steps) in {secs:.3}s: {:.0} cases/sec",
        f64::from(runs) / secs
    );
}
