use std::sync::Mutex;

use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};

use crate::quotes::{MeltQuoteResponse, MintQuoteResponse};
use crate::swap::{WireBlindSignature, WireBlindSignatureDleq};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProofState {
    Unspent,
    Pending,
    Spent,
}

impl ProofState {
    pub fn as_str(self) -> &'static str {
        match self {
            ProofState::Unspent => "UNSPENT",
            ProofState::Pending => "PENDING",
            ProofState::Spent => "SPENT",
        }
    }

    fn from_db(s: &str) -> Self {
        match s {
            "PENDING" => ProofState::Pending,
            "SPENT" => ProofState::Spent,
            _ => ProofState::Unspent,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    AlreadySpent,
    AlreadyPending,
    OutputAlreadySigned,
    Db(String),
}

impl From<rusqlite::Error> for StoreError {
    fn from(e: rusqlite::Error) -> Self {
        StoreError::Db(e.to_string())
    }
}

/// Minimal SQLite-backed store tracking spent/pending Y-points and signed blinded outputs.
pub struct MintStore {
    conn: Mutex<Connection>,
}

impl MintStore {
    pub fn open_in_memory() -> Result<Self, StoreError> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn)
    }

    pub fn open_file(path: &str) -> Result<Self, StoreError> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        Self::init(conn)
    }

    fn init(conn: Connection) -> Result<Self, StoreError> {
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS proofs (
                y TEXT PRIMARY KEY,
                state TEXT NOT NULL,
                witness TEXT
            );
            CREATE TABLE IF NOT EXISTS blinded_messages (
                b_ TEXT PRIMARY KEY,
                amount INTEGER,
                keyset_id TEXT,
                c_ TEXT,
                dleq_e TEXT,
                dleq_s TEXT
            );
            CREATE TABLE IF NOT EXISTS quote_seq (
                id INTEGER PRIMARY KEY AUTOINCREMENT
            );
            CREATE TABLE IF NOT EXISTS mint_quotes (
                quote TEXT PRIMARY KEY,
                request TEXT NOT NULL,
                amount INTEGER NOT NULL,
                unit TEXT NOT NULL,
                state TEXT NOT NULL,
                amount_paid INTEGER NOT NULL,
                amount_issued INTEGER NOT NULL,
                updated_at INTEGER NOT NULL,
                expiry INTEGER NOT NULL,
                pubkey TEXT
            );
            CREATE TABLE IF NOT EXISTS melt_quotes (
                quote TEXT PRIMARY KEY,
                request TEXT NOT NULL,
                amount INTEGER NOT NULL,
                unit TEXT NOT NULL,
                fee_reserve INTEGER NOT NULL,
                state TEXT NOT NULL,
                expiry INTEGER NOT NULL,
                payment_preimage TEXT
            );",
        )?;
        Ok(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn next_quote_seq(&self) -> Result<u64, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute("INSERT INTO quote_seq DEFAULT VALUES", [])?;
        Ok(conn.last_insert_rowid() as u64)
    }

    pub fn insert_mint_quote(&self, q: &MintQuoteResponse) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "INSERT INTO mint_quotes (quote, request, amount, unit, state, amount_paid, amount_issued, updated_at, expiry, pubkey)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
            params![
                q.quote,
                q.request,
                q.amount as i64,
                q.unit,
                q.state,
                q.amount_paid as i64,
                q.amount_issued as i64,
                q.updated_at as i64,
                q.expiry as i64,
                q.pubkey
            ],
        )?;
        Ok(())
    }

    pub fn get_mint_quote(&self, quote_id: &str) -> Result<Option<MintQuoteResponse>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let row = conn
            .query_row(
                "SELECT quote, request, amount, unit, state, amount_paid, amount_issued, updated_at, expiry, pubkey
                 FROM mint_quotes WHERE quote = ?1",
                params![quote_id],
                |r| {
                    Ok(MintQuoteResponse {
                        quote: r.get(0)?,
                        request: r.get(1)?,
                        amount: r.get::<_, i64>(2)? as u64,
                        unit: r.get(3)?,
                        method: "bolt11".to_string(),
                        state: r.get(4)?,
                        amount_paid: r.get::<_, i64>(5)? as u64,
                        amount_issued: r.get::<_, i64>(6)? as u64,
                        updated_at: r.get::<_, i64>(7)? as u64,
                        expiry: r.get::<_, i64>(8)? as u64,
                        pubkey: r.get(9)?,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    /// Atomically advance `amount_issued` and claim blinded outputs `B_` for a mint quote.
    pub fn claim_mint_quote(
        &self,
        quote_id: &str,
        issue_amount: u64,
        blinded_bs: &[String],
        now_unix: u64,
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let (paid, issued): (i64, i64) = tx.query_row(
            "SELECT amount_paid, amount_issued FROM mint_quotes WHERE quote = ?1",
            params![quote_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if (issued as u64).saturating_add(issue_amount) > (paid as u64) {
            return Err(StoreError::AlreadySpent);
        }

        for b_ in blinded_bs {
            let seen: Option<i64> = tx
                .query_row("SELECT 1 FROM blinded_messages WHERE b_ = ?1", params![b_], |r| r.get(0))
                .optional()?;
            if seen.is_some() {
                return Err(StoreError::OutputAlreadySigned);
            }
        }

        let new_issued = (issued as u64) + issue_amount;
        let next_state = if new_issued >= (paid as u64) { "ISSUED" } else { "PAID" };
        tx.execute(
            "UPDATE mint_quotes SET amount_issued = ?1, state = ?2, updated_at = MAX(updated_at + 1, ?3) WHERE quote = ?4",
            params![new_issued as i64, next_state, now_unix as i64, quote_id],
        )?;
        for b_ in blinded_bs {
            tx.execute("INSERT INTO blinded_messages (b_) VALUES (?1)", params![b_])?;
        }
        tx.commit()?;
        Ok(())
    }

    pub fn insert_melt_quote(&self, q: &MeltQuoteResponse) -> Result<(), StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        conn.execute(
            "INSERT INTO melt_quotes (quote, request, amount, unit, fee_reserve, state, expiry, payment_preimage)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![
                q.quote,
                q.request,
                q.amount as i64,
                q.unit,
                q.fee_reserve as i64,
                q.state,
                q.expiry as i64,
                q.payment_preimage
            ],
        )?;
        Ok(())
    }

    pub fn get_melt_quote(&self, quote_id: &str) -> Result<Option<MeltQuoteResponse>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let row = conn
            .query_row(
                "SELECT quote, request, amount, unit, fee_reserve, state, expiry, payment_preimage
                 FROM melt_quotes WHERE quote = ?1",
                params![quote_id],
                |r| {
                    Ok(MeltQuoteResponse {
                        quote: r.get(0)?,
                        request: r.get(1)?,
                        amount: r.get::<_, i64>(2)? as u64,
                        unit: r.get(3)?,
                        method: "bolt11".to_string(),
                        fee_reserve: r.get::<_, i64>(4)? as u64,
                        state: r.get(5)?,
                        expiry: r.get::<_, i64>(6)? as u64,
                        payment_preimage: r.get(7)?,
                        change: None,
                    })
                },
            )
            .optional()?;
        Ok(row)
    }

    /// TX1 for melt: atomically set melt quote PENDING, mark input proofs PENDING, and claim blank B_s.
    pub fn reserve_melt(
        &self,
        quote_id: &str,
        ys: &[String],
        blank_bs: &[String],
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        let q_state: String = tx.query_row(
            "SELECT state FROM melt_quotes WHERE quote = ?1",
            params![quote_id],
            |r| r.get(0),
        )?;
        if q_state != "UNPAID" {
            return Err(StoreError::AlreadyPending);
        }

        for y in ys {
            let existing: Option<String> = tx
                .query_row("SELECT state FROM proofs WHERE y = ?1", params![y], |r| r.get(0))
                .optional()?;
            if let Some(state) = existing {
                return Err(match ProofState::from_db(&state) {
                    ProofState::Spent => StoreError::AlreadySpent,
                    ProofState::Pending => StoreError::AlreadyPending,
                    ProofState::Unspent => StoreError::Db(format!("unexpected UNSPENT row for {y}")),
                });
            }
        }
        for b_ in blank_bs {
            let seen: Option<i64> = tx
                .query_row("SELECT 1 FROM blinded_messages WHERE b_ = ?1", params![b_], |r| r.get(0))
                .optional()?;
            if seen.is_some() {
                return Err(StoreError::OutputAlreadySigned);
            }
        }

        tx.execute(
            "UPDATE melt_quotes SET state = 'PENDING' WHERE quote = ?1 AND state = 'UNPAID'",
            params![quote_id],
        )?;
        for y in ys {
            tx.execute(
                "INSERT INTO proofs (y, state, witness) VALUES (?1, 'PENDING', NULL)",
                params![y],
            )?;
        }
        for b_ in blank_bs {
            tx.execute("INSERT INTO blinded_messages (b_) VALUES (?1)", params![b_])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Persist blind signatures for already-claimed `B_` outputs (used by mint issuance).
    pub fn save_blind_signatures(
        &self,
        signed: &[(String, WireBlindSignature)],
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for (b_, sig) in signed {
            let (dleq_e, dleq_s) = match &sig.dleq {
                Some(d) => (Some(d.e.as_str()), Some(d.s.as_str())),
                None => (None, None),
            };
            let updated = tx.execute(
                "UPDATE blinded_messages
                 SET amount = ?1, keyset_id = ?2, c_ = ?3, dleq_e = ?4, dleq_s = ?5
                 WHERE b_ = ?6 AND c_ IS NULL",
                params![sig.amount as i64, sig.id, sig.c_blinded, dleq_e, dleq_s, b_],
            )?;
            if updated != 1 {
                return Err(StoreError::Db(format!("expected unsigned reservation for {b_}")));
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// NUT-09 lookup: return stored blind signature for each `B_` with `c_ IS NOT NULL`.
    pub fn get_blind_signatures(
        &self,
        bs: &[String],
    ) -> Result<Vec<Option<WireBlindSignature>>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut out = Vec::with_capacity(bs.len());
        for b_ in bs {
            let row: Option<(i64, String, String, Option<String>, Option<String>)> = conn
                .query_row(
                    "SELECT amount, keyset_id, c_, dleq_e, dleq_s
                     FROM blinded_messages
                     WHERE b_ = ?1 AND c_ IS NOT NULL",
                    params![b_],
                    |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
                )
                .optional()?;
            out.push(row.map(|(amount, id, c_blinded, dleq_e, dleq_s)| {
                let dleq = match (dleq_e, dleq_s) {
                    (Some(e), Some(s)) => Some(WireBlindSignatureDleq { e, s }),
                    _ => None,
                };
                WireBlindSignature {
                    amount: amount as u64,
                    id,
                    c_blinded,
                    dleq,
                }
            }));
        }
        Ok(out)
    }

    /// TX2 for melt: mark melt quote PAID with preimage, inputs SPENT (storing witnesses), and persist any change signatures.
    pub fn finalize_melt(
        &self,
        quote_id: &str,
        ys_with_witness: &[(String, Option<String>)],
        preimage: &str,
        change_signed: &[(String, WireBlindSignature)],
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let q_updated = tx.execute(
            "UPDATE melt_quotes SET state = 'PAID', payment_preimage = ?1 WHERE quote = ?2 AND state = 'PENDING'",
            params![preimage, quote_id],
        )?;
        if q_updated != 1 {
            return Err(StoreError::Db(format!("expected PENDING melt quote {quote_id}")));
        }
        for (y, witness) in ys_with_witness {
            let updated = tx.execute(
                "UPDATE proofs SET state = 'SPENT', witness = ?1 WHERE y = ?2 AND state = 'PENDING'",
                params![witness, y],
            )?;
            if updated != 1 {
                return Err(StoreError::Db(format!("expected PENDING row for {y}")));
            }
        }
        for (b_, sig) in change_signed {
            let (dleq_e, dleq_s) = match &sig.dleq {
                Some(d) => (Some(d.e.as_str()), Some(d.s.as_str())),
                None => (None, None),
            };
            let updated = tx.execute(
                "UPDATE blinded_messages
                 SET amount = ?1, keyset_id = ?2, c_ = ?3, dleq_e = ?4, dleq_s = ?5
                 WHERE b_ = ?6 AND c_ IS NULL",
                params![sig.amount as i64, sig.id, sig.c_blinded, dleq_e, dleq_s, b_],
            )?;
            if updated != 1 {
                return Err(StoreError::Db(format!("expected unsigned reservation for {b_}")));
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// TX1: Atomically verify inputs are UNSPENT and outputs are unseen, then mark inputs PENDING.
    pub fn reserve_swap(&self, ys: &[String], blinded_bs: &[String]) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;

        for y in ys {
            let existing: Option<String> = tx
                .query_row("SELECT state FROM proofs WHERE y = ?1", params![y], |row| {
                    row.get(0)
                })
                .optional()?;
            if let Some(state) = existing {
                return Err(match ProofState::from_db(&state) {
                    ProofState::Spent => StoreError::AlreadySpent,
                    ProofState::Pending => StoreError::AlreadyPending,
                    ProofState::Unspent => {
                        StoreError::Db(format!("unexpected UNSPENT row for {y}"))
                    }
                });
            }
        }

        for b_ in blinded_bs {
            let seen: Option<i64> = tx
                .query_row(
                    "SELECT 1 FROM blinded_messages WHERE b_ = ?1",
                    params![b_],
                    |row| row.get(0),
                )
                .optional()?;
            if seen.is_some() {
                return Err(StoreError::OutputAlreadySigned);
            }
        }

        for y in ys {
            tx.execute(
                "INSERT INTO proofs (y, state, witness) VALUES (?1, 'PENDING', NULL)",
                params![y],
            )?;
        }
        for b_ in blinded_bs {
            tx.execute(
                "INSERT INTO blinded_messages (b_) VALUES (?1)",
                params![b_],
            )?;
        }

        tx.commit()?;
        Ok(())
    }

    /// TX2: Atomically transition reserved PENDING proofs to SPENT (storing witnesses) and persist blind signatures.
    pub fn finalize_swap(
        &self,
        ys_with_witness: &[(String, Option<String>)],
        signed: &[(String, WireBlindSignature)],
    ) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for (y, witness) in ys_with_witness {
            let updated = tx.execute(
                "UPDATE proofs SET state = 'SPENT', witness = ?1 WHERE y = ?2 AND state = 'PENDING'",
                params![witness, y],
            )?;
            if updated != 1 {
                return Err(StoreError::Db(format!("expected PENDING row for {y}")));
            }
        }
        for (b_, sig) in signed {
            let (dleq_e, dleq_s) = match &sig.dleq {
                Some(d) => (Some(d.e.as_str()), Some(d.s.as_str())),
                None => (None, None),
            };
            let updated = tx.execute(
                "UPDATE blinded_messages
                 SET amount = ?1, keyset_id = ?2, c_ = ?3, dleq_e = ?4, dleq_s = ?5
                 WHERE b_ = ?6 AND c_ IS NULL",
                params![sig.amount as i64, sig.id, sig.c_blinded, dleq_e, dleq_s, b_],
            )?;
            if updated != 1 {
                return Err(StoreError::Db(format!("expected unsigned reservation for {b_}")));
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Compensation rollback if signing fails between TX1 and TX2.
    pub fn rollback_swap(&self, ys: &[String], blinded_bs: &[String]) -> Result<(), StoreError> {
        let mut conn = self.conn.lock().expect("store mutex poisoned");
        let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
        for y in ys {
            tx.execute(
                "DELETE FROM proofs WHERE y = ?1 AND state = 'PENDING'",
                params![y],
            )?;
        }
        for b_ in blinded_bs {
            tx.execute(
                "DELETE FROM blinded_messages WHERE b_ = ?1 AND c_ IS NULL",
                params![b_],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// NUT-07 read-only state lookup, preserving exact request order. Unknown Y -> UNSPENT.
    pub fn check_states(
        &self,
        ys: &[String],
    ) -> Result<Vec<(String, ProofState, Option<String>)>, StoreError> {
        let conn = self.conn.lock().expect("store mutex poisoned");
        let mut out = Vec::with_capacity(ys.len());
        for y in ys {
            let row: Option<(String, Option<String>)> = conn
                .query_row(
                    "SELECT state, witness FROM proofs WHERE y = ?1",
                    params![y],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            match row {
                Some((state_str, witness)) => {
                    let state = ProofState::from_db(&state_str);
                    let visible_witness = if state == ProofState::Spent {
                        witness
                    } else {
                        None
                    };
                    out.push((y.clone(), state, visible_witness));
                }
                None => out.push((y.clone(), ProofState::Unspent, None)),
            }
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pending_reservation_blocks_concurrent_swap_and_compensation_releases_it() {
        let store = MintStore::open_in_memory().expect("in-memory sqlite");
        let ys = vec!["02aa".repeat(16) + "aa"];
        let bs1 = vec!["02bb".repeat(16) + "bb"];
        let bs2 = vec!["02cc".repeat(16) + "cc"];

        // TX1 reserves Y as PENDING.
        store.reserve_swap(&ys, &bs1).expect("first reserve ok");

        // A competing swap on the same Y sees AlreadyPending (maps to 11002).
        assert_eq!(
            store.reserve_swap(&ys, &bs2),
            Err(StoreError::AlreadyPending)
        );

        // Compensating rollback deletes the PENDING row and B_ reservation.
        store.rollback_swap(&ys, &bs1).expect("rollback ok");

        // Now a subsequent swap can reserve and finalize SPENT cleanly.
        store.reserve_swap(&ys, &bs1).expect("retry reserve ok");
        let ys_w: Vec<(String, Option<String>)> = ys.iter().cloned().map(|y| (y, None)).collect();
        store.finalize_swap(&ys_w, &[]).expect("finalize ok");
        assert_eq!(
            store.reserve_swap(&ys, &bs2),
            Err(StoreError::AlreadySpent)
        );
    }
}
