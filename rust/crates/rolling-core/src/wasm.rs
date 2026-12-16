use serde_json::{Value, json};
use std::cell::RefCell;

// One synchronous call at a time per JS isolate. JS copies the input after
// prepare and reads the output after run. No Rust pointer crosses calls.
thread_local! {
    static BUFFER: RefCell<Vec<u8>> = const { RefCell::new(Vec::new()) };
}

#[unsafe(no_mangle)]
pub extern "C" fn prepare(length: usize) -> *mut u8 {
    BUFFER.with_borrow_mut(|buf| {
        buf.resize(length, 0);
        buf.as_mut_ptr()
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn size() -> usize {
    BUFFER.with_borrow(|buf| buf.len())
}

fn invoke(bytes: &[u8]) -> Result<Value, String> {
    let mut input: Value = serde_json::from_slice(bytes).map_err(|e| e.to_string())?;
    let request = input["request"].take();
    super::dispatch(input["method"].as_str().unwrap_or(""), request)
}

#[unsafe(no_mangle)]
pub extern "C" fn run() -> *const u8 {
    BUFFER.with_borrow_mut(|buf| {
        let reply = match invoke(buf) {
            Ok(value) => json!({ "value": value }),
            Err(error) => json!({ "error": error }),
        };
        buf.clear();
        serde_json::to_writer(&mut *buf, &reply).expect("serialized response");
        buf.as_ptr()
    })
}
