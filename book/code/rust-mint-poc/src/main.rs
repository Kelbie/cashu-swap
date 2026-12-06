use rust_mint_poc::store::MintStore;
use rust_mint_poc::{http, MintConfig};

fn main() -> std::io::Result<()> {
    let addr = std::env::var("MINT_ADDR").unwrap_or_else(|_| "127.0.0.1:3338".to_string());
    let store = match std::env::var("MINT_DB") {
        Ok(path) => MintStore::open_file(&path).expect("open sqlite db"),
        Err(_) => MintStore::open_in_memory().expect("open in-memory sqlite db"),
    };
    http::serve(&addr, MintConfig::default(), store)
}
