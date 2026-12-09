//! Authoring a dat2 cache from a game's sources (`kit-cache-build`, docs/CACHE-AUTHORING.md):
//! the encoders of what kit-cache reads, plus models, animations, sprites, fonts, sounds,
//! interfaces and assembled CS2. Only tools and tests link it; the server reads with kit-cache.

pub mod anim;
pub mod audio;
pub mod build;
pub mod cs2;
pub mod font;
mod gltf;
pub mod hud;
pub mod idk;
pub mod interface;
mod model;
pub mod spotanim;
pub mod sprite;

pub(crate) fn invalid(msg: impl Into<String>) -> std::io::Error {
    std::io::Error::new(std::io::ErrorKind::InvalidData, msg.into())
}
