//! `#[serde(with = "kit_core::pairs")]`: a map as a list of (key, value) pairs, for JSON
//! snapshots of maps whose keys are not strings or numbers.

use alloc::collections::BTreeMap;
use alloc::vec::Vec;

use serde::{Deserialize, Deserializer, Serialize, Serializer};

pub fn serialize<K: Serialize, V: Serialize, S: Serializer>(
    map: &BTreeMap<K, V>,
    s: S,
) -> Result<S::Ok, S::Error> {
    s.collect_seq(map.iter())
}

pub fn deserialize<'de, K, V, D>(d: D) -> Result<BTreeMap<K, V>, D::Error>
where
    K: Deserialize<'de> + Ord,
    V: Deserialize<'de>,
    D: Deserializer<'de>,
{
    Ok(Vec::<(K, V)>::deserialize(d)?.into_iter().collect())
}

/// `#[serde(with = "kit_core::pairs::nested")]`: the inner maps of a map of maps as pairs.
pub mod nested {
    use alloc::collections::BTreeMap;
    use alloc::vec::Vec;

    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<K, J, V, S>(map: &BTreeMap<K, BTreeMap<J, V>>, s: S) -> Result<S::Ok, S::Error>
    where
        K: Serialize,
        J: Serialize,
        V: Serialize,
        S: Serializer,
    {
        s.collect_seq(map.iter().map(|(k, m)| (k, m.iter().collect::<Vec<_>>())))
    }

    pub fn deserialize<'de, K, J, V, D>(d: D) -> Result<BTreeMap<K, BTreeMap<J, V>>, D::Error>
    where
        K: Deserialize<'de> + Ord,
        J: Deserialize<'de> + Ord,
        V: Deserialize<'de>,
        D: Deserializer<'de>,
    {
        let v = Vec::<(K, Vec<(J, V)>)>::deserialize(d)?;
        Ok(v.into_iter()
            .map(|(k, m)| (k, m.into_iter().collect()))
            .collect())
    }
}
