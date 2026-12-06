use std::collections::HashMap;
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use crate::http::HttpResponse;

#[derive(Debug, Clone)]
struct CacheEntry {
    response: HttpResponse,
    stored_at: u64,
}

/// NUT-19 in-memory response cache keyed by `(method, path, exact_body)`.
/// Only HTTP 200 responses are cached; errors (4xx/5xx) are never stored.
pub struct ResponseCache {
    pub ttl_secs: Option<u64>,
    entries: Mutex<HashMap<[u8; 32], CacheEntry>>,
}

impl ResponseCache {
    pub fn new(ttl_secs: Option<u64>) -> Self {
        Self {
            ttl_secs,
            entries: Mutex::new(HashMap::new()),
        }
    }

    pub fn cache_key(method: &str, path: &str, body: &str) -> [u8; 32] {
        let mut h = Sha256::new();
        h.update(method.as_bytes());
        h.update([0u8]);
        h.update(path.as_bytes());
        h.update([0u8]);
        h.update(body.as_bytes());
        h.finalize().into()
    }

    pub fn get(
        &self,
        method: &str,
        path: &str,
        body: &str,
        now_unix: u64,
    ) -> Option<HttpResponse> {
        let key = Self::cache_key(method, path, body);
        let mut map = self.entries.lock().expect("cache mutex poisoned");
        let entry = map.get(&key)?;
        if let Some(ttl) = self.ttl_secs {
            if now_unix.saturating_sub(entry.stored_at) > ttl {
                map.remove(&key);
                return None;
            }
        }
        Some(entry.response.clone())
    }

    /// Store `response` only if its HTTP status is 200 OK.
    pub fn put(
        &self,
        method: &str,
        path: &str,
        body: &str,
        response: &HttpResponse,
        now_unix: u64,
    ) {
        if response.status != 200 {
            return;
        }
        let key = Self::cache_key(method, path, body);
        let mut map = self.entries.lock().expect("cache mutex poisoned");
        map.insert(
            key,
            CacheEntry {
                response: response.clone(),
                stored_at: now_unix,
            },
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nut19_caches_only_200_and_expires_after_ttl() {
        let cache = ResponseCache::new(Some(60));
        let ok_resp = HttpResponse::ok_json(r#"{"signatures":[]}"#.into());
        let err_resp = HttpResponse::nut00_error(400, "Bad Request", 11001, "already spent");

        // Errors are never cached.
        cache.put("POST", "/v1/swap", r#"{"a":1}"#, &err_resp, 1000);
        assert!(cache.get("POST", "/v1/swap", r#"{"a":1}"#, 1000).is_none());

        // 200 OK is cached within TTL and evicted past TTL.
        cache.put("POST", "/v1/swap", r#"{"a":1}"#, &ok_resp, 1000);
        assert_eq!(
            cache.get("POST", "/v1/swap", r#"{"a":1}"#, 1060),
            Some(ok_resp)
        );
        assert!(cache.get("POST", "/v1/swap", r#"{"a":1}"#, 1061).is_none());
    }
}
