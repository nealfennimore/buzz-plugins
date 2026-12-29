//! The parts that the programs for the GoModel gateway share.

#[path = "../../common/config.rs"]
mod config;
pub mod gateway;
mod key;
#[path = "../../common/store.rs"]
mod store;
