//! Content-authored travel classification, independent of game eligibility or effects.
use serde::{Deserialize, Serialize};
use serde_json::{Value as Json, json};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum TravelKind {
    Teleport,
    Transport,
    Traversal,
    Scripted,
}

pub(crate) fn kind(value: Option<&Json>, fallback: TravelKind) -> Result<TravelKind, String> {
    value.map_or(Ok(fallback), |v| {
        serde_json::from_value(v.clone()).map_err(|_| "Invalid travel kind".into())
    })
}

#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub(crate) struct TravelGenerations(#[serde(with = "decimal_counters")] BTreeMap<TravelKind, u64>);

// Account stores may cross a JavaScript boundary; persistence must be exact too.
mod decimal_counters {
    use super::*;
    use serde::{Deserializer, Serializer};

    pub fn serialize<S: Serializer>(
        counts: &BTreeMap<TravelKind, u64>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        counts
            .iter()
            .map(|(kind, count)| (*kind, count.to_string()))
            .collect::<BTreeMap<_, _>>()
            .serialize(serializer)
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<BTreeMap<TravelKind, u64>, D::Error> {
        BTreeMap::<TravelKind, String>::deserialize(deserializer)?
            .into_iter()
            .map(|(kind, count)| {
                let value = count.parse::<u64>().map_err(serde::de::Error::custom)?;
                if value.to_string() != count {
                    return Err(serde::de::Error::custom("Noncanonical travel generation"));
                }
                Ok((kind, value))
            })
            .collect()
    }
}

impl TravelGenerations {
    pub fn is_empty(&self) -> bool {
        self.0.is_empty()
    }
    pub fn available(&self, kind: TravelKind) -> bool {
        self.0.get(&kind).copied().unwrap_or(0) < u64::MAX
    }
    pub fn note(&mut self, kind: TravelKind) -> Result<(), String> {
        let previous = self.0.get(&kind).copied().unwrap_or(0);
        let next = previous
            .checked_add(1)
            .ok_or("Travel generation exhausted")?;
        self.0.insert(kind, next);
        Ok(())
    }
    /// Decimal strings remain exact in sandbox JavaScript beyond 2^53.
    pub fn view(&self) -> Json {
        let get = |kind| self.0.get(&kind).copied().unwrap_or(0).to_string();
        json!({"teleport":get(TravelKind::Teleport),"transport":get(TravelKind::Transport),
            "traversal":get(TravelKind::Traversal),"scripted":get(TravelKind::Scripted)})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn generations_are_exact_independent_and_never_wrap() {
        let mut history = TravelGenerations::default();
        history.note(TravelKind::Transport).unwrap();
        history
            .0
            .insert(TravelKind::Teleport, 9_007_199_254_740_992);
        history.note(TravelKind::Teleport).unwrap();
        assert_eq!(history.view()["teleport"], "9007199254740993");
        assert_eq!(history.view()["transport"], "1");
        assert_eq!(history.view()["traversal"], "0");
        assert_eq!(
            serde_json::to_value(&history).unwrap()["teleport"],
            "9007199254740993"
        );
        history.0.insert(TravelKind::Teleport, u64::MAX);
        assert!(history.note(TravelKind::Teleport).is_err());
        assert_eq!(history.0[&TravelKind::Teleport], u64::MAX);
        let restored: TravelGenerations =
            serde_json::from_value(serde_json::to_value(&history).unwrap()).unwrap();
        assert_eq!(restored, history);
    }
}
