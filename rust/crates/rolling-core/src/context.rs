//! Selection runs on metadata and never receives image pixels, permissions to
//! execute tools, or a mutable reference to the production or agent session.
use crate::decode;
use serde::Deserialize;
use serde_json::{Value, json};

fn rows(value: &Value) -> &[Value] {
    value.as_array().map(Vec::as_slice).unwrap_or_default()
}

fn time_matches(item: &Value, filter: &Value) -> bool {
    let point = item["frameAtSec"].as_f64();
    let from = filter["sourceIn"].as_f64();
    let to = filter["sourceOut"].as_f64();
    from.is_none_or(|s| {
        point.map_or_else(
            || item["sourceOut"].as_f64().is_some_and(|t| t > s),
            |t| t >= s,
        )
    }) && to.is_none_or(|e| {
        point
            .or_else(|| item["sourceIn"].as_f64())
            .is_some_and(|t| t < e)
    })
}

fn matches_source(item: &Value, filter: &Value) -> bool {
    filter["assetId"].is_null() || filter["assetId"] == item["assetId"]
}

fn matches_range(item: &Value, filter: &Value) -> bool {
    (filter["candidateId"].is_null() || filter["candidateId"] == item["rangeId"])
        && time_matches(item, filter)
}

fn search(req: &Value) -> Value {
    let q = &req["query"];
    let keyword = q["keyword"].as_str().unwrap_or_default().to_lowercase();
    let matching: Vec<_> = rows(&req["index"])
        .iter()
        .filter(|item| {
            ["planId", "targetId", "tool"]
                .iter()
                .all(|k| q[k].is_null() || q[k] == item[k])
                && (keyword.is_empty() || item.to_string().to_lowercase().contains(&keyword))
                && (["assetId", "sourceIn", "sourceOut", "candidateId"]
                    .iter()
                    .all(|k| q[k].is_null())
                    || rows(&item["sources"])
                        .iter()
                        .any(|source| matches_source(source, q) && matches_range(source, q)))
        })
        .map(|item| {
            let mut result = item.clone();
            if let Some(sources) = result["sources"].as_array_mut() {
                sources.retain(|source| matches_source(source, q) && matches_range(source, q));
                let n = sources.len();
                sources.truncate(8);
                if n > 8 {
                    result["matchingRanges"] = json!(n);
                }
            }
            result
        })
        .collect();
    page(matching, q, "results")
}

fn page(records: Vec<Value>, q: &Value, field: &str) -> Value {
    let start = q["offset"].as_u64().unwrap_or(0).min(records.len() as u64) as usize;
    let count = q["limit"].as_u64().unwrap_or(8).clamp(1, 16) as usize;
    let end = (start + count).min(records.len());
    let mut page = json!({field:&records[start..end]});
    if end < records.len() {
        page["nextOffset"] = json!(end);
    }
    page
}

fn read(mut value: Value, q: &Value) -> Value {
    if let Some(fields) = q["fields"].as_array()
        && let Some(obj) = value.as_object_mut()
    {
        obj.retain(|key, _| fields.iter().any(|f| f == key));
    }
    if value["candidates"].is_array() {
        let mut candidates = vec![];
        for item in rows(&value["candidates"])
            .iter()
            .filter(|row| matches_source(row, q))
        {
            let mut candidate = item.clone();
            if let Some(ranges) = candidate["ranges"].as_array_mut() {
                ranges.retain(|range| matches_range(range, q));
                if ranges.is_empty()
                    && ["sourceIn", "sourceOut", "candidateId"]
                        .iter()
                        .any(|k| !q[k].is_null())
                {
                    continue;
                }
            }
            candidates.push(candidate);
        }
        let page = page(candidates, q, "candidates");
        value
            .as_object_mut()
            .unwrap()
            .extend(page.as_object().unwrap().clone());
    }
    if value["frames"].is_array() {
        let frames = rows(&value["frames"])
            .iter()
            .filter(|row| matches_source(row, q) && time_matches(row, q))
            .cloned()
            .collect();
        let page = page(frames, q, "frames");
        value
            .as_object_mut()
            .unwrap()
            .extend(page.as_object().unwrap().clone());
        value["newImageIds"] = Value::Array(
            rows(&value["frames"])
                .iter()
                .map(|f| f["id"].clone())
                .collect(),
        );
    } else if let Some(obj) = value.as_object_mut() {
        obj.remove("newImageIds");
    }
    value
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Group {
    call_ids: Vec<String>,
    doc_ids: Vec<String>,
    facts: Vec<String>,
    decision: String,
    chars: usize,
    tokens: usize,
    saved: bool,
    paired: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct History {
    groups: Vec<Group>,
    retained: Vec<String>,
    window: usize,
    required: usize,
    history_limit: usize,
    boundary: bool,
}

fn assemble(input: History) -> Value {
    let mut summaries = vec![];
    let available = input
        .history_limit
        .min(input.window.saturating_sub(input.required));
    let history: usize = input.groups.iter().map(|g| g.tokens).sum();
    let mut estimated = input.required + history;
    if history > available || input.boundary {
        for group in input.groups {
            if !group.saved
                || !group.paired
                || group.decision.trim().is_empty()
                || group.call_ids.is_empty()
                || group.call_ids.len() != group.doc_ids.len()
                || group.facts.len() != group.doc_ids.len()
                || group.doc_ids.iter().any(|id| input.retained.contains(id))
            {
                continue;
            }
            let summary = json!({"coveredEventIds":group.call_ids, "sources":group.doc_ids,
                "observations":group.facts, "decision":group.decision});
            let content = summary.to_string();
            let chars = content.encode_utf16().count();
            let cost = content.len().div_ceil(2) + 16;
            if chars + 64 >= group.chars || cost >= group.tokens {
                continue;
            }
            estimated = estimated - group.tokens + cost;
            summaries.push(summary);
        }
    }
    json!({"summaries":summaries, "estimated":estimated, "shortfall":estimated.saturating_sub(input.window)})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn protect_incomplete_unresolved_and_unsaved_groups() {
        let group = |id: &str| {
            json!({"callIds":[id],"docIds":[id],"facts":["取帧 0..6s"],
            "decision":"仍在对位，排除本区间。", "chars":2000,"tokens":1000,"saved":true,"paired":true})
        };
        let mut request = json!({"op":"assemble","required":500,"window":12000,"historyLimit":1000,"boundary":false,
            "groups":[group("A"), group("B"), group("C"),group("D"),group("E")],"retained":["D"]});
        request["groups"][0]["paired"] = json!(false);
        request["groups"][1]["saved"] = json!(false);
        request["groups"][2]["decision"] = json!("");
        let first = dispatch(request.clone()).unwrap();
        assert_eq!(rows(&first["summaries"]).len(), 1);
        assert_eq!(first["summaries"][0]["coveredEventIds"], json!(["E"]));
        request["retained"] = json!([]);
        request["window"] = json!(200);
        let second = dispatch(request).unwrap();
        assert_eq!(rows(&second["summaries"]).len(), 2);
        assert!(second["shortfall"].as_u64().unwrap() > 300);
        assert_eq!(second["summaries"][1], first["summaries"][0]);
    }

    #[test]
    fn selection_respects_half_open_intervals_and_preserves_frame_order() {
        let data = json!({"op":"read","query":{"sourceIn":1,"sourceOut":4,"fields":["frames"]},
            "value":{"frames":[{"id":9,"frameAtSec":2},{"id":3,"frameAtSec":1},{"id":7,"frameAtSec":4}],
            "sourceName":"C01"}});
        let result = dispatch(data).unwrap();
        assert_eq!(result["newImageIds"], json!([9, 3]));
        assert!(result.get("sourceName").is_none());
        let invalid = json!({"op":"search","query":{"sourceIn":4,"sourceOut":4}});
        assert!(dispatch(invalid).is_err());
    }
}

pub fn dispatch(mut request: Value) -> Result<Value, String> {
    let q = &request["query"];
    if q["sourceIn"]
        .as_f64()
        .zip(q["sourceOut"].as_f64())
        .is_some_and(|(s, e)| e <= s)
    {
        return Err("回查结束时码必须大于起点。".into());
    }
    match request["op"].as_str() {
        Some("search") => Ok(search(&request)),
        Some("read") => Ok(read(request["value"].take(), &request["query"])),
        Some("assemble") => Ok(assemble(decode(request)?)),
        _ => Err("未知上下文操作".into()),
    }
}
