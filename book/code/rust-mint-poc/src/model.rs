use std::collections::HashSet;

use crate::http::json_escape;

/// NUT-00 BlindedMessage ("output"): sent by a wallet to request a blind signature.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlindedMessage {
    pub amount: u64,
    pub id: String,
    /// Compressed curve point hex (`B_` on the wire).
    pub b_blind: String,
}

impl BlindedMessage {
    pub fn to_json(&self) -> String {
        format!(
            r#"{{"amount":{},"id":"{}","B_":"{}"}}"#,
            self.amount,
            json_escape(&self.id),
            json_escape(&self.b_blind),
        )
    }
}

/// NUT-00 BlindSignature ("promise"): returned by the Mint after signing `B_`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BlindSignature {
    pub amount: u64,
    pub id: String,
    /// Compressed curve point hex (`C_` on the wire).
    pub c_blind: String,
}

impl BlindSignature {
    pub fn to_json(&self) -> String {
        format!(
            r#"{{"amount":{},"id":"{}","C_":"{}"}}"#,
            self.amount,
            json_escape(&self.id),
            json_escape(&self.c_blind),
        )
    }
}

/// NUT-00 Proof ("input"): an unblinded bearer ecash coin.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Proof {
    pub amount: u64,
    pub id: String,
    pub secret: String,
    /// Unblinded signature curve point hex (`C` on the wire).
    pub c: String,
}

impl Proof {
    pub fn to_json(&self) -> String {
        format!(
            r#"{{"amount":{},"id":"{}","secret":"{}","C":"{}"}}"#,
            self.amount,
            json_escape(&self.id),
            json_escape(&self.secret),
            json_escape(&self.c),
        )
    }
}

/// Logical single-mint Token container (matching NUT-00 V4's single-mint model).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Token {
    pub mint: String,
    pub unit: String,
    pub memo: Option<String>,
    pub proofs: Vec<Proof>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum TokenError {
    DuplicateSecret(String),
    ZeroAmount,
    AmountOverflow,
}

impl Token {
    pub fn new(mint: &str, unit: &str, proofs: Vec<Proof>, memo: Option<String>) -> Self {
        Self {
            mint: mint.trim_end_matches('/').to_string(),
            unit: unit.to_string(),
            memo,
            proofs,
        }
    }

    /// Sum proof amounts while rejecting zero amounts, duplicate secrets, and overflow.
    pub fn total_amount(&self) -> Result<u64, TokenError> {
        let mut seen = HashSet::with_capacity(self.proofs.len());
        let mut sum: u64 = 0;
        for proof in &self.proofs {
            if proof.amount == 0 {
                return Err(TokenError::ZeroAmount);
            }
            if !seen.insert(proof.secret.as_str()) {
                return Err(TokenError::DuplicateSecret(proof.secret.clone()));
            }
            sum = sum
                .checked_add(proof.amount)
                .ok_or(TokenError::AmountOverflow)?;
        }
        Ok(sum)
    }
}

/// Decompose `amount` into ascending power-of-two denominations (NUT-03 ordering).
pub fn split_power_of_two(amount: u64) -> Vec<u64> {
    let mut out = Vec::new();
    for bit in 0..64 {
        let denom = 1u64 << bit;
        if amount & denom != 0 {
            out.push(denom);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_proof(amount: u64, secret: &str) -> Proof {
        Proof {
            amount,
            id: "009a1f293253e41e".to_string(),
            secret: secret.to_string(),
            c: "02698c4e2b5f9534cd0687d87513c759790cf829aa5739184a3e3735471fbda904".to_string(),
        }
    }

    #[test]
    fn split_power_of_two_ascending() {
        assert_eq!(split_power_of_two(0), Vec::<u64>::new());
        assert_eq!(split_power_of_two(13), vec![1, 4, 8]);
        assert_eq!(split_power_of_two(64), vec![64]);
        assert_eq!(split_power_of_two(75), vec![1, 2, 8, 64]);
    }

    #[test]
    fn token_total_and_duplicate_rejection() {
        let token = Token::new(
            "https://mint.example///",
            "sat",
            vec![
                sample_proof(1, "sec_a"),
                sample_proof(4, "sec_b"),
                sample_proof(8, "sec_c"),
            ],
            Some("coffee".to_string()),
        );
        assert_eq!(token.mint, "https://mint.example");
        assert_eq!(token.total_amount(), Ok(13));

        let dup = Token::new(
            "https://mint.example",
            "sat",
            vec![sample_proof(8, "same_secret"), sample_proof(8, "same_secret")],
            None,
        );
        assert_eq!(
            dup.total_amount(),
            Err(TokenError::DuplicateSecret("same_secret".to_string()))
        );
    }

    #[test]
    fn wire_json_uses_nut00_field_names() {
        let bm = BlindedMessage {
            amount: 8,
            id: "009a1f293253e41e".to_string(),
            b_blind: "02abc".to_string(),
        };
        assert_eq!(
            bm.to_json(),
            r#"{"amount":8,"id":"009a1f293253e41e","B_":"02abc"}"#
        );

        let bs = BlindSignature {
            amount: 8,
            id: "009a1f293253e41e".to_string(),
            c_blind: "03def".to_string(),
        };
        assert_eq!(
            bs.to_json(),
            r#"{"amount":8,"id":"009a1f293253e41e","C_":"03def"}"#
        );

        let p = sample_proof(8, "deadbeef");
        assert!(p.to_json().contains(r#""C":"02698c4e"#));
        assert!(p.to_json().contains(r#""secret":"deadbeef""#));
    }
}
