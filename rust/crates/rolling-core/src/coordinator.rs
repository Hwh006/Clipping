use super::{decode, digest};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const FORMAT: &str = "rolling-v3.6.2";

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Generate,
    Adjust,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Input {
    project_id: String,
    scene_id: String,
    task_id: String,
    run_id: String,
    attempt: u32,
    mode: Mode,
    #[serde(skip_serializing_if = "Option::is_none")]
    manuscript: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    copy_revision: Option<u32>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    targets: Vec<String>,
}

#[derive(Serialize, Deserialize, Clone, Copy, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
enum Phase {
    Planning,
    Executing,
    Reflecting,
    Ready,
    Writing,
    Reconciling,
    Waiting,
    Finalizing,
    Completed,
}
use Phase::*;

#[derive(Serialize, Deserialize)]
struct TextRange {
    start: usize,
    end: usize,
}

/// JavaScript stores offsets in UTF-16 code units. Only Unicode scalar
/// boundaries can be converted to byte offsets (never split a surrogate).
fn byte_offset(text: &str, utf16: usize) -> Result<usize, String> {
    let mut units = 0;
    for (byte, c) in text.char_indices() {
        if units == utf16 {
            return Ok(byte);
        }
        units += c.len_utf16();
        if units > utf16 {
            break;
        }
    }
    if units == utf16 {
        return Ok(text.len());
    }
    Err(format!("UTF-16 偏移 {utf16} 超出原文或位于字符内部。"))
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Scope {
    segment_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    range: Option<TextRange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
    detail: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    reason: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Plan {
    id: String,
    revision: u32,
    #[serde(flatten)]
    scope: Scope,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Patch {
    baseline: String,
    patch: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    before_pictures: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    after_pictures: Option<Vec<Value>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    evidence: Option<Value>,
}

impl Patch {
    fn visual(&self, mode: &Mode) -> Result<bool, String> {
        if self.baseline.trim().is_empty() || self.patch.is_null() {
            return Err("需要实际待写内容与时间线基线。".into());
        }
        match mode {
            Mode::Generate => Ok(true),
            Mode::Adjust => match (&self.before_pictures, &self.after_pictures) {
                (Some(before), Some(after)) => Ok(before != after),
                _ => Err("调整需要实际补丁前后的画面清单。".into()),
            },
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Proposal {
    id: usize,
    #[serde(flatten)]
    content: Patch,
    visual: bool,
    fingerprint: String,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Verdict {
    Passed,
    Failed,
    NeedsEvidence,
    Skipped,
}

#[derive(Serialize, Deserialize)]
struct Reflect {
    actor: String,
    fingerprint: String,
    result: Verdict,
    reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    evidence: Option<Value>,
}

#[derive(Serialize, Deserialize)]
struct Review {
    attempt: u32,
    #[serde(flatten)]
    decision: Reflect,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Intent {
    operation_id: String,
    fingerprint: String,
    baseline: String,
    #[serde(rename = "final")]
    publication: bool,
    attempt: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    #[serde(flatten)]
    intent: Intent,
    revision: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    segment_id: Option<String>,
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Outcome {
    Success,
    Unknown,
    Absent,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
enum PauseKind {
    User,
    Missing,
    Blocked,
    Timeout,
    Budget,
}

#[derive(Serialize, Deserialize)]
struct Wait {
    kind: PauseKind,
    reason: String,
    from: Phase,
}

#[derive(Deserialize)]
#[serde(
    tag = "type",
    rename_all = "lowercase",
    rename_all_fields = "camelCase"
)]
enum Event {
    Plan(Scope),
    Submit(Patch),
    Reflect(Reflect),
    Write {
        actor: String,
        operation_id: String,
        fingerprint: String,
        baseline: String,
        patch: Value,
    },
    Withdraw {
        reason: String,
    },
    Receipt {
        operation_id: String,
        fingerprint: String,
        result: Outcome,
        revision: Option<String>,
    },
    Finalize {
        operation_id: String,
        baseline: String,
    },
    Pause {
        kind: PauseKind,
        reason: String,
    },
    Resume {
        answer: Option<String>,
        attempt: u32,
    },
    Takeover {
        attempt: u32,
    },
}

#[derive(Serialize, Deserialize)]
pub(super) struct State {
    format: String,
    #[serde(flatten)]
    input: Input,
    phase: Phase,
    cursor: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    plan: Option<Plan>,
    #[serde(skip_serializing_if = "Option::is_none")]
    proposal: Option<Proposal>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reflect: Option<Review>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pending: Option<Intent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry: Option<Intent>,
    #[serde(skip_serializing_if = "Option::is_none")]
    wait: Option<Wait>,
    receipts: Vec<Receipt>,
    history: Vec<Value>,
}

impl State {
    pub(super) fn start(input: Input) -> Result<Self, String> {
        if [
            &input.project_id,
            &input.task_id,
            &input.run_id,
            &input.scene_id,
        ]
        .iter()
        .any(|id| id.trim().is_empty())
        {
            return Err("需要项目、场景、任务和运行身份。".into());
        }
        match input.mode {
            Mode::Generate if input.manuscript.as_deref().is_none_or(str::is_empty) => {
                return Err("生成需要有效采用稿。".into());
            }
            Mode::Adjust
                if input.targets.is_empty()
                    || input.targets.iter().any(|id| id.trim().is_empty()) =>
            {
                return Err("调整需要已授权的实际目标范围。".into());
            }
            _ => {}
        }
        Ok(Self {
            format: FORMAT.into(),
            input,
            phase: Planning,
            cursor: 0,
            plan: None,
            proposal: None,
            reflect: None,
            pending: None,
            retry: None,
            wait: None,
            receipts: Vec::new(),
            history: Vec::new(),
        })
    }

    fn plan(&mut self, scope: Scope) -> Result<(), String> {
        if scope.segment_id.trim().is_empty() || scope.detail.is_null() {
            return Err("Plan 缺少当前范围或目标。".into());
        }
        match self.input.mode {
            Mode::Generate => {
                let range = scope.range.as_ref().ok_or("生成缺少原文范围。")?;
                if range.start != self.cursor {
                    return Err(format!(
                        "当前原文游标为 {}，收到起点 {}。",
                        self.cursor, range.start
                    ));
                }
                if self
                    .receipts
                    .iter()
                    .any(|r| r.segment_id.as_ref() == Some(&scope.segment_id))
                {
                    return Err(format!("不能改写已完成段 {}。", scope.segment_id));
                }
            }
            Mode::Adjust => {
                if self.input.targets.get(self.cursor) != Some(&scope.segment_id) {
                    return Err(format!(
                        "目标 {} 不在当前授权调整范围内。",
                        scope.segment_id
                    ));
                }
            }
        }
        if let Some(range) = &scope.range {
            let text = self
                .input
                .manuscript
                .as_deref()
                .ok_or("原文范围缺少稿件。")?;
            if range.end <= range.start {
                return Err(format!(
                    "原文范围 {}..{} 为空或反向。",
                    range.start, range.end
                ));
            }
            let start = byte_offset(text, range.start)?;
            let end = byte_offset(text, range.end)?;
            if scope.text.as_deref() != Some(&text[start..end]) {
                return Err(format!(
                    "原文范围 {}..{} 与采用稿不符。",
                    range.start, range.end
                ));
            }
        }
        let revision = if let Some(prior) = &self.plan {
            if prior.scope.segment_id != scope.segment_id {
                return Err(format!(
                    "修订应沿用当前范围身份 {}。",
                    prior.scope.segment_id
                ));
            }
            if scope.reason.as_deref().is_none_or(|s| s.trim().is_empty()) {
                return Err("修订当前 Plan 需要原因。".into());
            }
            prior.revision.checked_add(1).ok_or("Plan 修订号越界。")?
        } else {
            1
        };
        let id = format!("{}:{}:{}", self.input.run_id, self.cursor, scope.segment_id);
        self.plan = Some(Plan {
            id,
            revision,
            scope,
        });
        self.discard_proposal();
        Ok(())
    }

    fn discard_proposal(&mut self) {
        self.proposal = None;
        self.reflect = None;
        self.retry = None;
        self.phase = Executing;
    }

    // Attempts are checked on receipt, independently of the fingerprint.
    // A new owner can finish an unchanged approved proposal after recovery.
    fn fingerprint(&self, id: usize, content: &Patch, visual: bool) -> String {
        let i = &self.input;
        digest(&json!({
            "project": i.project_id, "task": i.task_id, "run": i.run_id, "scene": i.scene_id,
            "mode": i.mode, "copy": i.copy_revision, "text": i.manuscript, "targets": i.targets,
            "cursor": self.cursor, "plan": self.plan, "id": id, "content": content, "visual": visual,
        }))
    }

    fn submit(&mut self, content: Patch) -> Result<(), String> {
        if self.plan.is_none() {
            return Err("方案没有对应 Plan。".into());
        }
        let visual = content.visual(&self.input.mode)?;
        let id = self.history.len();
        let fingerprint = self.fingerprint(id, &content, visual);
        self.reflect = (!visual).then(|| Review {
            attempt: self.input.attempt,
            decision: Reflect {
                actor: "runtime".into(),
                result: Verdict::Skipped,
                reason: "实际调整前后的画面未改变，未执行画面质检。".into(),
                fingerprint: fingerprint.clone(),
                evidence: None,
            },
        });
        self.proposal = Some(Proposal {
            id,
            content,
            visual,
            fingerprint,
        });
        self.phase = if visual { Reflecting } else { Ready };
        Ok(())
    }

    fn verify_proposal(&self, fingerprint: &str) -> Result<&Proposal, String> {
        let p = self.proposal.as_ref().ok_or("当前没有待核对方案。")?;
        let visual = p.content.visual(&self.input.mode)?;
        if self.plan.is_none()
            || p.visual != visual
            || p.fingerprint != fingerprint
            || self.fingerprint(p.id, &p.content, visual) != fingerprint
        {
            return Err("稿本、目标、版本、证据或方案指纹与当前 Plan 不符。".into());
        }
        Ok(p)
    }

    fn review(&mut self, decision: Reflect) -> Result<(), String> {
        let p = self.verify_proposal(&decision.fingerprint)?;
        if !p.visual || decision.actor != "main" || decision.result == Verdict::Skipped {
            return Err("只有主 Agent 能提交画面质检，不允许跳过。".into());
        }
        if decision.reason.trim().is_empty() {
            return Err("质检需要结论依据。".into());
        }
        self.phase = match decision.result {
            Verdict::Passed => Ready,
            Verdict::Failed => Executing,
            Verdict::NeedsEvidence => Reflecting,
            Verdict::Skipped => unreachable!(),
        };
        self.reflect = Some(Review {
            attempt: self.input.attempt,
            decision,
        });
        Ok(())
    }

    fn write(
        &mut self,
        actor: String,
        operation_id: String,
        fingerprint: String,
        baseline: String,
        patch: Value,
    ) -> Result<(), String> {
        let p = self.verify_proposal(&fingerprint)?;
        let r = &self
            .reflect
            .as_ref()
            .ok_or("缺少质检或跳过记录。")?
            .decision;
        if actor != "main"
            || r.fingerprint != fingerprint
            || if p.visual {
                r.actor != "main" || r.result != Verdict::Passed
            } else {
                r.actor != "runtime" || r.result != Verdict::Skipped
            }
        {
            return Err("待写画面没有匹配的主 Agent 质检或跳过依据。".into());
        }
        if baseline != p.content.baseline {
            return Err(format!(
                "期望时间线版本 {}，实际为 {baseline}。",
                p.content.baseline
            ));
        }
        if patch != p.content.patch {
            return Err("实际写入补丁已改变，需要重新提交方案。".into());
        }
        self.begin(operation_id, baseline, fingerprint, false)
    }

    fn begin(
        &mut self,
        operation_id: String,
        baseline: String,
        fingerprint: String,
        publication: bool,
    ) -> Result<(), String> {
        if operation_id.trim().is_empty()
            || baseline.trim().is_empty()
            || self
                .receipts
                .iter()
                .any(|r| r.intent.operation_id == operation_id)
        {
            return Err(format!(
                "写入操作 {operation_id} 已成功或缺少操作身份、基线。"
            ));
        }
        if let Some(retry) = &self.retry {
            if retry.operation_id != operation_id
                || retry.fingerprint != fingerprint
                || retry.baseline != baseline
                || retry.publication != publication
            {
                return Err(format!(
                    "确认未写入后原方案重试须复用操作 {} 和原版本。",
                    retry.operation_id
                ));
            }
        }
        self.retry = None;
        self.pending = Some(Intent {
            operation_id,
            baseline,
            fingerprint,
            publication,
            attempt: self.input.attempt,
        });
        self.phase = Writing;
        Ok(())
    }
    fn receipt(
        &mut self,
        operation_id: String,
        fingerprint: String,
        outcome: Outcome,
        revision: Option<String>,
    ) -> Result<(), String> {
        let intent = self.pending.take().ok_or("当前没有待核对的写入。")?;
        if intent.operation_id != operation_id || fingerprint != intent.fingerprint {
            return Err(format!(
                "回执不匹配待核对操作 {} 或方案指纹。",
                intent.operation_id
            ));
        }
        match outcome {
            Outcome::Unknown => {
                self.pending = Some(intent);
                self.phase = Reconciling;
            }
            Outcome::Absent => {
                self.phase = if intent.publication {
                    Finalizing
                } else {
                    Ready
                };
                self.retry = Some(intent);
            }
            Outcome::Success => {
                let revision = revision
                    .filter(|s| !s.trim().is_empty())
                    .ok_or("缺少已写入的实际版本。")?;
                let segment_id = if intent.publication {
                    self.phase = Completed;
                    None
                } else {
                    self.verify_proposal(&fingerprint)?;
                    let scope = self.plan.take().ok_or("回执对应的 Plan 缺失。")?.scope;
                    self.discard_proposal();
                    match self.input.mode {
                        Mode::Generate => {
                            self.cursor = scope.range.ok_or("回执缺少原文范围。")?.end;
                            let text = self.input.manuscript.as_deref().ok_or("缺少采用稿。")?;
                            self.phase = if self.cursor == text.encode_utf16().count() {
                                Finalizing
                            } else {
                                Planning
                            };
                        }
                        Mode::Adjust => {
                            self.cursor += 1;
                            self.phase = if self.cursor == self.input.targets.len() {
                                Completed
                            } else {
                                Planning
                            };
                        }
                    }
                    Some(scope.segment_id)
                };
                self.receipts.push(Receipt {
                    intent,
                    revision,
                    segment_id,
                });
            }
        }
        Ok(())
    }

    pub(super) fn step(mut self, attempt: u32, raw: Value) -> Result<Self, String> {
        if self.format != FORMAT {
            return Err("旧任务需使用原执行器。".into());
        }
        if self.input.attempt != attempt {
            return Err(format!(
                "当前执行代次 {}，收到 {attempt}。",
                self.input.attempt
            ));
        }
        let event: Event = decode(raw.clone())?;
        // Replay may bring back duplicate acknowledgements after the cursor
        // has advanced or another handoff has started.
        if let Event::Receipt {
            operation_id,
            fingerprint,
            result: Outcome::Success,
            revision,
        } = &event
        {
            if let Some(r) = self
                .receipts
                .iter()
                .find(|r| &r.intent.operation_id == operation_id)
            {
                if &r.intent.fingerprint == fingerprint && Some(&r.revision) == revision.as_ref() {
                    return Ok(self);
                }
                return Err(format!("操作 {operation_id} 已有不同成功回执。"));
            }
        }
        if matches!(
            event,
            Event::Reflect(_) | Event::Receipt { .. } | Event::Pause { .. }
        ) && self
            .history
            .last()
            .is_some_and(|e| e["attempt"] == attempt && e["event"] == raw)
        {
            return Ok(self);
        }

        let mut entry = json!({ "attempt":attempt, "event":raw });
        if let Some(plan) = &self.plan {
            bind_plan(&mut entry, plan);
        }
        match (self.phase, event) {
            (Planning | Executing, Event::Plan(scope)) => {
                self.plan(scope)?;
                if let Some(plan) = &self.plan {
                    bind_plan(&mut entry, plan);
                }
            }
            (Executing | Reflecting, Event::Submit(patch)) => {
                self.submit(patch)?;
                // A non-visual proposal has no separate main-agent Reflect event.
                // Keep the decision with this revision after the live proposal clears.
                if let Some(skipped) = &self.reflect {
                    entry["reflect"] = json!(skipped);
                }
            }
            (Reflecting, Event::Reflect(decision)) => self.review(decision)?,
            (
                Ready,
                Event::Write {
                    actor,
                    operation_id,
                    fingerprint,
                    baseline,
                    patch,
                },
            ) => self.write(actor, operation_id, fingerprint, baseline, patch)?,
            (Ready | Reflecting | Executing, Event::Withdraw { reason }) => {
                if reason.trim().is_empty() {
                    return Err("撤回方案需要原因。".into());
                }
                self.discard_proposal();
            }
            (
                Writing | Reconciling,
                Event::Receipt {
                    operation_id,
                    fingerprint,
                    result,
                    revision,
                },
            ) => self.receipt(operation_id, fingerprint, result, revision)?,
            (
                Finalizing,
                Event::Finalize {
                    operation_id,
                    baseline,
                },
            ) => {
                let fingerprint = digest(&json!({
                    "run":self.input.run_id, "scene":self.input.scene_id,
                    "baseline":baseline, "receipts":self.receipts,
                }));
                self.begin(operation_id, baseline, fingerprint, true)?;
            }
            (from, Event::Pause { kind, reason }) if !matches!(from, Waiting | Completed) => {
                if reason.trim().is_empty() {
                    return Err("暂停需要原因。".into());
                }
                self.wait = Some(Wait { kind, reason, from });
                self.phase = Waiting;
            }
            (
                Waiting,
                Event::Resume {
                    attempt: next,
                    answer,
                },
            ) => {
                let wait = self.wait.take().ok_or("等待原因丢失。")?;
                if matches!(
                    wait.kind,
                    PauseKind::Missing | PauseKind::Budget | PauseKind::Timeout
                ) && answer.as_deref().is_none_or(|a| a.trim().is_empty())
                {
                    return Err(format!("等待用户答复：{}", wait.reason));
                }
                if next < attempt {
                    return Err("不能恢复到过期执行代次。".into());
                }
                self.input.attempt = next;
                self.phase = if self.pending.is_some() {
                    Reconciling
                } else {
                    wait.from
                };
            }
            (phase, Event::Takeover { attempt: next }) if phase != Completed => {
                if next <= attempt {
                    return Err("接手任务须使用更新的执行代次。".into());
                }
                self.input.attempt = next;
                if phase == Writing {
                    self.phase = Reconciling;
                }
            }
            (phase, _) => {
                return Err(format!(
                    "当前阶段 {phase:?} 不允许操作 {}。",
                    entry["event"]["type"]
                ));
            }
        }
        self.history.push(entry);
        Ok(self)
    }
}

fn bind_plan(entry: &mut Value, plan: &Plan) {
    entry["planId"] = Value::String(plan.id.clone());
    entry["revision"] = Value::from(plan.revision);
}
