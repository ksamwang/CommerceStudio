//! Framework image jobs. Host performs HTTP/attachment I/O; Rust owns admission,
//! selections, immutable snapshots, idempotency, transitions and restart recovery.
use commerce_contracts::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::BTreeMap, fs, path::PathBuf, time::SystemTime};

#[derive(Clone, Default, Serialize, Deserialize)]
struct State {
    preferences: ImagePreferences,
    jobs: BTreeMap<String, ImageJob>,
    #[serde(default)]
    catalogs: BTreeMap<String, ImageCatalogCache>,
}

pub struct Images {
    path: PathBuf,
    state: State,
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

fn error(message: impl ToString) -> Value {
    json!({"code": -32000, "message": message.to_string()})
}

fn require(condition: bool, message: &str) -> Result<(), Value> {
    if condition {
        Ok(())
    } else {
        Err(error(message))
    }
}

fn valid_selection(selection: &ImageModel) -> Result<(), Value> {
    require(
        !selection.provider.trim().is_empty()
            && !selection.model.trim().is_empty()
            && selection.model.len() <= 256
            && selection.provider.len() <= 256,
        "请选择已配置提供商中的生图模型。",
    )
}

impl Images {
    pub fn open(directory: PathBuf) -> Result<Self, Box<dyn std::error::Error>> {
        let path = directory.join("images.json");
        let state: State = if path.exists() {
            serde_json::from_slice(&fs::read(&path)?)?
        } else {
            State::default()
        };
        let mut images = Self { path, state };
        let mut recovered = images.state.clone();
        let mut changed = false;
        for job in recovered.jobs.values_mut() {
            if matches!(job.status, ImageJobStatus::Running | ImageJobStatus::Queued) {
                job.status = ImageJobStatus::NeedsReconciliation;
                job.message = Some(
                    "应用已重启；请求可能已被供应商接收，未自动重新提交。请核对供应商记录。".into(),
                );
                job.updated_at = now();
                changed = true;
            }
        }
        if changed {
            images.commit(recovered).map_err(|e| e.to_string())?;
        }
        Ok(images)
    }

    // Commit a replacement before exposing it in memory. An interrupted temp
    // write leaves the last committed state readable; corrupt state fails loud.
    fn commit(&mut self, state: State) -> Result<(), Value> {
        let persist = || -> std::io::Result<()> {
            fs::create_dir_all(self.path.parent().unwrap())?;
            let temporary = self.path.with_extension("json.tmp");
            let mut file = fs::File::create(&temporary)?;
            std::io::Write::write_all(&mut file, &serde_json::to_vec(&state)?)?;
            file.sync_all()?;
            drop(file);
            fs::rename(temporary, &self.path)
        };
        persist().map_err(error)?;
        self.state = state;
        Ok(())
    }

    fn job<'a>(state: &'a State, key: &ImageJobKey) -> Result<&'a ImageJob, Value> {
        state
            .jobs
            .get(&key.job_id)
            .filter(|job| job.input.session_id == key.session_id)
            .ok_or_else(|| error("该会话中没有此生图任务。"))
    }

    pub fn dispatch(&mut self, method: &str, value: Value) -> Result<Value, Value> {
        let mut state = self.state.clone();
        let result = match method {
            "image.catalogCache" => return Ok(json!(state.catalogs.values().collect::<Vec<_>>())),
            "image.cacheCatalog" => {
                let catalog: CacheImageCatalog = super::params(value)?;
                require(
                    !catalog.provider.trim().is_empty() && catalog.provider.len() <= 256,
                    "无效的生图提供商。",
                )?;
                require(
                    catalog.fingerprint.len() == 64
                        && catalog.fingerprint.bytes().all(|b| b.is_ascii_hexdigit()),
                    "无效的模型目录指纹。",
                )?;
                for model in &catalog.models {
                    valid_selection(&ImageModel {
                        provider: catalog.provider.clone(),
                        model: model.model.clone(),
                        protocol: model.protocol.clone(),
                    })?;
                }
                let cached = ImageCatalogCache {
                    catalog,
                    checked_at: now(),
                };
                state
                    .catalogs
                    .insert(cached.catalog.provider.clone(), cached.clone());
                json!(cached)
            }
            "image.preferences" => return Ok(json!(state.preferences)),
            "image.select" => {
                let request: SetImageModel = super::params(value)?;
                if let Some(selection) = &request.selection {
                    valid_selection(selection)?;
                }
                match request.session_id {
                    Some(id) => {
                        require(!id.trim().is_empty(), "会话 ID 不能为空。")?;
                        if let Some(selection) = request.selection {
                            state.preferences.sessions.insert(id, selection);
                        } else {
                            state.preferences.sessions.remove(&id);
                        }
                    }
                    None => state.preferences.default_model = request.selection,
                }
                json!(state.preferences)
            }
            "image.create" => {
                let input: CreateImageJob = super::params(value)?;
                require(
                    !input.session_id.trim().is_empty()
                        && !input.operation_key.trim().is_empty()
                        && input.operation_key.len() <= 256,
                    "需要会话和唯一操作键。",
                )?;
                if let Some(job) = state.jobs.values().find(|job| {
                    job.input.session_id == input.session_id
                        && job.input.operation_key == input.operation_key
                }) {
                    require(
                        serde_json::to_value(&job.input).unwrap()
                            == serde_json::to_value(&input).unwrap(),
                        "此操作键已有不同输入；请先查看原任务。",
                    )?;
                    return Ok(json!(job));
                }
                require(
                    !input.prompt.trim().is_empty() && input.prompt.len() <= 64000,
                    "提示词不能为空或超过 64000 字节。",
                )?;
                require(
                    input.options.count.unwrap_or(1) > 0 && input.options.count.unwrap_or(1) <= 10,
                    "每个任务生成 1 至 10 张图片。",
                )?;
                require(input.references.len() <= 16, "参考图最多 16 张。")?;
                require(
                    input.mask.is_none() || !input.references.is_empty(),
                    "蒙版需要同时提供参考图。",
                )?;
                let selection = input
                    .selection
                    .clone()
                    .or_else(|| state.preferences.sessions.get(&input.session_id).cloned())
                    .or_else(|| state.preferences.default_model.clone())
                    .ok_or_else(|| error("请先在会话中选择生图模型，或设置默认生图模型。"))?;
                valid_selection(&selection)?;
                require(!input.endpoint.is_empty(), "生图提供商缺少 API 地址。")?;
                let job = ImageJob {
                    id: uuid::Uuid::new_v4().to_string(),
                    definition_version: 1,
                    input,
                    selection,
                    status: ImageJobStatus::Queued,
                    assets: vec![],
                    message: None,
                    provider_request_id: None,
                    created_at: now(),
                    updated_at: now(),
                };
                state.jobs.insert(job.id.clone(), job.clone());
                json!(job)
            }
            "image.list" => {
                let input: ImageSession = super::params(value)?;
                let mut jobs: Vec<_> = state
                    .jobs
                    .values()
                    .filter(|job| job.input.session_id == input.session_id)
                    .collect();
                jobs.sort_by_key(|job| std::cmp::Reverse((job.created_at, &job.id)));
                return Ok(json!(
                    jobs.into_iter()
                        .skip(input.offset.unwrap_or(0))
                        .take(input.limit.unwrap_or(10).clamp(1, 10))
                        .collect::<Vec<_>>()
                ));
            }
            "image.get" => return Ok(json!(Self::job(&state, &super::params(value)?)?)),
            "image.claim" | "image.cancel" => {
                let key: ImageJobKey = super::params(value)?;
                let previous = Self::job(&state, &key)?;
                if method == "image.claim" {
                    require(
                        previous.status == ImageJobStatus::Queued,
                        "任务已执行或中断，不能重复提交。",
                    )?;
                }
                let job = state.jobs.get_mut(&key.job_id).unwrap();
                if method == "image.claim" {
                    job.status = ImageJobStatus::Running;
                } else {
                    match job.status {
                        ImageJobStatus::Queued => job.status = ImageJobStatus::Cancelled,
                        ImageJobStatus::Running => {
                            job.status = ImageJobStatus::NeedsReconciliation;
                            job.message = Some(
                                "本地等待已取消；供应商可能仍在处理或计费，请核对后再提交新任务。"
                                    .into(),
                            );
                        }
                        _ => return Ok(json!(job)),
                    }
                }
                job.updated_at = now();
                json!(job)
            }
            "image.settle" => {
                let input: SettleImageJob = super::params(value)?;
                let key = ImageJobKey {
                    session_id: input.session_id,
                    job_id: input.job_id,
                };
                let previous = Self::job(&state, &key)?;
                require(
                    matches!(
                        previous.status,
                        ImageJobStatus::Running | ImageJobStatus::NeedsReconciliation
                    ),
                    "已结束的任务不可修改。",
                )?;
                require(
                    matches!(
                        input.status,
                        ImageJobStatus::Completed
                            | ImageJobStatus::Failed
                            | ImageJobStatus::NeedsReconciliation
                    ),
                    "无效的任务结束状态。",
                )?;
                require(
                    input.status != ImageJobStatus::Completed || !input.assets.is_empty(),
                    "没有图片不能标记生成成功。",
                )?;
                let job = state.jobs.get_mut(&key.job_id).unwrap();
                job.status = input.status;
                job.assets = input.assets;
                job.message = input.message;
                job.provider_request_id = input.provider_request_id;
                job.updated_at = now();
                json!(job)
            }
            _ => return Err(error("Unknown image method")),
        };
        self.commit(state)?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn jobs_are_idempotent_owned_and_never_replayed_on_restart() {
        let dir = tempfile::tempdir().unwrap();
        let mut images = Images::open(dir.path().into()).unwrap();
        let model =
            json!({"provider":"mock","model":"gpt-image-future","protocol":"openai_images"});
        images
            .dispatch("image.select", json!({"sessionId":null,"selection":model}))
            .unwrap();
        let input = json!({"sessionId":"s1","operationKey":"operation-1","selection":null,
            "endpoint":"http://localhost/v1","prompt":"a product photo","references":[],"mask":null,"options":{}});
        let job = images.dispatch("image.create", input.clone()).unwrap();
        assert_eq!(
            images.dispatch("image.create", input.clone()).unwrap()["id"],
            job["id"]
        );
        let mut conflict = input;
        conflict["prompt"] = json!("another prompt");
        assert!(images.dispatch("image.create", conflict).is_err());
        let key = json!({"sessionId":"s1","jobId":job["id"]});
        assert!(
            images
                .dispatch("image.get", json!({"sessionId":"s2","jobId":job["id"]}))
                .is_err()
        );
        images.dispatch("image.claim", key.clone()).unwrap();
        assert!(images.dispatch("image.claim", key.clone()).is_err());
        drop(images);
        let mut restored = Images::open(dir.path().into()).unwrap();
        assert_eq!(
            restored.dispatch("image.get", key.clone()).unwrap()["status"],
            "needs_reconciliation"
        );
        assert!(restored.dispatch("image.claim", key).is_err());
    }
}
