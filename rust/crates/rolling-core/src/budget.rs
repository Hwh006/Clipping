use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// The caller owns a separate cumulative ledger per (task, scope, agent).
/// No charge is made for a rejected dispatch. Charges survive tool errors.
#[derive(Deserialize)]
pub(super) struct Charge {
    budget: BTreeMap<String, u32>,
    name: String,
    frames: Option<u32>,
}

pub(super) fn charge(input: Charge) -> Result<Value, String> {
    let Charge {
        mut budget,
        name,
        frames,
    } = input;
    let mut renewed = vec![];
    let mut exhausted = vec![];
    let mut rejected = None;
    let frames = frames.unwrap_or(0);
    let limit = if name == "model" { 25 } else { 5 };
    let costs = [(&*name, 1, limit), ("frames", frames, 32)];
    if name.trim().is_empty() || name == "frames" {
        return Err(format!("无效的调用类型：{name}"));
    }
    if name == "get_frames" && !(1..=8).contains(&frames) || name != "get_frames" && frames > 0 {
        rejected = Some(format!(
            "get_frames 每次可取 1 到 8 帧，收到 {name} {frames} 帧。"
        ));
    } else {
        for (key, cost, quota) in costs {
            if cost == 0 {
                continue;
            }
            let used = budget.get(key).copied().unwrap_or(0);
            let ceiling = if used < quota { quota } else { quota * 2 };
            let left = ceiling.saturating_sub(used);
            if cost > left {
                rejected = Some(format!(
                    "{key} 本轮剩余额度 {left}，申请 {cost}，累计已用 {used}。"
                ));
                if left == 0 {
                    exhausted.push(key);
                }
            }
        }
    }
    if rejected.is_none() {
        for (key, cost, quota) in costs {
            if cost == 0 {
                continue;
            }
            let used = budget.entry(key.to_owned()).or_default();
            *used += cost;
            if *used == quota {
                renewed.push(key);
            }
            if *used == quota * 2 {
                exhausted.push(key);
            }
        }
    }
    let mut result = json!({ "budget":budget, "renewed":renewed, "exhausted":exhausted });
    if let Some(message) = rejected {
        result["rejected"] = Value::String(message);
    }
    Ok(result)
}
