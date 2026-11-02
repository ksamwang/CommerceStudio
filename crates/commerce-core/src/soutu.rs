//! Deterministic Taobao material task rules. Browser I/O and persistence are ports.
use crate::{Result, error};
use commerce_contracts::*;
use uuid::Uuid;

fn require(ok: bool, message: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(error("SOUTU_INVALID_STATE", message))
    }
}

pub fn validate_input(input: &CreateSoutu) -> Result<()> {
    require(
        serde_json::to_vec(input).is_ok_and(|v| v.len() < 400000),
        "商品资料过大，无法保存检查点。",
    )?;
    require(
        !input.session_id.is_empty() && !input.operation_key.is_empty(),
        "缺少会话或操作标识。",
    )?;
    require(!input.binding.connection_id.is_empty(), "缺少浏览器绑定。")?;
    require(
        input.product.item_id.bytes().all(|c| c.is_ascii_digit())
            && !input.product.item_id.is_empty(),
        "商品 ID 无效。",
    )?;
    require(
        !input.product.seller_id.is_empty()
            && !input.product.main_images.is_empty()
            && !input.product.detail_images.is_empty(),
        "商品身份、主图或详情图缺失。",
    )?;
    // Existing snapshots may include associated-item metadata. New preparation
    // only needs image identity; availability is checked before publication.
    if !input.product.item.is_null() {
        require(
            input
                .product
                .item
                .get("itemId")
                .and_then(serde_json::Value::as_str)
                == Some(&input.product.item_id),
            "商品资料 ID 不一致。",
        )?;
        require(
            input
                .product
                .item
                .get("isUpShelf")
                .and_then(serde_json::Value::as_bool)
                == Some(true),
            "商品未上架。",
        )?;
    }
    if let Some(rules) = &input.rules {
        validate_rules(rules)?;
    }
    Ok(())
}

fn validate_rules(r: &SoutuRules) -> Result<()> {
    require(
        r.title_min > 0
            && r.title_min <= r.title_max
            && r.title_max <= 1000
            && r.body_min > 0
            && r.body_min <= r.body_max
            && r.body_max <= 20000
            && r.images_min > 0
            && r.images_min <= r.images_max
            && r.images_max <= 9
            && r.max_bytes > 0
            && r.max_width > 0
            && r.max_height > 0,
        "平台发布规则无效。",
    )
}

pub fn validate_draft(d: &SoutuDraft, r: &SoutuRules) -> Result<()> {
    validate_rules(r)?;
    let title = d.title.encode_utf16().count();
    let body = d.body.encode_utf16().count();
    require(
        !d.title.trim().is_empty() && title >= r.title_min && title <= r.title_max,
        "添加标题长度不符合当前平台规则。",
    )?;
    require(
        !d.body.trim().is_empty() && body >= r.body_min && body <= r.body_max,
        "内容描述长度不符合当前平台规则。",
    )?;
    require(
        d.images.len() >= r.images_min && d.images.len() <= r.images_max,
        "图片数量不符合当前平台规则。",
    )?;
    let mut hashes = std::collections::BTreeSet::new();
    for i in &d.images {
        require(
            i.sha256.len() == 64
                && i.sha256.bytes().all(|c| c.is_ascii_hexdigit())
                && hashes.insert(&i.sha256),
            "图片摘要无效或存在相同图片。",
        )?;
        require(
            !i.attachment_id.is_empty()
                && !i.name.is_empty()
                && i.bytes > 0
                && i.bytes <= r.max_bytes,
            "图片附件或大小不符合规则。",
        )?;
        require(
            matches!(
                i.media_type.as_str(),
                "image/png" | "image/jpeg" | "image/webp" | "image/gif"
            ),
            "图片格式不受支持。",
        )?;
        require(
            i.width > 0 && i.height > 0 && i.width <= r.max_width && i.height <= r.max_height,
            "图片尺寸不符合平台规则。",
        )?;
        let ratio = f64::from(i.width) / f64::from(i.height);
        let first = &d.images[0];
        let first_ratio = f64::from(first.width) / f64::from(first.height);
        require(
            ((ratio - 1.0).abs() < 0.01 || (ratio - 0.75).abs() < 0.01)
                && (ratio - first_ratio).abs() < 0.01,
            "搜推图片需统一使用 1:1 或 3:4 比例。",
        )?;
    }
    Ok(())
}

pub fn start(task: &mut SoutuTask, input: StartSoutu, now: u64) -> Result<()> {
    require(
        input.binding == task.input.binding,
        "浏览器连接已变化；请核对原任务，不能切换执行端续发。",
    )?;
    require(task.run_id.is_none(), "该任务正在执行，请查询状态。")?;
    require(task.status != SoutuStatus::Published, "任务已经发布。")?;
    validate_draft(&input.draft, &input.rules)?;
    if let Some(existing) = &task.draft {
        require(
            existing == &input.draft,
            "任务文案和图片已锁定；修改内容请建立新任务。",
        )?;
    }
    task.draft = Some(input.draft);
    task.input.rules = Some(input.rules);
    task.run_id = Some(Uuid::new_v4().to_string());
    task.status = if task.content_id.is_some() {
        SoutuStatus::Verifying
    } else if task.request_id.is_some() || task.active_upload.is_some() {
        SoutuStatus::NeedsReconciliation
    } else {
        SoutuStatus::Uploading
    };
    task.message = None;
    task.updated_at = now;
    task.checkpoints.push(SoutuCheckpoint {
        stage: "start".into(),
        at: now,
    });
    Ok(())
}

pub fn apply(task: &mut SoutuTask, change: SoutuEvent, now: u64) -> Result<()> {
    let stage = match &change {
        SoutuEvent::UploadIntent { .. } => "upload_intent",
        SoutuEvent::Uploaded { .. } => "uploaded",
        SoutuEvent::Duplicate { .. } => "duplicate",
        SoutuEvent::Submit { .. } => "submit",
        SoutuEvent::Submitted { .. } => "submitted",
        SoutuEvent::Verified { .. } => "verified",
        SoutuEvent::Pause { .. } => "pause",
    };
    let count = task.draft.as_ref().map_or(0, |d| d.images.len());
    match change {
        SoutuEvent::UploadIntent { index } => {
            require(
                task.request_id.is_none()
                    && task.active_upload.is_none()
                    && index < count
                    && !task.uploaded.iter().any(|i| i.index == index),
                "不能重复发起上传。",
            )?;
            task.active_upload = Some(index);
            task.status = SoutuStatus::Uploading;
        }
        SoutuEvent::Uploaded { image } => {
            require(
                task.active_upload == Some(image.index)
                    && !image.file_id.is_empty()
                    && image.url.starts_with("https://")
                    && image.width > 0
                    && image.height > 0
                    && image.size > 0,
                "上传结果与当前图片不一致。",
            )?;
            let expected = &task.draft.as_ref().unwrap().images[image.index];
            require(
                image.width == expected.width && image.height == expected.height,
                "上传后图片尺寸发生变化。",
            )?;
            task.active_upload = None;
            task.uploaded.push(image);
            task.uploaded.sort_by_key(|i| i.index);
            if task.uploaded.len() == count {
                task.status = SoutuStatus::Checking;
            }
        }
        SoutuEvent::Duplicate { result } => {
            require(
                task.request_id.is_none()
                    && task.uploaded.iter().any(|i| i.index == result.index)
                    && !result.request_id.is_empty(),
                "查重结果没有对应上传图片。",
            )?;
            if let Some(old) = task.duplicates.iter().find(|d| d.index == result.index) {
                require(
                    old.request_id == result.request_id
                        && (!old.complete
                            || (result.complete && old.duplicate == result.duplicate)),
                    "查重任务或结果发生变化。",
                )?;
            }
            task.duplicates.retain(|d| d.index != result.index);
            task.duplicates.push(result);
            task.status = SoutuStatus::Checking;
        }
        SoutuEvent::Submit { request_id } => {
            require(
                count > 0
                    && task.uploaded.len() == count
                    && task.active_upload.is_none()
                    && task.duplicates.len() == count
                    && task.duplicates.iter().all(|d| d.complete && !d.duplicate)
                    && task.request_id.is_none()
                    && !request_id.is_empty(),
                "素材尚未通过检查，或发布已发起；不能重复提交。",
            )?;
            task.request_id = Some(request_id);
            task.status = SoutuStatus::Submitting;
        }
        SoutuEvent::Submitted {
            content_id,
            item_id,
        } => {
            require(
                task.status == SoutuStatus::Submitting
                    && task.request_id.is_some()
                    && item_id == task.input.product.item_id
                    && !content_id.is_empty(),
                "发布返回的商品或内容 ID 不一致。",
            )?;
            task.content_id = Some(content_id);
            task.status = SoutuStatus::Verifying;
        }
        SoutuEvent::Verified {
            content_id,
            item_id,
        } => {
            require(
                task.request_id.is_some()
                    && item_id == task.input.product.item_id
                    && !content_id.is_empty()
                    && task.content_id.as_ref().is_none_or(|id| id == &content_id),
                "回查结果与任务不一致。",
            )?;
            task.content_id = Some(content_id);
            task.status = SoutuStatus::Published;
            task.run_id = None;
            task.message = Some("图文已发布，已按内容 ID 回查；审核及精选状态以平台为准。".into());
        }
        SoutuEvent::Pause { message } => {
            task.status = if task.request_id.is_some() || task.active_upload.is_some() {
                SoutuStatus::NeedsReconciliation
            } else {
                SoutuStatus::Paused
            };
            task.run_id = None;
            task.message = Some(message.chars().take(1000).collect());
        }
    }
    task.updated_at = now;
    task.checkpoints.push(SoutuCheckpoint {
        stage: stage.into(),
        at: now,
    });
    Ok(())
}

pub fn recover(task: &mut SoutuTask) {
    if task.run_id.take().is_some() {
        task.status = if task.request_id.is_some() || task.active_upload.is_some() {
            SoutuStatus::NeedsReconciliation
        } else {
            SoutuStatus::Paused
        };
        task.message = Some("应用已重启；已保留检查点，先核实未确认的上传和发布。".into());
    }
}
