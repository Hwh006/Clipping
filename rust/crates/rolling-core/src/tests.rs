use super::dispatch;
use serde_json::{Value, json};

fn start(mode: &str) -> Value {
    dispatch(
        "start",
        json!({
            "projectId":"p","taskId":"t","sceneId":"s","runId":"r","attempt":1,
            "mode":mode, "manuscript":"中🚥，\n中🚥，", "targets":["first","next"],
        }),
    )
    .unwrap()
}

fn apply(s: &Value, e: Value) -> Result<Value, String> {
    dispatch(
        "step",
        json!({"state":s, "event":e, "attempt":s["attempt"]}),
    )
}
fn step(s: &Value, e: Value) -> Value {
    apply(s, e).unwrap()
}
fn plan() -> Value {
    json!({"type":"plan","segmentId":"first","detail":"a","text":"中🚥，\n","range":{"start":0,"end":5}})
}
fn submit() -> Value {
    json!({"type":"submit","baseline":"b","patch":{"in":0.12,"out":0.12345678912345},"evidence":["v1"]})
}
fn review(s: &Value, result: &str) -> Value {
    json!({"type":"reflect","actor":"main","reason":"ok","result":result,"fingerprint":s["proposal"]["fingerprint"]})
}
fn write(s: &Value, id: &str) -> Value {
    json!({"type":"write","operationId":id,"actor":"main","baseline":"b",
        "patch":s["proposal"]["patch"],"fingerprint":s["proposal"]["fingerprint"]})
}
fn receipt(s: &Value, result: &str) -> Value {
    json!({"type":"receipt","operationId":s["pending"]["operationId"],
        "fingerprint":s["pending"]["fingerprint"],"revision":"rev","result":result})
}
fn proposed() -> Value {
    step(&step(&start("generate"), plan()), submit())
}
fn ready(s: &Value) -> Value {
    step(s, review(s, "passed"))
}

#[test]
fn exact_utf16_cursor_only_moves_after_a_receipt() {
    let s = start("generate");
    for (start, end, text) in [
        (0, 2, "中"),
        (1, 3, "🚥"),
        (0, 4, "中🚥。"),
        (0, 0, ""),
        (0, 10, ""),
    ] {
        let mut e = plan();
        e["range"] = json!({"start":start,"end":end});
        e["text"] = json!(text);
        assert!(apply(&s, e).is_err());
    }
    let s = ready(&proposed());
    let s = step(&s, write(&s, "a"));
    assert!(apply(&s, plan()).is_err());
    assert_eq!(s["cursor"], 0);
    let s = step(&s, receipt(&s, "success"));
    assert_eq!(s["cursor"], 5);
    assert!(apply(&s, plan()).is_err());
    let s = step(
        &s,
        json!({"type":"plan","segmentId":"next","range":{"start":5,"end":9},
        "text":"中🚥，","detail":"other"}),
    );
    let s = ready(&step(&s, submit()));
    let s = step(&s, write(&s, "b"));
    let s = step(&s, receipt(&s, "success"));
    assert_eq!(s["phase"], "finalizing");
    let f = json!({"type":"finalize","operationId":"publish","baseline":"rev"});
    let s = step(&s, f.clone());
    let s = step(&s, receipt(&s, "absent"));
    assert_eq!(s["cursor"], 9);
    let s = step(&s, f);
    let s = step(&s, receipt(&s, "success"));
    assert_eq!(s["phase"], "completed");
    assert_eq!(s["receipts"].as_array().unwrap().len(), 3);
}

#[test]
fn revision_and_review_are_bound_to_the_exact_proposal() {
    let s = proposed();
    assert!(apply(&s, write(&s, "x")).is_err());
    let mut forged = review(&s, "passed");
    forged["actor"] = json!("editor");
    assert!(apply(&s, forged).is_err());
    assert!(apply(&s, review(&s, "skipped")).is_err());
    let old = review(&s, "passed");
    let s = step(&s, review(&s, "needs_evidence"));
    assert_eq!(s["phase"], "reflecting");
    let mut e = submit();
    e["evidence"] = json!(["v2"]);
    let s = step(&s, e);
    assert!(apply(&s, old.clone()).is_err());
    let s = step(&s, review(&s, "failed"));
    assert_eq!(s["phase"], "executing");
    let mut p = plan();
    p["reason"] = json!("review");
    let s = step(&s, p);
    assert_eq!(s["plan"]["revision"], 2);
    let s = step(&s, submit());
    assert!(apply(&s, old).is_err());
    let mut s = ready(&s);
    let mut w = write(&s, "a");
    w["baseline"] = json!("changed");
    assert!(apply(&s, w).is_err());
    let mut w = write(&s, "a");
    w["patch"]["out"] = json!(10);
    assert!(apply(&s, w).is_err());
    s["proposal"]["evidence"] = json!(["wrong"]);
    assert!(apply(&s, write(&s, "a")).is_err());
}

#[test]
fn recovery_never_replays_unknown_writes_or_revives_old_attempts() {
    let s = ready(&proposed());
    let w = write(&s, "a");
    let s = step(&s, w.clone());
    let s = step(&s, json!({"type":"takeover","attempt":2}));
    assert_eq!(s["phase"], "reconciling");
    assert!(
        dispatch(
            "step",
            json!({"state":s,"event":receipt(&s,"success"),"attempt":1})
        )
        .is_err()
    );
    let s = step(&s, receipt(&s, "unknown"));
    let s = step(&s, json!({"type":"pause","kind":"user","reason":"pause"}));
    let s = step(&s, json!({"type":"resume","attempt":3}));
    assert!(apply(&s, w.clone()).is_err());
    let s = step(&s, receipt(&s, "absent"));
    assert!(apply(&s, write(&s, "new-id")).is_err());
    let s = step(&s, w);
    let ack = receipt(&s, "success");
    let s = step(&s, ack.clone());
    assert_eq!(s, step(&s, ack));
    let s = step(
        &s,
        json!({"type":"pause","kind":"missing","reason":"no material"}),
    );
    assert!(apply(&s, json!({"type":"resume","attempt":4})).is_err());
    let s = step(
        &s,
        json!({"type":"resume","answer":"new footage","attempt":4}),
    );
    assert_eq!(s["cursor"], 5);
}

#[test]
fn only_equal_actual_picture_projections_skip_review() {
    let mut input = start("adjust");
    input.as_object_mut().unwrap().remove("manuscript");
    assert!(
        apply(
            &input,
            json!({"type":"plan","segmentId":"next","detail":"other"})
        )
        .is_err()
    );
    let s = step(
        &input,
        json!({"type":"plan","segmentId":"first","detail":"sound"}),
    );
    assert!(apply(&s, submit()).is_err());
    let mut e = json!({"type":"submit","baseline":"b","patch":{"volume":2},
        "beforePictures":[{"id":"a","out":5}],"afterPictures":[{"out":5,"id":"a"}]});
    let first = step(&s, e.clone());
    assert_eq!(first["reflect"]["result"], "skipped");
    let skipped = first["reflect"].clone();
    let first = step(&first, write(&first, "a"));
    let first = step(&first, receipt(&first, "success"));
    assert_eq!(first["cursor"], 1);
    assert!(first.get("reflect").is_none());
    assert_eq!(first["history"][1]["reflect"], skipped);
    assert_eq!(skipped["fingerprint"], first["receipts"][0]["fingerprint"]);
    let second = step(
        &first,
        json!({"type":"plan","segmentId":"next","detail":"mix"}),
    );
    e["afterPictures"][0]["out"] = json!(7);
    let second = step(&second, e);
    assert_eq!(second["phase"], "reflecting");
    assert!(second["history"][5].get("reflect").is_none());
    let second = ready(&second);
    let second = step(&second, write(&second, "b"));
    assert_eq!(
        step(&second, receipt(&second, "success"))["phase"],
        "completed"
    );
}

#[test]
fn renew_only_the_exhausted_counter_once_and_charge_only_dispatches() {
    let charge = |budget: &Value, name: &str, frames: u32| {
        dispatch(
            "charge",
            json!({"budget":budget,"name":name,"frames":frames}),
        )
        .unwrap()
    };
    let mut b = json!({"other":2});
    for (name, count, frames) in [
        ("get_frames", 8, 8),
        ("model", 50, 0),
        ("clip_search", 10, 0),
    ] {
        for i in 1..=count {
            let result = charge(&b, name, frames);
            assert!(result["rejected"].is_null());
            b = result["budget"].clone();
            assert_eq!(b[name], i);
            assert_eq!(b["other"], 2);
            if i == count / 2 && frames == 0 {
                assert_eq!(result["renewed"], json!([name]));
            }
            if frames > 0 && i == 4 {
                assert_eq!(result["renewed"], json!(["frames"]));
            }
            if frames > 0 && i == 5 {
                assert_eq!(result["renewed"], json!(["get_frames"]));
            }
            if i == count {
                assert_eq!(
                    result["exhausted"],
                    json!([if frames > 0 { "frames" } else { name }])
                );
            }
        }
        let rejected = charge(&b, name, frames);
        assert!(rejected["rejected"].is_string());
        assert_eq!(rejected["budget"], b);
    }
    assert!(charge(&json!({}), "get_frames", 9)["rejected"].is_string());
}
