use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

mod budget;
mod context;
mod coordinator;
#[cfg(target_arch = "wasm32")]
mod wasm;

fn digest(value: &Value) -> String {
    // serde_json maps are BTreeMaps (preserve_order is deliberately disabled).
    let bytes = serde_json::to_vec(value).expect("JSON values serialize");
    format!("{:x}", Sha256::digest(bytes))
}

fn decode<T: for<'a> Deserialize<'a>>(data: Value) -> Result<T, String> {
    serde_json::from_value(data).map_err(|err| format!("无效的剪辑参数或检查点：{err}"))
}

fn encode<T: Serialize>(value: T) -> Result<Value, String> {
    serde_json::to_value(value).map_err(|err| err.to_string())
}

pub fn dispatch(method: &str, mut request: Value) -> Result<Value, String> {
    match method {
        "context" => context::dispatch(request),
        "start" => encode(coordinator::State::start(decode(request)?)?),
        "step" => {
            let state: coordinator::State = decode(request["state"].take())?;
            let attempt = decode(request["attempt"].take())?;
            encode(state.step(attempt, request["event"].take())?)
        }
        "charge" => budget::charge(decode(request)?),
        _ => Err(format!("未知剪辑操作：{method}")),
    }
}

#[cfg(test)]
mod tests;
