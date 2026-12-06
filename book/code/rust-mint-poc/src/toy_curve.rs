/// A toy Weierstrass elliptic curve `y^2 = x^3 + b (mod p)` (same equation as secp256k1 when b = 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ToyCurve {
    pub p: u64,
    pub b: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Point {
    Infinity,
    Coords { x: u64, y: u64 },
}

/// Modular exponentiation: `base^exp mod m`.
pub fn mod_pow(mut base: u128, mut exp: u128, m: u128) -> u128 {
    let mut acc = 1u128;
    base %= m;
    while exp > 0 {
        if exp & 1 == 1 {
            acc = (acc * base) % m;
        }
        base = (base * base) % m;
        exp >>= 1;
    }
    acc
}

/// Modular inverse `a^(-1) mod p` for prime `p` via Fermat's Little Theorem (`a^(p-2) mod p`).
pub fn mod_inv(a: u64, p: u64) -> Option<u64> {
    let a = a % p;
    if a == 0 {
        return None;
    }
    Some(mod_pow(a as u128, (p - 2) as u128, p as u128) as u64)
}

impl ToyCurve {
    /// Toy secp256k1: `y^2 = x^3 + 7 (mod 43)` (prime group order `n = 31`).
    pub const TOY_SECP: Self = Self { p: 43, b: 7 };

    pub fn is_on_curve(&self, pt: Point) -> bool {
        match pt {
            Point::Infinity => true,
            Point::Coords { x, y } => {
                let p = self.p as u128;
                let lhs = ((y as u128) * (y as u128)) % p;
                let rhs = ((x as u128).pow(3) + self.b as u128) % p;
                lhs == rhs
            }
        }
    }

    pub fn negate(&self, pt: Point) -> Point {
        match pt {
            Point::Infinity => Point::Infinity,
            Point::Coords { x, y } => Point::Coords {
                x,
                y: (self.p - (y % self.p)) % self.p,
            },
        }
    }

    pub fn add(&self, a: Point, b: Point) -> Point {
        let p = self.p as u128;
        match (a, b) {
            (Point::Infinity, q) | (q, Point::Infinity) => q,
            (Point::Coords { x: x1, y: y1 }, Point::Coords { x: x2, y: y2 }) => {
                if x1 == x2 && (y1 + y2) % self.p == 0 {
                    return Point::Infinity;
                }
                let lambda = if x1 == x2 && y1 == y2 {
                    let num = (3 * (x1 as u128) * (x1 as u128)) % p;
                    let den = (2 * (y1 as u128)) % p;
                    let inv = match mod_inv(den as u64, self.p) {
                        Some(v) => v as u128,
                        None => return Point::Infinity,
                    };
                    (num * inv) % p
                } else {
                    let num = (y2 as u128 + p - y1 as u128) % p;
                    let den = (x2 as u128 + p - x1 as u128) % p;
                    let inv = mod_inv(den as u64, self.p).expect("x1 != x2 implies invertible") as u128;
                    (num * inv) % p
                };
                let x3 = (lambda * lambda + 2 * p - x1 as u128 - x2 as u128) % p;
                let y3 = (lambda * (x1 as u128 + p - x3) + p - y1 as u128) % p;
                Point::Coords {
                    x: x3 as u64,
                    y: y3 as u64,
                }
            }
        }
    }

    /// Double-and-add scalar multiplication: `k · pt`.
    pub fn scalar_mul(&self, mut k: u64, pt: Point) -> Point {
        let mut acc = Point::Infinity;
        let mut base = pt;
        while k > 0 {
            if k & 1 == 1 {
                acc = self.add(acc, base);
            }
            base = self.add(base, base);
            k >>= 1;
        }
        acc
    }

    /// SEC1-style compressed encoding: `(0x02 if y even else 0x03, x)`.
    pub fn compress(&self, pt: Point) -> Option<(u8, u64)> {
        match pt {
            Point::Infinity => None,
            Point::Coords { x, y } => Some((if y % 2 == 0 { 0x02 } else { 0x03 }, x)),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn toy_secp_doubling_and_order() {
        let curve = ToyCurve::TOY_SECP;
        let g = Point::Coords { x: 2, y: 12 };
        assert!(curve.is_on_curve(g));
        assert_eq!(curve.add(g, g), Point::Coords { x: 7, y: 7 });
        assert_eq!(curve.scalar_mul(7, g), Point::Coords { x: 25, y: 18 });
        assert_eq!(curve.scalar_mul(31, g), Point::Infinity);
        assert_eq!(curve.compress(g), Some((0x02, 2)));
        assert_eq!(curve.compress(Point::Coords { x: 7, y: 7 }), Some((0x03, 7)));
    }

    #[test]
    fn toy_curve_bdhke_roundtrip() {
        let curve = ToyCurve::TOY_SECP;
        let g = Point::Coords { x: 2, y: 12 };
        let k = 7;
        let cap_k = curve.scalar_mul(k, g);
        let y = Point::Coords { x: 12, y: 12 };
        let r = 3;

        let b_blind = curve.add(y, curve.scalar_mul(r, g));
        let c_blind = curve.scalar_mul(k, b_blind);
        let c = curve.add(c_blind, curve.negate(curve.scalar_mul(r, cap_k)));
        let expected = curve.scalar_mul(k, y);

        assert_eq!(b_blind, Point::Coords { x: 32, y: 40 });
        assert_eq!(c_blind, Point::Coords { x: 29, y: 12 });
        assert_eq!(c, Point::Coords { x: 21, y: 18 });
        assert_eq!(c, expected);
    }
}
