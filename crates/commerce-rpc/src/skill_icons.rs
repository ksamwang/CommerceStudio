//! Portable skill artwork; image bytes are fetched separately from catalogs.
use super::skills::{Result, atomic, error, parse, read, require, revision};
use base64::{Engine, engine::general_purpose::STANDARD};
use commerce_contracts::{SetSkillIcon, SkillIcon, SkillIconImage};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Component, Path, PathBuf},
    time::UNIX_EPOCH,
};

const LIMIT: u64 = 256 * 1024;
#[derive(Serialize, Deserialize)]
struct Config {
    path: String,
}

fn config_path(skill: &Path) -> PathBuf {
    if skill.file_name().is_some_and(|n| n == "SKILL.md") {
        skill.parent().unwrap().join("assets/commerce-icon.json")
    } else {
        skill
            .parent()
            .unwrap()
            .join(".commerce-icons")
            .join(format!(
                "{}.json",
                skill.file_stem().unwrap().to_string_lossy()
            ))
    }
}
fn fingerprint(path: &Path) -> String {
    let value = fs::metadata(path).ok().map(|m| {
        (
            m.len(),
            m.modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos()),
        )
    });
    revision(&format!("{}:{value:?}", path.display()))
}
fn within(base: &Path, relative: &str) -> Result<PathBuf> {
    let relative = Path::new(relative);
    require(
        !relative.as_os_str().is_empty()
            && relative
                .components()
                .all(|p| matches!(p, Component::Normal(_) | Component::CurDir)),
        "图标路径必须指向技能目录内的文件。",
    )?;
    let path = base.join(relative).canonicalize().map_err(error)?;
    require(
        path.starts_with(base.canonicalize().map_err(error)?),
        "图标文件不在技能目录内。",
    )?;
    Ok(path)
}
fn bytes(path: &Path) -> Result<Vec<u8>> {
    let metadata = fs::metadata(path).map_err(error)?;
    require(
        metadata.is_file() && metadata.len() <= LIMIT,
        "图标须为不超过 256 KB 的 SVG、PNG 或 WebP 文件。",
    )?;
    fs::read(path).map_err(error)
}
fn mime(path: &Path, data: &[u8]) -> Result<&'static str> {
    let extension = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    match extension.as_str() {
        "svg" => {
            let source = std::str::from_utf8(data).map_err(error)?;
            let document = roxmltree::Document::parse(source)
                .map_err(|_| error("无法解析 SVG 图标，请选择有效的 SVG 文件。"))?;
            require(
                document.root_element().tag_name().name() == "svg",
                "该文件不是 SVG 图标。",
            )?;
            Ok("image/svg+xml")
        }
        "png"
            if data.len() >= 33
                && data.starts_with(b"\x89PNG\r\n\x1a\n")
                && &data[12..16] == b"IHDR" =>
        {
            Ok("image/png")
        }
        "webp" if data.len() >= 20 && &data[..4] == b"RIFF" && &data[8..12] == b"WEBP" => {
            Ok("image/webp")
        }
        _ => Err(error("请选择有效的 SVG、PNG 或 WebP 图标。")),
    }
}
fn resolve(skill: &Path) -> Result<Option<(SkillIcon, PathBuf)>> {
    let base = skill.parent().ok_or_else(|| error("无效技能路径。"))?;
    let config = config_path(skill);
    let custom = config.exists();
    let configured = if custom {
        Some(
            serde_json::from_str::<Config>(&read(&config)?)
                .map_err(|_| error("图标配置无效，可恢复默认后重新选择。"))?
                .path,
        )
    } else {
        let frontmatter =
            read(skill)
                .ok()
                .and_then(|raw| parse(&raw).ok())
                .and_then(|(data, _)| {
                    data.get("metadata")
                        .and_then(|m| m.get("icon"))
                        .and_then(|v| v.as_str())
                        .map(str::to_owned)
                });
        let manifest = base.join("agents/openai.yaml");
        let interface = read(&manifest)
            .ok()
            .and_then(|raw| serde_yaml_ng::from_str::<serde_yaml_ng::Value>(&raw).ok())
            .and_then(|v| v.get("interface").cloned());
        frontmatter
            .or_else(|| {
                interface.and_then(|v| {
                    v.get("icon_large")
                        .or_else(|| v.get("icon_small"))
                        .and_then(|v| v.as_str())
                        .map(str::to_owned)
                })
            })
            .or_else(|| {
                ["assets/icon.svg", "assets/icon.png", "assets/icon.webp"]
                    .into_iter()
                    .find(|path| base.join(path).is_file())
                    .map(str::to_owned)
            })
    };
    let Some(relative) = configured else {
        return Ok(None);
    };
    let absolute = within(base, &relative)?;
    let info = SkillIcon {
        path: relative,
        revision: revision(&format!(
            "{}:{}",
            fingerprint(&absolute),
            fingerprint(&config)
        )),
        custom,
        error: None,
    };
    Ok(Some((info, absolute)))
}
pub fn info(skill: &Path) -> Option<SkillIcon> {
    match resolve(skill) {
        Ok(value) => value.map(|(info, _)| info),
        Err(e) => Some(SkillIcon {
            path: String::new(),
            revision: fingerprint(&config_path(skill)),
            custom: config_path(skill).exists(),
            error: Some(e["message"].as_str().unwrap_or("图标读取失败").into()),
        }),
    }
}
pub fn image(skill: &Path) -> SkillIconImage {
    let load = || -> Result<Option<String>> {
        let Some((_, path)) = resolve(skill)? else {
            return Ok(None);
        };
        let data = bytes(&path)?;
        Ok(Some(format!(
            "data:{};base64,{}",
            mime(&path, &data)?,
            STANDARD.encode(data)
        )))
    };
    match load() {
        Ok(data_url) => SkillIconImage {
            data_url,
            error: None,
        },
        Err(e) => SkillIconImage {
            data_url: None,
            error: Some(e["message"].as_str().unwrap_or("图标读取失败").into()),
        },
    }
}
pub fn set(input: SetSkillIcon) -> Result<()> {
    let skill = Path::new(&input.path);
    require(
        revision(&read(skill)?) == input.revision,
        "技能已被修改，请刷新后重新设置图标。",
    )?;
    require(
        info(skill).map(|i| i.revision) == input.icon_revision,
        "图标已被其它操作修改，请刷新后重试。",
    )?;
    let config = config_path(skill);
    if let Some(source) = input.source {
        let source = Path::new(&source);
        let data = bytes(source)?;
        mime(source, &data)?;
        let extension = source.extension().unwrap().to_string_lossy().to_lowercase();
        let directory = if skill.file_name().is_some_and(|n| n == "SKILL.md") {
            "assets"
        } else {
            ".commerce-icons"
        };
        let name = format!(
            "{directory}/commerce-icon-{}.{extension}",
            &revision(&STANDARD.encode(&data))[..16]
        );
        atomic(&skill.parent().unwrap().join(&name), &data)?;
        atomic(
            &config,
            &serde_json::to_vec(&Config { path: name }).map_err(error)?,
        )?;
    } else if config.exists() {
        fs::remove_file(config).map_err(error)?;
    }
    Ok(())
}
/// A flat Markdown import becomes a bundle; carry its selected artwork with it.
pub fn import_flat(source: &Path, target: &Path) -> Result<()> {
    if let Some((_, path)) = resolve(source)? {
        let data = bytes(&path)?;
        mime(&path, &data)?;
        let name = format!(
            "assets/commerce-icon.{}",
            path.extension().unwrap().to_string_lossy()
        );
        atomic(&target.join(&name), &data)?;
        atomic(
            &target.join("assets/commerce-icon.json"),
            &serde_json::to_vec(&Config { path: name }).map_err(error)?,
        )?;
    }
    Ok(())
}
