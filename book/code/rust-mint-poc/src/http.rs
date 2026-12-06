use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::quotes::{
    create_melt_quote_bolt11, create_mint_quote_bolt11, process_melt_bolt11, process_mint_bolt11,
    PostMeltBolt11Request, PostMeltQuoteBolt11Request, PostMintBolt11Request,
    PostMintQuoteBolt11Request,
};
use crate::restore::{process_restore, PostRestoreRequest};
use crate::store::MintStore;
use crate::swap::{process_checkstate, process_swap, PostCheckStateRequest, PostSwapRequest};
use crate::MintConfig;

const MAX_BODY_BYTES: usize = 1024 * 1024;

/// An HTTP response with status line, content type, and JSON body.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HttpResponse {
    pub status: u16,
    pub reason: &'static str,
    pub body: String,
}

impl HttpResponse {
    pub fn ok_json(body: String) -> Self {
        Self {
            status: 200,
            reason: "OK",
            body,
        }
    }

    /// NUT-00 error payload: `{"detail": ..., "code": ...}`.
    pub fn nut00_error(status: u16, reason: &'static str, code: u32, detail: &str) -> Self {
        let escaped = json_escape(detail);
        Self {
            status,
            reason,
            body: format!(r#"{{"detail":"{escaped}","code":{code}}}"#),
        }
    }

    pub fn to_wire_bytes(&self) -> Vec<u8> {
        format!(
            "HTTP/1.1 {} {}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            self.status,
            self.reason,
            self.body.len(),
            self.body
        )
        .into_bytes()
    }
}

fn info_json(config: &MintConfig) -> String {
    let motd_part = match &config.motd {
        Some(msg) => format!(r#","motd":"{}""#, json_escape(msg)),
        None => String::new(),
    };
    let now_unix = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    format!(
        r#"{{"name":"{}","pubkey":"{}","version":"{}","description":"{}"{},"time":{},"max_array_length":{},"nuts":{{"4":{{"methods":[{{"method":"bolt11","unit":"sat","description":true}}],"disabled":false}},"5":{{"methods":[{{"method":"bolt11","unit":"sat"}}],"disabled":false}},"7":{{"supported":true}},"8":{{"supported":true}},"9":{{"supported":true}},"10":{{"supported":true}},"11":{{"supported":true}},"12":{{"supported":true}},"14":{{"supported":true}},"15":{{"methods":[{{"method":"bolt11","unit":"sat"}}]}},"17":{{"supported":[{{"method":"bolt11","unit":"sat","commands":["bolt11_mint_quote","bolt11_melt_quote","proof_state"]}}]}},"19":{{"ttl":60,"cached_endpoints":[{{"method":"POST","path":"/v1/mint/bolt11"}},{{"method":"POST","path":"/v1/swap"}},{{"method":"POST","path":"/v1/melt/bolt11"}}]}},"20":{{"supported":true}}}}}}"#,
        json_escape(&config.name),
        json_escape(&config.pubkey),
        json_escape(&config.version),
        json_escape(&config.description),
        motd_part,
        now_unix,
        config.max_array_length,
    )
}

/// Pure request router — easy to unit-test without opening a socket.
pub fn route_request(
    method: &str,
    path: &str,
    body: &str,
    config: &MintConfig,
    store: &MintStore,
) -> HttpResponse {
    let clean_path = path.split('?').next().unwrap_or(path);
    match (method, clean_path) {
        ("GET", "/health") => HttpResponse::ok_json(format!(
            r#"{{"status":"ok","name":"{}","version":"{}"}}"#,
            json_escape(&config.name),
            json_escape(&config.version),
        )),
        ("GET", "/v1/info") => HttpResponse::ok_json(info_json(config)),
        ("GET", "/v1/keys") => {
            let active_entries: Vec<String> = config
                .keysets
                .iter()
                .filter(|ks| ks.active)
                .map(|ks| ks.to_keys_entry_json())
                .collect();
            HttpResponse::ok_json(format!(r#"{{"keysets":[{}]}}"#, active_entries.join(",")))
        }
        ("GET", "/v1/keysets") => {
            let entries: Vec<String> = config
                .keysets
                .iter()
                .map(|ks| ks.to_keyset_info_json())
                .collect();
            HttpResponse::ok_json(format!(r#"{{"keysets":[{}]}}"#, entries.join(",")))
        }
        ("GET", p) if p.starts_with("/v1/keys/") => {
            let requested = &p["/v1/keys/".len()..];
            if requested.is_empty() || requested.contains('/') {
                return HttpResponse::nut00_error(400, "Bad Request", 12001, "unknown keyset");
            }
            match config.keysets.iter().find(|ks| ks.id == requested) {
                Some(ks) => HttpResponse::ok_json(format!(
                    r#"{{"keysets":[{}]}}"#,
                    ks.to_keys_entry_json()
                )),
                None => HttpResponse::nut00_error(400, "Bad Request", 12001, "unknown keyset"),
            }
        }
        ("POST", "/v1/restore") => match serde_json::from_str::<PostRestoreRequest>(body) {
            Ok(req) => match process_restore(&req, config, store) {
                Ok(resp) => HttpResponse::ok_json(serde_json::to_string(&resp).expect("json")),
                Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
            },
            Err(err) => {
                HttpResponse::nut00_error(400, "Bad Request", 10000, &format!("invalid json: {err}"))
            }
        },
        ("POST", "/v1/swap") => match serde_json::from_str::<PostSwapRequest>(body) {
            Ok(req) => match process_swap(&req, config, store) {
                Ok(resp) => HttpResponse::ok_json(
                    serde_json::to_string(&resp).expect("serialize swap response"),
                ),
                Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
            },
            Err(err) => {
                HttpResponse::nut00_error(400, "Bad Request", 10000, &format!("invalid json: {err}"))
            }
        },
        ("POST", "/v1/checkstate") => match serde_json::from_str::<PostCheckStateRequest>(body) {
            Ok(req) => match process_checkstate(&req, config, store) {
                Ok(resp) => HttpResponse::ok_json(
                    serde_json::to_string(&resp).expect("serialize checkstate response"),
                ),
                Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
            },
            Err(err) => {
                HttpResponse::nut00_error(400, "Bad Request", 10000, &format!("invalid json: {err}"))
            }
        },
        ("POST", "/v1/mint/quote/bolt11") => {
            match serde_json::from_str::<PostMintQuoteBolt11Request>(body) {
                Ok(req) => match create_mint_quote_bolt11(&req, config, store) {
                    Ok(resp) => HttpResponse::ok_json(serde_json::to_string(&resp).expect("json")),
                    Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
                },
                Err(err) => HttpResponse::nut00_error(
                    400,
                    "Bad Request",
                    10000,
                    &format!("invalid json: {err}"),
                ),
            }
        }
        ("GET", p) if p.starts_with("/v1/mint/quote/bolt11/") => {
            let quote_id = &p["/v1/mint/quote/bolt11/".len()..];
            match store.get_mint_quote(quote_id) {
                Ok(Some(q)) => HttpResponse::ok_json(serde_json::to_string(&q).expect("json")),
                Ok(None) => HttpResponse::nut00_error(400, "Bad Request", 20001, "unknown quote"),
                Err(e) => HttpResponse::nut00_error(500, "Internal Server Error", 10000, &format!("{e:?}")),
            }
        }
        ("POST", "/v1/mint/bolt11") => match serde_json::from_str::<PostMintBolt11Request>(body) {
            Ok(req) => match process_mint_bolt11(&req, config, store) {
                Ok(resp) => HttpResponse::ok_json(serde_json::to_string(&resp).expect("json")),
                Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
            },
            Err(err) => {
                HttpResponse::nut00_error(400, "Bad Request", 10000, &format!("invalid json: {err}"))
            }
        },
        ("POST", "/v1/melt/quote/bolt11") => {
            match serde_json::from_str::<PostMeltQuoteBolt11Request>(body) {
                Ok(req) => match create_melt_quote_bolt11(&req, config, store) {
                    Ok(resp) => HttpResponse::ok_json(serde_json::to_string(&resp).expect("json")),
                    Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
                },
                Err(err) => HttpResponse::nut00_error(
                    400,
                    "Bad Request",
                    10000,
                    &format!("invalid json: {err}"),
                ),
            }
        }
        ("GET", p) if p.starts_with("/v1/melt/quote/bolt11/") => {
            let quote_id = &p["/v1/melt/quote/bolt11/".len()..];
            match store.get_melt_quote(quote_id) {
                Ok(Some(q)) => HttpResponse::ok_json(serde_json::to_string(&q).expect("json")),
                Ok(None) => HttpResponse::nut00_error(400, "Bad Request", 20001, "unknown quote"),
                Err(e) => HttpResponse::nut00_error(500, "Internal Server Error", 10000, &format!("{e:?}")),
            }
        }
        ("POST", "/v1/melt/bolt11") => match serde_json::from_str::<PostMeltBolt11Request>(body) {
            Ok(req) => match process_melt_bolt11(&req, config, store) {
                Ok(resp) => HttpResponse::ok_json(serde_json::to_string(&resp).expect("json")),
                Err(err) => HttpResponse::nut00_error(400, "Bad Request", err.code, &err.detail),
            },
            Err(err) => {
                HttpResponse::nut00_error(400, "Bad Request", 10000, &format!("invalid json: {err}"))
            }
        },
        _ => HttpResponse::nut00_error(404, "Not Found", 10000, "route not found"),
    }
}

/// Handle a single TCP connection carrying one HTTP/1.1 request (GET or POST with Content-Length).
pub fn handle_connection(
    mut stream: TcpStream,
    config: &MintConfig,
    store: &MintStore,
) -> std::io::Result<()> {
    let mut reader = BufReader::new(stream.try_clone()?);
    let mut request_line = String::new();
    if reader.read_line(&mut request_line)? == 0 {
        return Ok(());
    }

    let mut content_length: usize = 0;
    let mut header_line = String::new();
    loop {
        header_line.clear();
        let bytes = reader.read_line(&mut header_line)?;
        if bytes == 0 || header_line == "\r\n" || header_line == "\n" {
            break;
        }
        if let Some((name, val)) = header_line.split_once(':') {
            if name.trim().eq_ignore_ascii_case("content-length") {
                if let Ok(len) = val.trim().parse::<usize>() {
                    content_length = len;
                }
            }
        }
    }

    let body = if content_length > MAX_BODY_BYTES {
        let resp = HttpResponse::nut00_error(413, "Payload Too Large", 10000, "body too large");
        stream.write_all(&resp.to_wire_bytes())?;
        return stream.flush();
    } else if content_length > 0 {
        let mut buf = vec![0u8; content_length];
        reader.read_exact(&mut buf)?;
        String::from_utf8_lossy(&buf).into_owned()
    } else {
        String::new()
    };

    let mut parts = request_line.split_whitespace();
    let response = match (parts.next(), parts.next()) {
        (Some(method), Some(path)) => route_request(method, path, &body, config, store),
        _ => HttpResponse::nut00_error(400, "Bad Request", 10000, "malformed request line"),
    };

    stream.write_all(&response.to_wire_bytes())?;
    stream.flush()
}

/// Bind `addr` and serve requests synchronously until the listener stops.
pub fn serve(addr: &str, config: MintConfig, store: MintStore) -> std::io::Result<()> {
    let listener = TcpListener::bind(addr)?;
    eprintln!("rust-mint-poc listening on http://{}", listener.local_addr()?);
    for stream in listener.incoming() {
        match stream {
            Ok(conn) => {
                if let Err(err) = handle_connection(conn, &config, &store) {
                    eprintln!("connection error: {err}");
                }
            }
            Err(err) => eprintln!("accept error: {err}"),
        }
    }
    Ok(())
}

pub(crate) fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '"' => out.push_str(r#"\""#),
            '\\' => out.push_str(r#"\\"#),
            '\n' => out.push_str(r#"\n"#),
            '\r' => out.push_str(r#"\r"#),
            '\t' => out.push_str(r#"\t"#),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;

    #[test]
    fn route_health_info_keysets_and_checkstate() {
        let mut cfg = MintConfig::default();
        let store = MintStore::open_in_memory().expect("sqlite");
        let first_id = cfg.keysets[0].id.clone();

        let health = route_request("GET", "/health", "", &cfg, &store);
        assert_eq!(health.status, 200);
        assert!(health.body.contains(r#""status":"ok""#));

        let info = route_request("GET", "/v1/info", "", &cfg, &store);
        assert_eq!(info.status, 200);
        assert!(info.body.contains(r#""name":"mastering-cashu-mint""#));
        assert!(info.body.contains(r#""max_array_length":1000"#));
        assert!(info.body.contains(r#""7":{"supported":true}"#));
        assert!(info.body.contains(r#""12":{"supported":true}"#));

        // Rotate keyset with a distinct seed: first becomes inactive, second becomes active.
        let second_id =
            cfg.rotate_keyset(b"mastering-cashu-seed-v2", "sat", 16, 200, Some(2059210353));

        // GET /v1/keys returns active keysets only.
        let keys_res = route_request("GET", "/v1/keys", "", &cfg, &store);
        assert_eq!(keys_res.status, 200);
        assert!(keys_res.body.contains(&second_id));
        assert!(!keys_res.body.contains(&first_id));

        // GET /v1/keysets returns both active and inactive metadata without keys.
        let keysets_res = route_request("GET", "/v1/keysets", "", &cfg, &store);
        assert_eq!(keysets_res.status, 200);
        assert!(keysets_res.body.contains(&first_id));
        assert!(keysets_res.body.contains(&second_id));
        assert!(!keysets_res.body.contains(r#""keys""#));

        // GET /v1/keys/{id} matches full keyset IDs (active or inactive) and rejects short prefixes.
        let by_id = route_request("GET", &format!("/v1/keys/{first_id}"), "", &cfg, &store);
        assert_eq!(by_id.status, 200);
        assert!(by_id.body.contains(r#""active":false"#));
        assert!(by_id.body.contains(r#""keys":{"1":"#));

        let by_short = route_request(
            "GET",
            &format!("/v1/keys/{}", &second_id[..16]),
            "",
            &cfg,
            &store,
        );
        assert_eq!(by_short.status, 400);
        assert!(by_short.body.contains(r#""code":12001"#));

        let check = route_request(
            "POST",
            "/v1/checkstate",
            r#"{"Ys":["02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]}"#,
            &cfg,
            &store,
        );
        assert_eq!(check.status, 200);
        assert!(check.body.contains(r#""state":"UNSPENT""#));

        let unknown = route_request("GET", "/v1/keys/01deadbeef", "", &cfg, &store);
        assert_eq!(unknown.status, 400);
        assert!(unknown.body.contains(r#""code":12001"#));

        let missing = route_request("GET", "/v1/nope", "", &cfg, &store);
        assert_eq!(missing.status, 404);
        assert!(missing.body.contains(r#""code":10000"#));
    }

    #[test]
    fn tcp_roundtrip_health_endpoint() {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind ephemeral port");
        let addr = listener.local_addr().expect("local addr");
        let cfg = MintConfig::default();
        let store = MintStore::open_in_memory().expect("sqlite");

        let server = thread::spawn(move || {
            let (stream, _) = listener.accept().expect("accept");
            handle_connection(stream, &cfg, &store).expect("handle connection");
        });

        let mut client = TcpStream::connect(addr).expect("connect");
        client
            .write_all(b"GET /health HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .expect("write request");

        let mut raw = String::new();
        client.read_to_string(&mut raw).expect("read response");
        server.join().expect("server thread");

        assert!(raw.starts_with("HTTP/1.1 200 OK\r\n"));
        assert!(raw.contains(r#""status":"ok""#));
    }
}
