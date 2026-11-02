//! Local skill mutations. Harness remains the discovery and invocation authority.
use commerce_contracts::*;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use serde_yaml_ng::{Mapping, Value as Yaml};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

pub(super) type Result<T> = std::result::Result<T, Value>;
pub(super) fn error(e: impl ToString) -> Value {
    json!({"code":-32000,"message":e.to_string()})
}
pub(super) fn require(ok: bool, message: &str) -> Result<()> {
    if ok { Ok(()) } else { Err(error(message)) }
}
pub(super) fn revision(raw: &str) -> String {
    format!("{:x}", Sha256::digest(raw.as_bytes()))
}
fn key(name: &str) -> Yaml {
    Yaml::String(name.into())
}
fn flag(data: &Mapping, name: &str, default: bool) -> Result<bool> {
    match data.get(key(name)) {
        None => Ok(default),
        Some(Yaml::Bool(value)) => Ok(*value),
        Some(Yaml::Number(value)) if value.as_i64() == Some(0) => Ok(false),
        Some(Yaml::Number(value)) if value.as_i64() == Some(1) => Ok(true),
        Some(Yaml::String(value)) => match value.to_lowercase().as_str() {
            "true" | "1" => Ok(true),
            "false" | "0" => Ok(false),
            _ => Err(error(format!("{name} 必须是布尔值。"))),
        },
        _ => Err(error(format!("{name} 必须是布尔值。"))),
    }
}
pub(super) fn parse(raw: &str) -> Result<(Mapping, String)> {
    require(raw.len() <= 512_000, "技能文件不能超过 512 KB。")?;
    let normalized = raw.replace("\r\n", "\n");
    let rest = normalized
        .strip_prefix("---\n")
        .ok_or_else(|| error("技能文件需要 YAML 元数据（---）。"))?;
    let (header, body) = rest
        .split_once("\n---")
        .ok_or_else(|| error("技能元数据缺少结束分隔符。"))?;
    require(
        body.is_empty() || body.starts_with('\n'),
        "无效的元数据结束分隔符。",
    )?;
    let data: Mapping = serde_yaml_ng::from_str(header).map_err(error)?;
    let name = data.get(key("name")).and_then(Yaml::as_str).unwrap_or("");
    require(
        !name.is_empty()
            && name.split('-').all(|part| {
                !part.is_empty()
                    && part
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())
            }),
        "技能名称须使用小写英文字母、数字和连字符。",
    )?;
    require(
        data.get(key("description"))
            .and_then(Yaml::as_str)
            .is_some_and(|s| !s.trim().is_empty()),
        "请填写技能说明 description。",
    )?;
    for legacy in ["disableModelInvocation", "modelInvocable", "userInvocable"] {
        require(
            !data.contains_key(key(legacy)),
            "请使用 disable-model-invocation 与 user-invocable 字段。",
        )?;
    }
    flag(&data, "disable-model-invocation", false)?;
    flag(&data, "user-invocable", true)?;
    require(!body.trim().is_empty(), "技能指令正文不能为空。")?;
    Ok((data, body.trim_start_matches('\n').into()))
}
fn entry(path: &Path, raw: &str) -> SkillFile {
    let mut item = SkillFile {
        path: path.to_string_lossy().into(),
        name: path
            .parent()
            .and_then(Path::file_name)
            .unwrap_or_default()
            .to_string_lossy()
            .into(),
        description: String::new(),
        revision: revision(raw),
        model_invocable: false,
        user_invocable: false,
        error: None,
        icon: super::skill_icons::info(path),
    };
    if path.file_name().is_some_and(|name| name != "SKILL.md") {
        item.name = path
            .file_stem()
            .unwrap_or_default()
            .to_string_lossy()
            .into();
    }
    match parse(raw) {
        Ok((data, _)) => {
            item.name = data[&key("name")].as_str().unwrap().into();
            item.description = data[&key("description")].as_str().unwrap().into();
            item.model_invocable = !flag(&data, "disable-model-invocation", false).unwrap();
            item.user_invocable = flag(&data, "user-invocable", true).unwrap();
        }
        Err(e) => item.error = Some(e["message"].as_str().unwrap_or("无效技能").into()),
    }
    item
}
pub(super) fn read(path: &Path) -> Result<String> {
    require(
        fs::metadata(path).map_err(error)?.len() <= 512_000,
        "技能文件不能超过 512 KB。",
    )?;
    fs::read_to_string(path).map_err(error)
}
pub(super) fn atomic(path: &Path, raw: &[u8]) -> Result<()> {
    fs::create_dir_all(path.parent().ok_or_else(|| error("无效路径。"))?).map_err(error)?;
    let temp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let result = (|| -> std::io::Result<()> {
        let mut file = fs::File::create(&temp)?;
        std::io::Write::write_all(&mut file, raw)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(temp);
    }
    result.map_err(error)
}
fn walk(
    root: &Path,
    current: &Path,
    output: &mut Vec<SkillResource>,
    bytes: &mut u64,
    strict: bool,
) -> Result<()> {
    require(
        current
            .strip_prefix(root)
            .map_err(error)?
            .components()
            .count()
            <= 32,
        "技能资源目录层级超过 32 层。",
    )?;
    for child in fs::read_dir(current).map_err(error)? {
        let child = child.map_err(error)?;
        let ty = child.file_type().map_err(error)?;
        if ty.is_symlink() {
            require(!strict, "技能资源包含符号链接，请复制为普通文件后导入。")?;
            continue;
        }
        if ty.is_dir() {
            walk(root, &child.path(), output, bytes, strict)?;
        } else if ty.is_file() {
            let size = child.metadata().map_err(error)?.len();
            *bytes += size;
            require(
                output.len() < 4096 && *bytes <= 64 * 1024 * 1024,
                "技能资源超过 4096 个文件或 64 MB。",
            )?;
            output.push(SkillResource {
                path: child
                    .path()
                    .strip_prefix(root)
                    .map_err(error)?
                    .to_string_lossy()
                    .replace('\\', "/"),
                bytes: size,
            });
        }
    }
    output.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(())
}
fn document(path: &Path) -> Result<SkillDocument> {
    let raw = read(path)?;
    let mut resources = vec![];
    if path.file_name().is_some_and(|n| n == "SKILL.md") {
        walk(
            path.parent().unwrap(),
            path.parent().unwrap(),
            &mut resources,
            &mut 0,
            false,
        )?;
    }
    Ok(SkillDocument {
        entry: entry(path, &raw),
        raw,
        resources,
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct Policy {
    model: Option<Yaml>,
    user: Option<Yaml>,
}
pub struct Skills {
    path: PathBuf,
    policies: BTreeMap<String, Policy>,
}
impl Skills {
    pub fn open(directory: PathBuf) -> Result<Self> {
        let path = directory.join("skill-policies.json");
        let policies = if path.exists() {
            serde_json::from_slice(&fs::read(&path).map_err(error)?).map_err(error)?
        } else {
            BTreeMap::new()
        };
        Ok(Self { path, policies })
    }
    fn persist(&self) -> Result<()> {
        atomic(
            &self.path,
            &serde_json::to_vec(&self.policies).map_err(error)?,
        )
    }
    pub fn dispatch(&mut self, method: &str, value: Value) -> Result<Value> {
        match method {
            "skill.iconInfo" => {
                let input: SkillPath = super::params(value)?;
                Ok(json!(super::skill_icons::info(Path::new(&input.path))))
            }
            "skill.iconRead" => {
                let input: SkillPath = super::params(value)?;
                Ok(json!(super::skill_icons::image(Path::new(&input.path))))
            }
            "skill.iconSet" => {
                let input: SetSkillIcon = super::params(value)?;
                let path = input.path.clone();
                super::skill_icons::set(input)?;
                Ok(json!(document(Path::new(&path))?))
            }
            "skill.scan" => {
                let input: SkillRoots = super::params(value)?;
                let mut items = vec![];
                for root in input.roots {
                    let root = PathBuf::from(root);
                    if !root.exists() {
                        continue;
                    }
                    for child in fs::read_dir(root).map_err(error)? {
                        let child = child.map_err(error)?;
                        if child.file_name().to_string_lossy().starts_with('.') {
                            continue;
                        }
                        let path = if child.path().is_dir() {
                            child.path().join("SKILL.md")
                        } else {
                            child.path()
                        };
                        if !path.is_file() || path.extension().is_none_or(|e| e != "md") {
                            continue;
                        }
                        match read(&path) {
                            Ok(raw) => items.push(entry(&path, &raw)),
                            Err(e) => items.push(SkillFile {
                                path: path.to_string_lossy().into(),
                                name: child.file_name().to_string_lossy().into(),
                                description: String::new(),
                                revision: String::new(),
                                model_invocable: false,
                                user_invocable: false,
                                error: Some(e["message"].as_str().unwrap_or("读取失败").into()),
                                icon: super::skill_icons::info(&path),
                            }),
                        }
                    }
                }
                Ok(json!(items))
            }
            "skill.read" => {
                let input: SkillPath = super::params(value)?;
                Ok(json!(document(Path::new(&input.path))?))
            }
            "skill.write" => {
                let input: WriteSkill = super::params(value)?;
                let path = PathBuf::from(&input.path);
                let (data, _) = parse(&input.raw)?;
                if let Some(expected) = input.revision {
                    let old = read(&path)?;
                    require(
                        revision(&old) == expected,
                        "技能已被其它操作修改，请重新加载后编辑。",
                    )?;
                    if let Ok((previous, _)) = parse(&old) {
                        require(
                            previous[&key("name")] == data[&key("name")],
                            "请通过新建技能更改技能名称。",
                        )?;
                    }
                } else {
                    require(
                        path.file_name().is_some_and(|n| n == "SKILL.md")
                            && path
                                .parent()
                                .and_then(Path::file_name)
                                .is_some_and(|n| n.to_str() == data[&key("name")].as_str()),
                        "新建技能名称须与目录名称一致。",
                    )?;
                    require(
                        !path.exists() && !path.parent().is_some_and(Path::exists),
                        "技能目录已存在，请使用其它名称。",
                    )?;
                }
                atomic(&path, input.raw.as_bytes())?;
                if (!flag(&data, "disable-model-invocation", false)?
                    || flag(&data, "user-invocable", true)?)
                    && self.policies.remove(&input.path).is_some()
                {
                    self.persist()?;
                }
                Ok(json!(document(&path)?))
            }
            "skill.toggle" => {
                let input: ChangeSkill = super::params(value)?;
                let path = PathBuf::from(&input.path);
                let raw = read(&path)?;
                require(revision(&raw) == input.revision, "技能已改变，请重新加载。")?;
                let (mut data, body) = parse(&raw)?;
                if input.enabled == Some(false) {
                    if flag(&data, "disable-model-invocation", false)?
                        && !flag(&data, "user-invocable", true)?
                    {
                        return Ok(json!(document(&path)?));
                    }
                    self.policies.insert(
                        input.path.clone(),
                        Policy {
                            model: data.get(key("disable-model-invocation")).cloned(),
                            user: data.get(key("user-invocable")).cloned(),
                        },
                    );
                    self.persist()?; // Save restoration policy before disabling the file.
                    data.insert(key("disable-model-invocation"), Yaml::Bool(true));
                    data.insert(key("user-invocable"), Yaml::Bool(false));
                } else {
                    let policy = self.policies.get(&input.path);
                    for (field, value) in [
                        (
                            "disable-model-invocation",
                            policy.and_then(|p| p.model.clone()),
                        ),
                        ("user-invocable", policy.and_then(|p| p.user.clone())),
                    ] {
                        data.remove(key(field));
                        if let Some(value) = value {
                            data.insert(key(field), value);
                        }
                    }
                }
                let updated = format!(
                    "---\n{}---\n{}",
                    serde_yaml_ng::to_string(&data).map_err(error)?,
                    body
                );
                atomic(&path, updated.as_bytes())?;
                if input.enabled == Some(true) {
                    self.policies.remove(&input.path);
                    self.persist()?;
                }
                Ok(json!(document(&path)?))
            }
            "skill.remove" => {
                let input: ChangeSkill = super::params(value)?;
                let path = PathBuf::from(&input.path);
                require(
                    revision(&read(&path)?) == input.revision,
                    "技能已改变，请重新加载。",
                )?;
                let source = if path.file_name().is_some_and(|n| n == "SKILL.md") {
                    path.parent().unwrap().to_owned()
                } else {
                    path.clone()
                };
                let trash = source.parent().unwrap().join(".commerce-trash");
                fs::create_dir_all(&trash).map_err(error)?;
                fs::rename(&source, trash.join(uuid::Uuid::new_v4().to_string())).map_err(error)?;
                self.policies.remove(&input.path);
                self.persist()?;
                Ok(json!({}))
            }
            "skill.import" => {
                let input: ImportSkill = super::params(value)?;
                let source = PathBuf::from(&input.source);
                let path = if source.is_dir() {
                    source.join("SKILL.md")
                } else {
                    source.clone()
                };
                let raw = read(&path)?;
                let (data, _) = parse(&raw)?;
                let name = data[&key("name")].as_str().unwrap();
                let root = PathBuf::from(input.root);
                fs::create_dir_all(&root).map_err(error)?;
                let target = root.join(name);
                require(!target.exists(), "该位置已有同名技能，未覆盖现有文件。")?;
                let staging = root.join(format!(".import-{}", uuid::Uuid::new_v4()));
                fs::create_dir(&staging).map_err(error)?;
                let copied = (|| -> Result<()> {
                    if source.is_dir() || path.file_name().is_some_and(|n| n == "SKILL.md") {
                        let base = path.parent().unwrap();
                        let mut resources = vec![];
                        walk(base, base, &mut resources, &mut 0, true)?;
                        for item in resources {
                            let destination = staging.join(&item.path);
                            fs::create_dir_all(destination.parent().unwrap()).map_err(error)?;
                            fs::copy(base.join(item.path), destination).map_err(error)?;
                        }
                    } else {
                        fs::write(staging.join("SKILL.md"), raw).map_err(error)?;
                        super::skill_icons::import_flat(&path, &staging)?;
                    }
                    parse(&read(&staging.join("SKILL.md"))?)?;
                    fs::rename(&staging, &target).map_err(error)?;
                    Ok(())
                })();
                if copied.is_err() {
                    let _ = fs::remove_dir_all(staging);
                }
                copied?;
                Ok(json!(document(&target.join("SKILL.md"))?))
            }
            _ => Err(error("Unknown skill method")),
        }
    }
}
