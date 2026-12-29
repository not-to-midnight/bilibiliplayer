#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod api;
mod app;
mod model;
mod player;

fn main() -> eframe::Result<()> {
    app::run()
}
