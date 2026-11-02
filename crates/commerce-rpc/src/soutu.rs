use commerce_contracts::*;
use commerce_core::soutu;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::PathBuf, time::SystemTime};

#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    tasks: BTreeMap<String, SoutuTask>,
}

pub struct Soutu {
    path: PathBuf,
    state: State,
}
fn error(e: impl ToString) -> Value {
    json!({"code":-32000,"message":e.to_string()})
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Soutu {
    pub fn open(directory: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        let path = directory.join("soutu.json");
        let state: State = if path.exists() {
            serde_json::from_slice(&fs::read(&path)?)?
        } else {
            State::default()
        };
        let mut this = Self { path, state };
        let mut recovered = this.state.clone();
        let changed = recovered.tasks.values().any(|t| t.run_id.is_some());
        for task in recovered.tasks.values_mut() {
            soutu::recover(task);
        }
        if changed {
            this.commit(recovered).map_err(|e| e.to_string())?;
        }
        Ok(this)
    }
    fn commit(&mut self, state: State) -> Result<(), Value> {
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(self.path.parent().unwrap())?;
            let temporary = self.path.with_extension("json.tmp");
            let mut file = fs::File::create(&temporary)?;
            std::io::Write::write_all(&mut file, &serde_json::to_vec(&state)?)?;
            file.sync_all()?;
            drop(file);
            fs::rename(temporary, &self.path)
        };
        write().map_err(error)?;
        self.state = state;
        Ok(())
    }
    pub fn dispatch(&mut self, method: &str, value: Value) -> Result<Value, Value> {
        if method == "soutu.find" {
            let input: SoutuOperation = super::params(value)?;
            return Ok(json!(
                self.state
                    .tasks
                    .values()
                    .find(|t| t.input.session_id == input.session_id
                        && t.input.operation_key == input.operation_key)
            ));
        }
        let mut state = self.state.clone();
        if method == "soutu.create" {
            let input: CreateSoutu = super::params(value)?;
            soutu::validate_input(&input).map_err(error)?;
            if let Some(task) = state.tasks.values().find(|t| {
                t.input.session_id == input.session_id
                    && t.input.operation_key == input.operation_key
            }) {
                if serde_json::to_value(&task.input).map_err(error)?
                    != serde_json::to_value(&input).map_err(error)?
                {
                    return Err(error("操作标识已对应其它输入。"));
                }
                return Ok(json!(task));
            }
            let task = SoutuTask {
                id: uuid::Uuid::new_v4().to_string(),
                definition_version: 1,
                input,
                draft: None,
                status: SoutuStatus::Prepared,
                run_id: None,
                uploaded: vec![],
                duplicates: vec![],
                active_upload: None,
                request_id: None,
                content_id: None,
                message: None,
                created_at: now(),
                updated_at: now(),
                checkpoints: vec![SoutuCheckpoint {
                    stage: "prepared".into(),
                    at: now(),
                }],
            };
            state.tasks.insert(task.id.clone(), task.clone());
            self.commit(state)?;
            return Ok(json!(task));
        }
        let key: SoutuKey =
            super::params(json!({"sessionId":value["sessionId"],"taskId":value["taskId"]}))?;
        let task = state
            .tasks
            .get_mut(&key.task_id)
            .filter(|t| t.input.session_id == key.session_id)
            .ok_or_else(|| error("当前会话没有此搜推任务。"))?;
        match method {
            "soutu.get" => {
                let _: SoutuKey = super::params(value)?;
                return Ok(json!(task));
            }
            "soutu.start" => soutu::start(task, super::params(value)?, now()).map_err(error)?,
            "soutu.update" => {
                let input: UpdateSoutu = super::params(value)?;
                if task.run_id.as_ref() != Some(&input.run_id) {
                    return Err(error("任务执行租约已失效。"));
                }
                soutu::apply(task, input.change, now()).map_err(error)?;
            }
            _ => return Err(error("Unknown soutu method")),
        }
        let result = json!(task);
        self.commit(state)?;
        Ok(result)
    }
}
